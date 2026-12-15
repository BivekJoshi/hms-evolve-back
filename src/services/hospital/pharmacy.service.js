import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { isDay, localDay, onDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readId, readText, readWholeNumber } from '../../utils/readBody.js';
import { alreadyRefunded, getBill, issueBill, oncePerPayment, prepareBill, prepareRefund, startBill, startRefund, writeRefund } from './bill.service.js';
import { depositColumns, toDeposit } from './deposit.service.js';
import { fullName, medicineSelect, withAvailable } from './medicine.service.js';
import { getPatient } from './patient.service.js';
import { insuranceDiscounts } from './patientInsurance.service.js';
import { addCharges, assertAccountOpen, assertAdmitted, cancelCharges, currentStaySelect, lockStay, whereNow } from './stayAccount.service.js';
import { putBack, takeFromStock } from './stock.service.js';
import { listTaxRules } from './taxRule.service.js';

/**
 * Giving out medicines: for a finished prescription, or without one. The stock,
 * the bill and the record of who got what are written together or not at all. For
 * an admitted patient the stay's account can take the place of the bill.
 *
 * The pharmacist sees what is needed to do that safely (the medicines, allergies,
 * age and weight), and never the doctor's notes or diagnosis.
 */

const MAX_LINES = 40;

/** Lines that still count: what was brought back, and refunded or taken off the account, doesn't. */
const notReturned = { dispense: { OR: [{ bill: { refund: null } }, { charges: { some: { cancelledAt: null } } }] } };

// -----------------------------------------------------------------------------
// The queue
// -----------------------------------------------------------------------------

const QUEUE_LIMIT = 1000;

/**
 * Where prescriptions stand. A medicine is done when as many were given as the
 * doctor wrote, or, if the doctor didn't say, as the pharmacist said it needs.
 * `filter` picks them by the consultation `c` and its patient `t`.
 */
const prescriptionStatuses = (hospitalId, filter, order) => prisma.$queryRaw`
  WITH medicine AS (
    SELECT c.id, c.finished_at,
           COALESCE(SUM(l.quantity) FILTER (WHERE r.id IS NULL AND k.id IS NULL), 0) AS given,
           COALESCE(p.quantity, MAX(l.needed) FILTER (WHERE r.id IS NULL AND k.id IS NULL), 1) AS needed
    FROM consultations c
    JOIN patients t ON t.id = c.patient_id
    JOIN prescribed_medicines p ON p.consultation_id = c.id
    LEFT JOIN dispense_lines l ON l.prescribed_id = p.id
    LEFT JOIN dispenses d ON d.id = l.dispense_id
    LEFT JOIN refunds r ON r.bill_id = d.bill_id
    LEFT JOIN LATERAL (SELECT id FROM admission_charges WHERE dispense_id = d.id AND cancelled_at IS NOT NULL LIMIT 1) k ON TRUE
    WHERE c.hospital_id = ${hospitalId} AND c.finished_at IS NOT NULL AND ${filter}
    GROUP BY c.id, p.id
  )
  SELECT id, CASE WHEN BOOL_AND(given >= needed) THEN 'DONE' WHEN BOOL_OR(given > 0) THEN 'PART' ELSE 'WAITING' END AS status
  FROM medicine GROUP BY id, finished_at ORDER BY finished_at ${order}, id LIMIT ${QUEUE_LIMIT}`;

/**
 * A day's prescriptions, oldest first; or, when searching, a patient's from any
 * day, latest first. With how many there are in each status.
 */
