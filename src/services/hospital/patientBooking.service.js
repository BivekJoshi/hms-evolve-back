import { ApiError } from '../../utils/ApiError.js';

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
 * Right after an appointment is made, in the same transaction. Having written it
 * holds the patient's row, so a death recorded at this moment either shows here or
 * finds the appointment and cancels it.
 */
export async function settleBooking(tx, { id, patientId, doctorId }) {
  await assertAlive(tx, patientId);
  await tx.referral.updateMany({ where: { patientId, toDoctorId: doctorId, status: { in: ['SENT', 'ACCEPTED'] }, ...notBooked }, data: { appointmentId: id } });
}
