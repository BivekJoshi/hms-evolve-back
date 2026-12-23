import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { latestReadingFirst, readingsThatCount } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { isDay, localDay, onDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readId, readText, readWholeNumber } from '../../utils/readBody.js';
import { alreadyRefunded, getBill, issueBill, oncePerPayment, prepareBill, prepareRefund, startBill, startRefund, writeRefund } from './bill.service.js';
import { givesControlled, needWitness } from './controlled.service.js';
import { depositColumns, toDeposit } from './deposit.service.js';
import { fullName, medicineSelect, withAvailable } from './medicine.service.js';
import { getPatient, searchPatients } from './patient.service.js';
import { assertAlive } from './patientBooking.service.js';
import { insuranceDiscounts } from './patientInsurance.service.js';
import { checkMedicines, refuseSevere } from './prescribing.service.js';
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
 * doctor wrote, or, if the doctor didn't say, as the pharmacist said it needs. So
 * is all of it once a patient gave back what was left over, and one the doctor stopped.
 * `filter` picks them by the consultation `c`.
 */
const prescriptionStatuses = (hospitalId, filter, order) => prisma.$queryRaw`
  WITH medicine AS (
    SELECT c.id, c.finished_at, EXISTS (SELECT 1 FROM medicine_stops s WHERE s.prescribed_id = p.id) AS stopped,
           COALESCE(SUM(l.quantity) FILTER (WHERE r.id IS NULL AND k.id IS NULL), 0) AS given,
           COALESCE(p.quantity, MAX(l.needed) FILTER (WHERE r.id IS NULL AND k.id IS NULL), 1) AS needed
    FROM consultations c
    JOIN prescribed_medicines p ON p.consultation_id = c.id
    LEFT JOIN dispense_lines l ON l.prescribed_id = p.id
    LEFT JOIN dispenses d ON d.id = l.dispense_id
    LEFT JOIN refunds r ON r.bill_id = d.bill_id
    LEFT JOIN LATERAL (SELECT id FROM admission_charges WHERE dispense_id = d.id AND cancelled_at IS NOT NULL LIMIT 1) k ON TRUE
    WHERE c.hospital_id = ${hospitalId} AND c.finished_at IS NOT NULL AND ${filter}
    GROUP BY c.id, p.id
  )
  SELECT id, CASE WHEN BOOL_AND(stopped OR given >= needed) OR EXISTS (SELECT 1 FROM dispenses k WHERE k.consultation_id = medicine.id AND k.rest_of_id IS NOT NULL) THEN 'DONE' WHEN BOOL_OR(given > 0) THEN 'PART' ELSE 'WAITING' END AS status
  FROM medicine GROUP BY id, finished_at ORDER BY finished_at ${order}, id LIMIT ${QUEUE_LIMIT}`;

/**
 * A day's prescriptions, oldest first; or, when searching, a patient's from any
 * day, latest first. With how many there are in each status.
 */
export async function listPrescriptions(user, query) {
  const search = query.search?.toString().trim();
  const { gte, lt } = onDay(isDay(query.day) ? query.day : localDay());
  // Found like everywhere else: words in any order, numbers however they are written.
  const found = search && (await prisma.patient.findMany({ where: { hospitalId: user.hospitalId, ...searchPatients(query), consultations: { some: { finishedAt: { not: null } } } }, select: { id: true }, orderBy: { id: 'desc' }, take: QUEUE_LIMIT }));
  const filter = found
    ? Prisma.sql`c.patient_id = ANY(${found.map((patient) => patient.id)}::int[])`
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
      stop: { select: { stoppedAt: true, reason: true, stoppedBy: { select: { name: true } } } },
    },
    orderBy: { position: 'asc' },
  });
  return lines.map(({ given, quantity, stop, ...line }) => {
    const needed = quantity ?? (given.length ? Math.max(...given.map((item) => item.needed ?? 0)) || null : null);
    const total = given.reduce((sum, item) => sum + item.quantity, 0);
    const rest = needed === null ? null : Math.max(0, needed - total);
    return { ...line, stop: stop && { ...stop, stoppedBy: stop.stoppedBy.name }, quantity, needed, given: total, remaining: stop ? 0 : rest };
  });
}