export async function listPrescriptions(user, query) {
  const search = query.search?.toString().trim();
  const { gte, lt } = onDay(isDay(query.day) ? query.day : localDay());
  const filter = search
    ? Prisma.sql`(POSITION(LOWER(${search}) IN LOWER(t.name)) > 0 OR POSITION(${search} IN t.phone) > 0 OR t.patient_no::text = ${search})`
    : Prisma.sql`c.finished_at >= ${gte} AND c.finished_at < ${lt}`;
  const all = await prescriptionStatuses(user.hospitalId, filter, search ? Prisma.sql`DESC` : Prisma.sql`ASC`);

  const counts = {};
  for (const { status } of all) counts[status] = (counts[status] ?? 0) + 1;
  const wanted = all.filter((row) => !query.status || row.status === query.status);

  const page = await paginate(query, {
    count: () => wanted.length,
    find: async ({ skip, take }) => {
      const shown = wanted.slice(skip, skip + take);
      const details = await prisma.consultation.findMany({
        where: { id: { in: shown.map((row) => row.id) } },
        select: {
          id: true,
          finishedAt: true,
          kind: true,
          patient: { select: { name: true, patientNo: true, admissions: currentStaySelect } },
          doctor: { select: { name: true } },
          _count: { select: { medicines: true } },
        },
      });
      const byId = new Map(details.map((row) => [row.id, row]));
      return shown.map(({ id, status }) => {
        const { _count, doctor, patient: { admissions, ...patient }, ...row } = byId.get(id);
        return { ...row, patient, stay: whereNow(admissions), doctor: doctor.name, medicineCount: _count.medicines, status };
      });
    },
  });
  return { ...page, counts };
}

// -----------------------------------------------------------------------------
// One prescription
// -----------------------------------------------------------------------------

/** The prescription's medicines with how many were given, and are still to give (null: the pharmacist decides). */
async function readLines(db, consultationId) {
  const lines = await db.prescribedMedicine.findMany({
    where: { consultationId },
    select: {
      id: true,
      name: true,
      dose: true,
      frequency: true,
      duration: true,
      instructions: true,
      quantity: true,
      medicine: { select: medicineSelect },
      given: { where: notReturned, select: { quantity: true, needed: true } },
    },
    orderBy: { position: 'asc' },
  });
  return lines.map(({ given, quantity, ...line }) => {
    const needed = quantity ?? (given.length ? Math.max(...given.map((item) => item.needed ?? 0)) || null : null);
    const total = given.reduce((sum, item) => sum + item.quantity, 0);
    return { ...line, quantity, needed, given: total, remaining: needed === null ? null : Math.max(0, needed - total) };
  });
}

async function findPrescription(user, consultationId) {
  const consultation = await prisma.consultation.findFirst({
    where: { id: consultationId, hospitalId: user.hospitalId, finishedAt: { not: null }, medicines: { some: {} } },
    select: { id: true, kind: true, finishedAt: true, patientId: true, doctor: { select: { name: true } } },
  });
  if (!consultation) throw ApiError.notFound('Prescription not found');
  return consultation;
}

/** Everything needed to fill it, stock, prices and taxes included, in one answer. */
export async function openPrescription(user, consultationId) {
  const { patientId, doctor, ...prescription } = await findPrescription(user, consultationId);
  const [lines, patient, weighed, allergies, more, taxRules, insurances] = await Promise.all([
    readLines(prisma, consultationId),
    getPatient(user.hospitalId, patientId),
    prisma.vitalSigns.findFirst({ where: { patientId, weight: { not: null } }, select: { weight: true, createdAt: true }, orderBy: { id: 'desc' } }),
    prisma.allergy.findMany({ where: { patientId, removedAt: null }, select: { id: true, substance: true, reaction: true }, orderBy: { id: 'asc' } }),
    prisma.patient.findUnique({ where: { id: patientId }, select: { allergiesCheckedAt: true, ...depositColumns, admissions: currentStaySelect } }),
    listTaxRules(user.hospitalId, { activeOnly: true }),
    insuranceDiscounts(user.hospitalId, patientId),
  ]);
  const stocked = new Map((await withAvailable(lines.map((line) => line.medicine).filter(Boolean))).map((medicine) => [medicine.id, medicine]));

  return {
    ...prescription,
    doctor: doctor.name,
    patient: { id: patient.id, patientNo: patient.patientNo, name: patient.name, gender: patient.gender, dateOfBirth: patient.dateOfBirth },
    weight: weighed && { kg: Number(weighed.weight), takenAt: weighed.createdAt },
    allergies,
    allergiesChecked: allergies.length > 0 || Boolean(more.allergiesCheckedAt),
    deposit: toDeposit(more),
    insurances,
    stay: whereNow(more.admissions),
    lines: lines.map((line) => ({ ...line, medicine: line.medicine && stocked.get(line.medicine.id) })),
    taxRules,
  };
}

