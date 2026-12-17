import { ApiError } from '../../utils/ApiError.js';
import { localDay, onDay, sayMoment } from '../../utils/localTime.js';

/** What a new booking has to do with the patient's record. */

const notBooked = { OR: [{ appointmentId: null }, { appointment: { status: { in: ['CANCELLED', 'NO_SHOW'] } } }] };

/** Referrals accepted by a doctor here, and no visit booked for them yet. */
export const stillToBook = { status: 'ACCEPTED', toDoctorId: { not: null }, ...notBooked };

/** Nothing new for someone whose death is on record. */
export async function assertAlive(tx, patientId) {
  const { diedAt } = await tx.patient.findUnique({ where: { id: patientId }, select: { diedAt: true } });
  if (diedAt) throw ApiError.conflict("This patient's death is on record.", { code: 'PATIENT_DIED' });
}

/**
 * Refuse a visit the patient already has: one with this doctor that day, or a booking at the
 * same time. Not when `isMeant`: then somebody was asked. It locks the patient, so that two
 * desks at once take turns.
 */
export async function assertNotBooked(tx, { patientId, doctorId, startsAt, endsAt, isWalkIn = false }, isMeant) {
  await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
  if (isMeant) return;
  // Without a booking they wait by number, so being at two doors at once is nothing unusual.
  const atThatTime = isWalkIn ? [] : [{ isWalkIn: false, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } }];
  const known = await tx.appointment.findFirst({
    where: { patientId, status: { in: ['BOOKED', 'CHECKED_IN'] }, OR: [{ doctorId, startsAt: onDay(localDay(startsAt)) }, ...atThatTime] },
    select: { id: true, status: true, startsAt: true, tokenNo: true, paidBillId: true, patient: { select: { name: true } }, doctor: { select: { name: true } } },
    orderBy: { startsAt: 'asc' },
  });
  if (!known) return;
  const { id, status, patient, doctor } = known;
  const where = status === 'BOOKED' ? `is already booked with ${doctor.name}: ${sayMoment(known.startsAt)}` : `is already waiting for ${doctor.name}, with token ${known.tokenNo}`;
  throw ApiError.conflict(`${patient.name} ${where}${known.paidBillId ? ', and has paid' : ''}.`, { code: 'ALREADY_BOOKED', appointmentId: id });
}

/**
 * Right after an appointment is made, in the same transaction. Having written it
 * holds the patient's row, so a death recorded at this moment either shows here or
 * finds the appointment and cancels it.
 */
export async function settleBooking(tx, { id, patientId, doctorId }) {
  await assertAlive(tx, patientId);
  await tx.referral.updateMany({ where: { patientId, toDoctorId: doctorId, status: { in: ['SENT', 'ACCEPTED'] }, ...notBooked }, data: { appointmentId: id } });
}

/** The same once an appointment is with another doctor than before: a referral to the first one has to be booked again. */
export async function settleMove(tx, booking) {
  await tx.referral.updateMany({ where: { appointmentId: booking.id }, data: { appointmentId: null } });
  await settleBooking(tx, booking);
}
