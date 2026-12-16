import prisma from '../../lib/prisma.js';
import { appointmentSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { cleanBookingCode } from '../../utils/bookingCode.js';
import { localDay, sayDay, toDateColumn } from '../../utils/localTime.js';
import { findAppointment, readBooking, toAppointment, wrongStatus } from './appointment.service.js';
import { consultationDue, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { settleBooking } from './patientBooking.service.js';
import { isOffNow } from './slot.service.js';

/**
 * Arriving at the hospital: find the booking by the code on its ticket, take the
 * payment if it is still due, check the patient in, and give them their number in
 * the doctor's queue for the day.
 */

export function findByTicket(user, rawCode) {
  const message = 'No booking has this code. Check it and try again.';
  const bookingCode = cleanBookingCode(rawCode);
  if (!bookingCode) throw ApiError.notFound(message);
  return findAppointment(user, { bookingCode }, message);
}

/**
 * The doctor's next number today, counted up by the database in one statement:
 * two desks asking at once get two numbers. Call it inside the transaction that
 * uses the number, so a failed check-in gives it back.
 */
async function nextToken(tx, doctorId, day) {
  const [{ last_no: tokenNo }] = await tx.$queryRaw`
    INSERT INTO token_counters (doctor_id, day, last_no) VALUES (${doctorId}, ${day}::date, 1)
    ON CONFLICT (doctor_id, day) DO UPDATE SET last_no = token_counters.last_no + 1
    RETURNING last_no`;
  return { tokenNo, tokenDay: toDateColumn(day) };
}

const arrival = (user) => ({ status: 'CHECKED_IN', checkedInAt: new Date(), checkedInById: user.id });

/** Patients pay before they are seen. The desk sends the payment along with the check-in. */
const paymentRequired = (doctorName) =>
  ApiError.conflict(`${doctorName}'s fee has not been paid yet.`, { code: 'PAYMENT_REQUIRED' });

/**
 * Check a booked patient in, taking `payment` in the same step if they haven't
 * paid: either both happen or neither. Doing it twice returns the number they
 * already have, and charges nothing.
 */
export async function checkIn(user, id, { payment } = {}) {
  const booking = await findAppointment(user, { id });
  if (booking.status === 'CHECKED_IN') return { appointment: booking, alreadyCheckedIn: true };
  if (booking.status !== 'BOOKED') throw wrongStatus(booking);

  const today = localDay();
  if (localDay(booking.startsAt) !== today) {
    throw ApiError.conflict(`This appointment is for ${sayDay(booking.startsAt)}. Reschedule it to check in today.`, {
      code: 'WRONG_DAY',
    });
  }

  const due = consultationDue(booking);
  if (due && !payment) throw paymentRequired(booking.doctor.name);
  const bill = payment && (await prepareBill(user, { patientId: booking.patient.id, appointmentId: id, consultation: due, payment }));

  const checkedIn = await prisma.$transaction(async (tx) => {
    if (bill) await startBill(tx, bill);
    // Claim it first: of two desks at once, only one gets past this line. Nor does
    // anyone if it was paid or refunded since we looked.
    const { count } = await tx.appointment.updateMany({
      where: { id, status: 'BOOKED', paidBillId: booking.paidBill?.id ?? null },
      data: arrival(user),
    });
    if (!count) return null;
    const token = await nextToken(tx, booking.doctor.id, today);
    await tx.appointment.update({ where: { id }, data: token });
    if (bill) await issueBill(tx, bill);
    return tx.appointment.findUnique({ where: { id }, select: appointmentSelect });
  });
  if (checkedIn) return { appointment: toAppointment(checkedIn), alreadyCheckedIn: false };

  const now = await findAppointment(user, { id });
  if (now.status === 'BOOKED') throw ApiError.conflict('This booking has just changed. Try again.', { code: 'CHANGED' });
  if (now.status !== 'CHECKED_IN') throw wrongStatus(now);
  return { appointment: now, alreadyCheckedIn: true };
}

/** A patient who came without a booking: paid, booked and checked in at once. They queue by number and take nobody's time. */
export function addWalkIn(user, body) {
  return oncePerPayment(user, body.payment, {
    repeated: (bill) => findAppointment(user, { id: bill.appointmentId }),
    write: () => createWalkIn(user, body),
  });
}

async function createWalkIn(user, { payment, ...body }) {
  const { doctor, columns } = await readBooking(user, body);
  if (await isOffNow(doctor.id)) throw ApiError.conflict(`${doctor.name} is away right now.`, { code: 'DOCTOR_AWAY' });

  const due = doctor.consultationFee > 0 ? { doctorName: doctor.name, fee: doctor.consultationFee } : null;
  if (due && !payment) throw paymentRequired(doctor.name);
  const bill = payment && (await prepareBill(user, { patientId: columns.patientId, consultation: due, payment }));

  const startsAt = new Date();
  const endsAt = new Date(startsAt.getTime() + doctor.slotMinutes * 60 * 1000);
  return prisma.$transaction(async (tx) => {
    if (bill) await startBill(tx, bill);
    const token = await nextToken(tx, doctor.id, localDay(startsAt));
    const data = { ...columns, ...arrival(user), ...token, startsAt, endsAt, isWalkIn: true };
    const { id } = await tx.appointment.create({ data, select: { id: true } });
    await settleBooking(tx, { id, ...columns });
    if (bill) await issueBill(tx, { ...bill, data: { ...bill.data, appointmentId: id } });
    return toAppointment(await tx.appointment.findUnique({ where: { id }, select: appointmentSelect }));
  });
}