// -----------------------------------------------------------------------------
// Giving out
// -----------------------------------------------------------------------------

/** `[{ medicineId, quantity, prescribedId?, needed? }]` with the medicine itself. */
async function readWanted(hospitalId, raw) {
  if (!Array.isArray(raw) || !raw.length) throw ApiError.badRequest('Choose at least one medicine to give out');
  if (raw.length > MAX_LINES) throw ApiError.badRequest(`Give out at most ${MAX_LINES} medicines at once`);

  const ids = raw.map((item) => item?.medicineId).filter(isId);
  const list = await prisma.medicine.findMany({ where: { hospitalId, id: { in: ids } }, select: medicineSelect });
  const medicines = new Map(list.map((medicine) => [medicine.id, medicine]));

  return raw.map((item) => {
    const medicine = medicines.get(item?.medicineId);
    if (!medicine) throw ApiError.badRequest('A medicine is no longer on the list. Choose it again.');
    const name = fullName(medicine);
    const count = (value) => readWholeNumber(value, `The quantity of ${name}`, { min: 1, max: 10_000 });
    const quantity = count(item.quantity);
    const prescribedId = item.prescribedId ? readId(item.prescribedId, 'Open the prescription again') : null;

    if (!medicine.isActive) throw ApiError.conflict(`${name} was turned off in the medicine list.`, { code: 'NOT_SOLD' });
    if (medicine.saleRule === 'CONTROLLED') {
      throw ApiError.conflict(`${name} is a controlled medicine. It can't be given out here; use the legal register.`, { code: 'CONTROLLED' });
    }
    if (medicine.saleRule === 'PRESCRIPTION' && !prescribedId) {
      throw ApiError.conflict(`${name} needs a prescription from a doctor here.`, { code: 'NEEDS_PRESCRIPTION' });
    }
    return { medicine, quantity, prescribedId, needed: prescribedId && item.needed ? count(item.needed) : null };
  });
}

/** Not more than the prescription calls for, counting what was given before. Run with the prescription locked. */
async function checkAgainstPrescription(tx, consultationId, wanted) {
  const lines = new Map((await readLines(tx, consultationId)).map((line) => [line.id, line]));
  const giving = new Map();
  for (const item of wanted.filter((entry) => entry.prescribedId)) {
    const line = lines.get(item.prescribedId);
    if (!line) throw ApiError.badRequest('This medicine is not on the prescription. Open it again.');
    const total = (giving.get(line.id) ?? 0) + item.quantity;
    giving.set(line.id, total);
    // Without a number from the doctor, the first fill says how many it takes.
    item.needed = line.needed ?? Math.max(item.needed ?? 0, total);
    if (line.given + total > item.needed) {
      throw ApiError.conflict(
        line.given
          ? `${line.given} of ${item.needed} ${line.name} were already given. Only ${item.needed - line.given} can still be given.`
          : `The prescription is for ${item.needed} ${line.name}.`,
        { code: 'MORE_THAN_PRESCRIBED' },
      );
    }
  }
}

