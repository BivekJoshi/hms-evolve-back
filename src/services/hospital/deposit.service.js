import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { paginate } from '../../utils/pagination.js';
import { readMethod } from '../../utils/paymentMethod.js';
import { isId, readPrice, readText } from '../../utils/readBody.js';

/**
 * Money a patient pays in advance: when admitted, or for treatment later on.
 * There are two pots. TREATMENT pays for anything, MEDICINE for medicines only.
 *
 * Every change goes through move(), which writes the new balance and the entry
 * explaining it together; the database refuses one without the other, and
 * refuses a balance below zero.
 *
 * Whatever else a transaction locks, it locks the patient first (lockDeposit),
 * so two people working on one patient take turns and never wait on each other.
 */

const COLUMNS = { TREATMENT: 'depositTreatment', MEDICINE: 'depositMedicine' };
const POTS = Object.keys(COLUMNS);
const HISTORY_LENGTH = 100;

export const depositColumns = { depositTreatment: true, depositMedicine: true };

/** `{ TREATMENT: 5000, MEDICINE: 0 }` from a patient's columns. */
export const toDeposit = (patient) => Object.fromEntries(POTS.map((pot) => [pot, Number(patient[COLUMNS[pot]])]));

/** The same for a patient's id; null when there is no such patient here. */
export async function readDepositOf(hospitalId, patientId) {
  const patient = isId(patientId) ? await prisma.patient.findFirst({ where: { id: patientId, hospitalId }, select: depositColumns }) : null;
  return patient && toDeposit(patient);
}

export async function lockDeposit(tx, patientId) {
  await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
  return toDeposit(await tx.patient.findUnique({ where: { id: patientId }, select: depositColumns }));
}

/** Change one pot. `amount` is added, so it is negative when money leaves. */
async function move(tx, user, patientId, { pot, amount, ...entry }) {
  const column = COLUMNS[pot];
  const { [column]: balance } = await tx.patient.update({
    where: { id: patientId },
    data: { [column]: { increment: amount } },
    select: { [column]: true },
  });
  await tx.depositEntry.create({ data: { ...entry, hospitalId: user.hospitalId, patientId, pot, amount, balance, createdById: user.id } });
}

async function nextReceipt(tx, user) {
  const { lastReceiptNo } = await tx.hospital.update({
    where: { id: user.hospitalId },
    data: { lastReceiptNo: { increment: 1 } },
    select: { lastReceiptNo: true },
  });
  return lastReceiptNo;
}

// -----------------------------------------------------------------------------
// Paying bills with it
// -----------------------------------------------------------------------------

/**
 * Which pots `amount` comes out of: medicines from the medicine pot first, so
 * that the money which can pay for anything is kept for everything else.
 */
export function splitDeposit(deposit, amount, medicineTotal) {
  const wanted = toPaisa(amount);
  const medicine = Math.min(wanted, toPaisa(deposit.MEDICINE), toPaisa(medicineTotal));
  if (wanted - medicine > toPaisa(deposit.TREATMENT)) {
    const most = toRupees(medicine + toPaisa(deposit.TREATMENT));
    throw ApiError.conflict(`The deposit has changed. It can now pay NPR ${most} of this bill.`, { code: 'DEPOSIT_CHANGED' });
  }
  return { MEDICINE: toRupees(medicine), TREATMENT: toRupees(wanted - medicine) };
}

/** Take what a bill uses. `parts` is splitDeposit()'s answer, with the patient locked since. */
export async function payFromDeposit(tx, user, { patientId, billId, parts }) {
  for (const pot of POTS) {
    if (parts[pot] > 0) await move(tx, user, patientId, { pot, change: 'USED', amount: -parts[pot], billId });
  }
}

/** A refunded bill's deposit goes back where it came from, and `rest` as well if the patient wants to keep it here. */
export async function refundToDeposit(tx, user, { patientId, billId, rest = 0 }) {
  const used = await tx.depositEntry.findMany({ where: { billId, change: 'USED' }, select: { pot: true, amount: true } });
  const back = Object.fromEntries(POTS.map((pot) => [pot, 0]));
  for (const { pot, amount } of used) back[pot] += toPaisa(-amount);
  back.TREATMENT += toPaisa(rest);
  for (const pot of POTS) {
    if (back[pot] > 0) await move(tx, user, patientId, { pot, change: 'REFUNDED', amount: toRupees(back[pot]), billId });
  }
}

// -----------------------------------------------------------------------------
// Paying in and giving back
// -----------------------------------------------------------------------------

/** What the desk sent: `{ treatment, medicine, method, reference, requestKey }`. Null when no money is paid in. */
export function readPaidIn(body) {
  const amounts = {
    TREATMENT: readPrice(body?.treatment || 0, 'The deposit for treatment'),
    MEDICINE: readPrice(body?.medicine || 0, 'The deposit for medicines'),
  };
  if (!amounts.TREATMENT && !amounts.MEDICINE) return null;
  return {
    amounts,
    method: readMethod(body.method),
    reference: readText(body, 'reference', 'Reference', { maxLength: 100 }),
    requestKey: readText(body, 'requestKey', 'The payment key', { maxLength: 64, required: true }),
  };
}

