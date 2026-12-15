import { ApiError } from '../../utils/ApiError.js';
import { bedDays } from '../../utils/bedDays.js';

/**
 * The account of a hospital stay: what is collected while the patient is
 * admitted, to be paid with one bill at the end. Services, medicines and lab
 * tests are charges; the bed is worked out from the days.
 *
 * Everything that adds to it or takes from it locks the stay first (lockStay), so
 * nothing can slip in while the final bill is being made.
 */

/** Where an admitted patient is now, to select from a patient; read it with whereNow(). */
export const currentStaySelect = {
  where: { status: 'ADMITTED' },
  select: { id: true, admissionNo: true, stays: { where: { endedAt: null }, select: { wardName: true, bedName: true } } },
};

/** `{ id, admissionNo, wardName, bedName }`, or null for someone who is not admitted. */
export function whereNow([admission] = []) {
  if (!admission) return null;
  const { stays, ...stay } = admission;
  return { ...stay, wardName: stays[0]?.wardName ?? null, bedName: stays[0]?.bedName ?? null };
}

export async function lockStay(tx, user, id) {
  await tx.$queryRaw`SELECT id FROM admissions WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR NO KEY UPDATE`;
  const admission = await tx.admission.findFirst({
    where: { id, hospitalId: user.hospitalId },
    select: { id: true, status: true, patientId: true, doctorId: true, readyAt: true, paidBillId: true },
  });
  if (!admission) throw ApiError.notFound('Admission not found');
  return admission;
}

/** For treatment: the patient has to be in the hospital. */
export function assertAdmitted({ status }) {
  if (status === 'REQUESTED') throw ApiError.conflict('This patient has not been given a bed yet.', { code: 'NOT_ADMITTED' });
  if (status !== 'ADMITTED') throw ApiError.conflict('This patient is no longer admitted.', { code: 'NOT_ADMITTED' });
}

/** For the account: until the final bill is paid, and again if that bill was refunded. */
export function assertAccountOpen({ status, paidBillId }) {
  if (paidBillId) throw ApiError.conflict('The final bill has been paid, so this account is closed.', { code: 'ACCOUNT_CLOSED' });
  if (status !== 'ADMITTED' && status !== 'DISCHARGED') assertAdmitted({ status });
}

/** Put bill lines on a locked stay's account. `source` says what they are for: a dispense, a lab order, a request key. */
export const addCharges = (tx, user, admissionId, lines, source) =>
  tx.admissionCharge.createMany({ data: lines.map((line) => ({ ...line, ...source, admissionId, createdById: user.id })) });

/** Take the charges `where` names off a locked stay's account. They stay on record, marked. Returns how many. */
export async function cancelCharges(tx, user, where, cancelReason = null) {
  const { count } = await tx.admissionCharge.updateMany({
    where: { ...where, cancelledAt: null },
    data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason },
  });
  return count;
}

export const accountSelect = {
  stays: {
    select: { id: true, wardName: true, bedName: true, dailyPrice: true, startedAt: true, endedAt: true },
    orderBy: { id: 'asc' },
  },
  charges: {
    where: { cancelledAt: null },
    select: { kind: true, serviceId: true, description: true, quantity: true, unitPrice: true, taxIncluded: true },
    orderBy: { id: 'asc' },
  },
};

/** The account as bill lines: days in each ward, then the charges, with the same thing at the same price added up. */
export function accountLines({ stays, charges }, until) {
  const beds = bedDays(stays, until)
    .filter((stay) => stay.days > 0)
    .map((stay) => ({ kind: 'BED', serviceId: null, description: `Bed: ${stay.wardName}`, quantity: stay.days, unitPrice: stay.dailyPrice, taxIncluded: false }));

  const lines = new Map();
  for (const { unitPrice, ...line } of [...beds, ...charges]) {
    const price = Number(unitPrice);
    const key = JSON.stringify([line.kind, line.serviceId, line.description, price, line.taxIncluded]);
    const same = lines.get(key);
    if (same) same.quantity += line.quantity;
    else lines.set(key, { ...line, unitPrice: price });
  }
  return [...lines.values()];
}