/** Medicines whose name shares a word with a recorded allergy. It can't know that amoxicillin is a penicillin. */
function matchAllergies(wanted, allergies) {
  const plain = (text) => text.toLowerCase();
  return wanted.flatMap(({ medicine }) =>
    allergies
      .filter(({ substance }) => plain(medicine.name).includes(plain(substance)) || plain(substance).includes(plain(medicine.name)))
      .map(({ substance }) => `${fullName(medicine)} (allergic to ${substance})`),
  );
}

/**
 * Give out medicines and take the money, or with `onStay: true` put them on the
 * account of the patient's hospital stay. `consultationId` for a prescription;
 * without one, optionally a `patientId` or a `customerName`. The pharmacist has
 * to have asked about allergies, and to say why if one matches all the same.
 *
 * Answers `{ bill }`, or `{ stay }` with where the patient is.
 */
export async function dispense(user, body) {
  if (body.onStay === true) return { stay: await giveToStay(user, body) };
  return {
    bill: await oncePerPayment(user, body.payment, { repeated: (bill) => getBill(user, bill.id), write: () => sell(user, body) }),
  };
}

/** Everything checked before anything leaves the shelf. `take(tx)` then locks the prescription and the shelf. */
async function prepareDispense(user, body) {
  const consultation = body.consultationId
    ? await findPrescription(user, readId(body.consultationId, 'Open the prescription again'))
    : null;
  const patientId = consultation?.patientId ?? (body.patientId ? (await getPatient(user.hospitalId, readId(body.patientId, 'Choose a patient'))).id : null);
  const customerName = patientId ? null : readText(body, 'customerName', 'Customer name', { maxLength: 120 });

  const wanted = await readWanted(user.hospitalId, body.lines);
  if (!consultation && wanted.some((item) => item.prescribedId)) throw ApiError.badRequest('Open the prescription again');
  if (body.allergiesAsked !== true) throw ApiError.badRequest('Ask about allergies first');

  const allergyReason = readText(body, 'allergyReason', 'The reason', { maxLength: 255 });
  const allergies = patientId ? await prisma.allergy.findMany({ where: { patientId, removedAt: null }, select: { substance: true } }) : [];
  const matches = matchAllergies(wanted, allergies);
  if (matches.length && !allergyReason) {
    throw ApiError.conflict(`This patient may be allergic: ${matches.join(', ')}. Ask the doctor, or write why it is safe.`, { code: 'ALLERGY_MATCH' });
  }

  // One line per medicine on the bill, whichever batches it comes from.
  const perMedicine = new Map();
  for (const { medicine, quantity } of wanted) {
    const line = perMedicine.get(medicine.id) ?? { medicine, quantity: 0 };
    perMedicine.set(medicine.id, { medicine, quantity: line.quantity + quantity });
  }
  return {
    patientId,
    customerName,
    charges: [...perMedicine.values()].map(({ medicine, quantity }) => ({
      kind: 'MEDICINE',
      description: fullName(medicine),
      quantity,
      unitPrice: Number(medicine.price),
      taxIncluded: medicine.pricePrinted,
    })),
    columns: {
      hospitalId: user.hospitalId,
      patientId,
      consultationId: consultation?.id ?? null,
      allergyReason: matches.length ? allergyReason : null,
      createdById: user.id,
    },
    take: async (tx) => {
      if (consultation) {
        // Two pharmacists filling one prescription take turns, so it isn't filled twice.
        await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${consultation.id} FOR UPDATE`;
        await checkAgainstPrescription(tx, consultation.id, wanted);
      }
      return takeFromStock(tx, user, wanted);
    },
  };
}

async function sell(user, body) {
  const { patientId, customerName, charges, columns, take } = await prepareDispense(user, body);
  const bill = await prepareBill(user, {
    patientId,
    customerName,
    payment: body.payment ?? {},
    permission: 'pharmacy:dispense',
    otherLines: charges,
  });
  const billId = await prisma.$transaction(async (tx) => {
    await startBill(tx, bill);
    const lines = await take(tx);
    const id = await issueBill(tx, bill);
    await tx.dispense.create({ data: { ...columns, billId: id, lines: { create: lines } } });
    return id;
  });
  return getBill(user, billId);
}

async function giveToStay(user, body) {
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const findRepeated = async () => {
    const given = await prisma.dispense.findUnique({
      where: { hospitalId_requestKey: { hospitalId: user.hospitalId, requestKey } },
      select: { admission: { select: currentStaySelect.select } },
    });
    return given && whereNow([given.admission]);
  };
  const repeated = await findRepeated();
  if (repeated) return repeated;

  try {
    const { patientId, charges, columns, take } = await prepareDispense(user, body);
    const patient = patientId && (await prisma.patient.findUnique({ where: { id: patientId }, select: { admissions: currentStaySelect } }));
    const stay = whereNow(patient?.admissions);
    if (!stay) throw ApiError.conflict('This patient is not admitted, so the medicines are paid for now.', { code: 'NOT_ADMITTED' });

    await prisma.$transaction(async (tx) => {
      assertAdmitted(await lockStay(tx, user, stay.id));
      const lines = await take(tx);
      const { id } = await tx.dispense.create({ data: { ...columns, admissionId: stay.id, requestKey, lines: { create: lines } }, select: { id: true } });
      await addCharges(tx, user, stay.id, charges, { dispenseId: id });
    });
    return stay;
  } catch (error) {
    const winner = error.code === 'P2002' || error instanceof ApiError ? await findRepeated() : null;
    if (winner) return winner;
    throw error;
  }
}

/**
 * Everything on a pharmacy bill comes back and the money is returned. The
 * pharmacist says whether it can be sold again; if not, it is simply gone from
 * stock. The prescription it was for is open again.
 */
export async function returnMedicines(user, billId, body) {
  const reason = readReturn(body);
  const given = await prisma.dispense.findFirst({
    where: { billId, hospitalId: user.hospitalId },
    select: { consultationId: true, bill: { select: { id: true, total: true, fromDeposit: true, patientId: true, refund: { select: { id: true } } } }, lines: { select: { medicineId: true, batchId: true, quantity: true } } },
  });
  if (!given) throw ApiError.notFound('No medicines were given out on this bill');
  if (given.bill.refund) throw alreadyRefunded();
  const refund = prepareRefund(user, given.bill, body, reason);

  try {
    await prisma.$transaction(async (tx) => {
      await startRefund(tx, refund);
      if (given.consultationId) await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${given.consultationId} FOR UPDATE`;
      if (body.backToStock) await putBack(tx, user, given.lines, reason);
      await writeRefund(tx, refund);
    });
  } catch (error) {
    if (error.code === 'P2002') throw alreadyRefunded();
    throw error;
  }
  return getBill(user, billId);
}

/** Medicines on a hospital stay's account come back: they leave the account, and nothing is refunded because nothing was paid. */
export async function returnFromStay(user, dispenseId, body) {
  const reason = readReturn(body);
  const given = await prisma.dispense.findFirst({
    where: { id: dispenseId, hospitalId: user.hospitalId, admissionId: { not: null } },
    select: { admissionId: true, consultationId: true, lines: { select: { medicineId: true, batchId: true, quantity: true } } },
  });
  if (!given) throw ApiError.notFound('These medicines are not on a hospital stay');

  await prisma.$transaction(async (tx) => {
    assertAccountOpen(await lockStay(tx, user, given.admissionId));
    if (given.consultationId) await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${given.consultationId} FOR UPDATE`;
    if (!(await cancelCharges(tx, user, { dispenseId }, reason))) throw ApiError.conflict('These medicines were already taken back.', { code: 'ALREADY_RETURNED' });
    if (body.backToStock) await putBack(tx, user, given.lines, reason);
  });
  return given.admissionId;
}

function readReturn(body) {
  if (typeof body.backToStock !== 'boolean') throw ApiError.badRequest('Say whether the medicines can go back on the shelf');
  return readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
}