async function findPrescription(user, consultationId) {
  const consultation = await prisma.consultation.findFirst({
    where: { id: consultationId, hospitalId: user.hospitalId, finishedAt: { not: null }, medicines: { some: {} } },
    select: { id: true, kind: true, finishedAt: true, warnings: true, warningReason: true, patientId: true, doctorId: true, doctor: { select: { name: true } } },
  });
  if (!consultation) throw ApiError.notFound('Prescription not found');
  return consultation;
}

/** Everything needed to fill it, stock, prices and taxes included, in one answer. */
export async function openPrescription(user, consultationId) {
  const { patientId, doctorId: _doctorId, doctor, ...prescription } = await findPrescription(user, consultationId);
  const [lines, patient, weighed, allergies, more, taxRules, insurances, allowsControlled] = await Promise.all([
    readLines(prisma, consultationId),
    getPatient(user.hospitalId, patientId),
    prisma.vitalSigns.findFirst({ where: { patientId, weight: { not: null }, ...readingsThatCount }, select: { weight: true, createdAt: true }, orderBy: latestReadingFirst }),
    prisma.allergy.findMany({ where: { patientId, removedAt: null }, select: { id: true, substance: true, reaction: true, isSevere: true }, orderBy: { id: 'asc' } }),
    prisma.patient.findUnique({ where: { id: patientId }, select: { allergiesCheckedAt: true, ...depositColumns, admissions: currentStaySelect } }),
    listTaxRules(user.hospitalId, { activeOnly: true }),
    insuranceDiscounts(user.hospitalId, patientId),
    givesControlled(user.hospitalId),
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
    givesControlled: allowsControlled,
  };
}

// -----------------------------------------------------------------------------
// Giving out
// -----------------------------------------------------------------------------

/** `[{ medicineId, quantity, prescribedId?, needed? }]` with the medicine itself. */
async function readWanted(hospitalId, raw) {
  const allowsControlled = await givesControlled(hospitalId);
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
    if (medicine.saleRule === 'CONTROLLED' && !allowsControlled) {
      throw ApiError.conflict(`${name} is a controlled medicine. It can't be given out here; use the legal register.`, { code: 'CONTROLLED' });
    }
    if (medicine.saleRule !== 'ANYONE' && !prescribedId) {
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
    if (line.stop) throw ApiError.conflict(`${line.stop.stoppedBy} has stopped ${line.name}. It can't be given out any more.`, { code: 'STOPPED' });
    if (item.medicine.saleRule === 'CONTROLLED' && line.medicine && line.medicine.id !== item.medicine.id) {
      throw ApiError.conflict(`The doctor prescribed ${line.name}. A controlled medicine can't take its place.`, { code: 'NOT_AS_PRESCRIBED' });
    }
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

/**
 * Warnings about what is given out now: allergies for all of it, and for what no
 * doctor prescribed also how it goes with the rest. An allergy that was
 * life-threatening ends it here.
 */
async function warnAbout(hospitalId, patientId, wanted) {
  const toLine = ({ medicine }) => ({ medicineId: medicine.id, name: fullName(medicine) });
  const prescribed = wanted.filter((item) => item.prescribedId).map(toLine);
  const [forPrescribed, forOthers] = await Promise.all([
    checkMedicines(hospitalId, patientId, prescribed),
    checkMedicines(hospitalId, patientId, wanted.filter((item) => !item.prescribedId).map(toLine), { beside: prescribed }),
  ]);
  const warnings = [...forPrescribed.filter((warning) => warning.kind === 'ALLERGY'), ...forOthers];
  refuseSevere(warnings, 'It can not be given out. Ask the doctor for another medicine.');
  return warnings.filter((warning) => warning.level === 'REASON').map((warning) => warning.text);
}

/**
 * Give out medicines and take the money, or with `onStay: true` put them on the
 * account of the patient's hospital stay. `consultationId` for a prescription;
 * without one, optionally a `patientId` or a `customerName`. The pharmacist has
 * to have asked about allergies, and to say why if there is a warning all the same.
 * A controlled medicine also needs `receiverName` and a witness (controlled.service.js).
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
  const warnings = await warnAbout(user.hospitalId, patientId, wanted);
  if (warnings.length && !allergyReason) {
    throw ApiError.conflict(`${warnings.join('. ')}. Ask the doctor, or write why it is safe.`, { code: 'ALLERGY_MATCH' });
  }

  const controlled = wanted.filter(({ medicine }) => medicine.saleRule === 'CONTROLLED').map(({ medicine }) => medicine.id);
  const register = controlled.length
    ? {
        patientId,
        prescribedById: consultation.doctorId,
        receiverName: readText(body, 'receiverName', 'Who takes the medicine', { maxLength: 120, required: true }),
        receiverIdNo: readText(body, 'receiverIdNo', 'The number of their identity card', { maxLength: 60 }),
        witnessId: await needWitness(user, controlled, body),
      }
    : {};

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
      medicineId: medicine.id,
      description: fullName(medicine),
      quantity,
      unitPrice: Number(medicine.price),
      taxIncluded: medicine.pricePrinted,
    })),
    columns: {
      hospitalId: user.hospitalId,
      patientId,
      consultationId: consultation?.id ?? null,
      allergyReason: warnings.length ? allergyReason : null,
      createdById: user.id,
    },
    take: async (tx) => {
      if (consultation) {
        // Two pharmacists filling one prescription take turns, so it isn't filled twice.
        await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${consultation.id} FOR UPDATE`;
        await checkAgainstPrescription(tx, consultation.id, wanted);
      }
      return takeFromStock(tx, user, wanted, register);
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
    otherLines: charges.map(({ medicineId: _medicineId, ...line }) => line),
  });
  const billId = await prisma.$transaction(async (tx) => {
    if (patientId) await assertAlive(tx, patientId); // on a stay it is still written down: it may have been used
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
    select: { consultationId: true, bill: { select: { id: true, total: true, fromDeposit: true, patientId: true, refund: { select: { id: true } } } }, lines: { select: { medicineId: true, batchId: true, quantity: true, cost: true } } },
  });
  if (!given) throw ApiError.notFound('No medicines were given out on this bill');
  if (given.bill.refund) throw alreadyRefunded();
  const refund = prepareRefund(user, given.bill, body, reason);
  const register = body.backToStock ? { patientId: given.bill.patientId, witnessId: await needWitness(user, given.lines.map((line) => line.medicineId), body) } : {};

  try {
    await prisma.$transaction(async (tx) => {
      await startRefund(tx, refund);
      if (given.consultationId) await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${given.consultationId} FOR UPDATE`;
      if (body.backToStock) await putBack(tx, user, given.lines, reason, register);
      await writeRefund(tx, refund);
    });
  } catch (error) {
    if (error.code === 'P2002') throw alreadyRefunded();
    throw error;
  }
  return getBill(user, billId);
}

/** How many of each medicine come back: `{ charge, quantity }`, from `[{ chargeId, quantity }]`, or all of them if it isn't sent. */
function readComingBack(charges, raw) {
  if (raw === undefined || raw === null) return charges.map((charge) => ({ charge, quantity: charge.quantity }));
  if (!Array.isArray(raw)) throw ApiError.badRequest('Send what comes back as a list');
  const counts = new Map(raw.map((item) => [item?.chargeId, item?.quantity]));
  const back = charges.map((charge) => ({ charge, quantity: readWholeNumber(counts.get(charge.id) ?? 0, `How many ${charge.description} come back`, { min: 0, max: charge.quantity }) }));
  if (!back.some(({ quantity }) => quantity)) throw ApiError.badRequest('Enter how many come back');
  return back;
}

/** Part the lines of one dispense: those that come back, the batch that expires last first, and those that stay. */
function partLines(lines, back) {
  const left = new Map(back.map(({ charge, quantity }) => [charge.medicineId, quantity]));
  const parts = { back: [], kept: [] };
  for (const { cost, quantity, ...line } of [...lines].reverse()) {
    const coming = Math.min(left.get(line.medicineId) ?? 0, quantity);
    left.set(line.medicineId, (left.get(line.medicineId) ?? 0) - coming);
    const value = coming === quantity ? Number(cost) : toRupees(Math.round((toPaisa(cost) * coming) / quantity));
    if (coming) parts.back.push({ ...line, quantity: coming, cost: value });
    if (coming < quantity) parts.kept.unshift({ ...line, quantity: quantity - coming, cost: toRupees(toPaisa(cost) - toPaisa(value)) });
  }
  return parts;
}

/**
 * Medicines on a hospital stay's account come back, all or with `returned` some of
 * them: `{ returned: [{ chargeId, quantity }], backToStock, reason }`. Nothing is
 * refunded because nothing was paid. What the patient keeps goes back on the
 * account as a dispense of its own.
 */
export async function returnFromStay(user, dispenseId, body) {
  const reason = readReturn(body);
  const given = await prisma.dispense.findFirst({
    where: { id: dispenseId, hospitalId: user.hospitalId, admissionId: { not: null } },
    select: {
      admissionId: true,
      consultationId: true,
      patientId: true,
      lines: { select: { medicineId: true, batchId: true, quantity: true, cost: true, prescribedId: true, needed: true }, orderBy: { id: 'asc' } },
      charges: { where: { cancelledAt: null }, select: { id: true, kind: true, medicineId: true, description: true, quantity: true, unitPrice: true, taxIncluded: true }, orderBy: { id: 'asc' } },
    },
  });
  if (!given) throw ApiError.notFound('These medicines are not on a hospital stay');
  if (!given.charges.length) throw alreadyReturned();
  const back = readComingBack(given.charges, body.returned);
  const isAll = back.every(({ charge, quantity }) => quantity === charge.quantity);
  if (!isAll && given.charges.some((charge) => !charge.medicineId)) throw ApiError.conflict('This was given out before the app kept count of single medicines. Take all of it back, and give out again what stays.', { code: 'ONLY_ALL' });
  const parts = isAll ? { back: given.lines, kept: [] } : partLines(given.lines, back);
  const register = body.backToStock ? { patientId: given.patientId, witnessId: await needWitness(user, parts.back.map((line) => line.medicineId), body) } : {};

  await prisma.$transaction(async (tx) => {
    assertAccountOpen(await lockStay(tx, user, given.admissionId));
    if (given.consultationId) await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${given.consultationId} FOR UPDATE`;
    if (!(await cancelCharges(tx, user, { dispenseId }, reason))) throw alreadyReturned();
    if (body.backToStock) await putBack(tx, user, parts.back, reason, register);
    if (!parts.kept.length) return;
    const { admissionId, consultationId, patientId } = given;
    const rest = await tx.dispense.create({ data: { hospitalId: user.hospitalId, admissionId, consultationId, patientId, restOfId: dispenseId, createdById: user.id, lines: { create: parts.kept } }, select: { id: true } });
    const charges = back.filter(({ charge, quantity }) => quantity < charge.quantity).map(({ charge: { id: _id, ...charge }, quantity }) => ({ ...charge, quantity: charge.quantity - quantity }));
    await addCharges(tx, user, admissionId, charges, { dispenseId: rest.id });
  });
  return given.admissionId;
}

const alreadyReturned = () => ApiError.conflict('These medicines were already taken back.', { code: 'ALREADY_RETURNED' });

function readReturn(body) {
  if (typeof body.backToStock !== 'boolean') throw ApiError.badRequest('Say whether the medicines can go back on the shelf');
  return readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
}