/** Write what readPaidIn() read, on one slip. Call it last: it locks the hospital. */
export async function payIn(tx, user, patientId, { amounts, ...entry }) {
  const receiptNo = await nextReceipt(tx, user);
  for (const pot of POTS) {
    if (amounts[pot] > 0) await move(tx, user, patientId, { ...entry, pot, change: 'PAID_IN', amount: amounts[pot], receiptNo });
  }
}

/** Run a change of the deposit; if the same one was sent before, it is already done. */
async function once(user, patientId, requestKey, write) {
  const done = () => prisma.depositEntry.count({ where: { hospitalId: user.hospitalId, patientId, requestKey } });
  if (!(await done())) {
    try {
      await prisma.$transaction(async (tx) => write(tx, await lockDeposit(tx, patientId)));
    } catch (error) {
      if (error.code !== 'P2002' || !(await done())) throw error;
    }
  }
  return getDeposit(user, patientId);
}

export async function takeDeposit(user, patientId, body) {
  await findDepositor(user, patientId);
  const paid = readPaidIn(body);
  if (!paid) throw ApiError.badRequest('Enter how much is paid in');
  return once(user, patientId, paid.requestKey, (tx) => payIn(tx, user, patientId, paid));
}

/** Give the patient money back from one pot. */
export async function giveBackDeposit(user, patientId, body) {
  await findDepositor(user, patientId);
  const pot = POTS.includes(body.pot) ? body.pot : null;
  if (!pot) throw ApiError.badRequest('Choose which deposit to give back');
  const amount = readPrice(body.amount, 'The amount');
  if (!amount) throw ApiError.badRequest('Enter how much is given back');
  const entry = {
    pot,
    change: 'PAID_OUT',
    amount: -amount,
    method: readMethod(body.method),
    reason: readText(body, 'reason', 'Reason', { maxLength: 255 }),
    requestKey: readText(body, 'requestKey', 'The payment key', { maxLength: 64, required: true }),
  };
  return once(user, patientId, entry.requestKey, async (tx, deposit) => {
    if (amount > deposit[pot]) throw ApiError.conflict(`Only NPR ${deposit[pot]} is left in this deposit.`, { code: 'DEPOSIT_CHANGED' });
    await move(tx, user, patientId, { ...entry, receiptNo: await nextReceipt(tx, user) });
  });
}

// -----------------------------------------------------------------------------
// Looking it up
// -----------------------------------------------------------------------------

const depositorSelect = { id: true, patientNo: true, name: true, phone: true, ...depositColumns };

const toDepositor = ({ depositTreatment, depositMedicine, ...patient }) => ({ ...patient, deposit: toDeposit({ depositTreatment, depositMedicine }) });

async function findDepositor(user, patientId) {
  const patient = await prisma.patient.findFirst({ where: { id: patientId, hospitalId: user.hospitalId }, select: depositorSelect });
  if (!patient) throw ApiError.notFound('Patient not found');
  return toDepositor(patient);
}

/** A patient's balances and history, newest first, with what a slip needs. */
export async function getDeposit(user, patientId) {
  const [patient, entries, hospital] = await Promise.all([
    findDepositor(user, patientId),
    prisma.depositEntry.findMany({
      where: { patientId, hospitalId: user.hospitalId },
      select: {
        id: true,
        pot: true,
        change: true,
        amount: true,
        balance: true,
        method: true,
        reference: true,
        reason: true,
        receiptNo: true,
        createdAt: true,
        bill: { select: { id: true, billNo: true } },
        createdBy: { select: { name: true } },
      },
      orderBy: { id: 'desc' },
      take: HISTORY_LENGTH,
    }),
    prisma.hospital.findUnique({
      where: { id: user.hospitalId },
      select: { name: true, phone: true, kyb: { select: { panVat: true, street: true, city: true } } },
    }),
  ]);
  return {
    patient,
    hospital: {
      name: hospital.name,
      phone: hospital.phone,
      panVat: hospital.kyb?.panVat ?? null,
      address: [hospital.kyb?.street, hospital.kyb?.city].filter(Boolean).join(', ') || null,
    },
    entries: entries.map(({ createdBy, amount, balance, ...entry }) => ({
      ...entry,
      amount: Number(amount),
      balance: Number(balance),
      createdBy: createdBy.name,
    })),
  };
}

/** Patients the hospital holds money for, or any patient when searching. With how much it holds in all. */
export async function listDeposits(user, query) {
  const search = query.search?.toString().trim();
  const held = { hospitalId: user.hospitalId, OR: POTS.map((pot) => ({ [COLUMNS[pot]]: { gt: 0 } })) };
  const where = search
    ? {
        hospitalId: user.hospitalId,
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search } },
          ...(isId(Number(search)) ? [{ patientNo: Number(search) }] : []),
        ],
      }
    : held;
  const [page, sums] = await Promise.all([
    paginate(query, {
      count: () => prisma.patient.count({ where }),
      find: (range) => prisma.patient.findMany({ where, ...range, select: depositorSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] }),
    }),
    prisma.patient.aggregate({ where: held, _sum: depositColumns }),
  ]);
  return { ...page, rows: page.rows.map(toDepositor), held: toDeposit(sums._sum) };
}
