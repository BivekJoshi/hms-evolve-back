import prisma from '../../lib/prisma.js';
import { appointmentSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { cleanBookingCode } from '../../utils/bookingCode.js';
import { localDay, sayDay, toDateColumn } from '../../utils/localTime.js';
import { readId, saidAnyway } from '../../utils/readBody.js';
import { assertNotStarted, assertSameFee, canStillCome, findAppointment, justChanged, readBooking, toAppointment, wrongStatus } from './appointment.service.js';
import { consultationDue, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { findDoctor } from './doctor.service.js';
import { priceVisit } from './followUp.service.js';
import { assertAlive, assertNotBooked, settleBooking, settleMove } from './patientBooking.service.js';
import { isOffNow, sayAway, whyNotIn } from './slot.service.js';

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
 * already have, and charges nothing. One marked as not having come may still come
 * that day: their time may be somebody else's by then, so they wait like a walk-in.
 */
export async function checkIn(user, id, { payment, ...body } = {}) {
  const booking = await findAppointment(user, { id });
  if (booking.status === 'CHECKED_IN') return { appointment: booking, alreadyCheckedIn: true };
  if (booking.status !== 'BOOKED' && !canStillCome(booking)) throw wrongStatus(booking);

  const today = localDay();
  if (localDay(booking.startsAt) !== today) {
    throw ApiError.conflict(`This appointment is for ${sayDay(booking.startsAt)}. Reschedule it to check in today.`, {
      code: 'WRONG_DAY',
    });
  }
  if (!saidAnyway(body, 'DOCTOR_AWAY') && (await isOffNow(booking.doctor.id))) {
    throw ApiError.conflict(`${booking.doctor.name} is away right now. The appointment can be moved to another time or doctor.`, { code: 'DOCTOR_AWAY' });
  }

  const due = consultationDue(booking, payment);
  if (due && !payment) throw paymentRequired(booking.doctor.name);
  const bill = payment && (await prepareBill(user, { patientId: booking.patient.id, appointmentId: id, consultation: due, payment }));

  const checkedIn = await prisma.$transaction(async (tx) => {
    if (bill) await startBill(tx, bill);
    // Claim it first: of two desks at once, only one gets past this line. Nor does
    // anyone if it was paid, refunded or moved since we looked.
    const { count } = await tx.appointment.updateMany({
      where: { id, status: booking.status, paidBillId: booking.paidBill?.id ?? null, doctorId: booking.doctor.id, startsAt: booking.startsAt },
      data: { ...arrival(user), ...(booking.status === 'NO_SHOW' && { isWalkIn: true }), ...(!booking.paidBill && { followsId: due ? due.followsId : (booking.followUp?.id ?? null) }) },
    });
    if (!count) return null;
    await assertAlive(tx, booking.patient.id);
    const token = await nextToken(tx, booking.doctor.id, today);
    await tx.appointment.update({ where: { id }, data: token });
    if (bill) await issueBill(tx, bill);
    return tx.appointment.findUnique({ where: { id }, select: appointmentSelect });
  });
  if (checkedIn) return { appointment: toAppointment(checkedIn), alreadyCheckedIn: false };

  const now = await findAppointment(user, { id });
  if (now.status === booking.status) throw justChanged();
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

/** Somebody who comes without a time needs a doctor who is here. Outside the weekly hours the desk may know better. */
async function assertIn(doctor, body) {
  if (await isOffNow(doctor.id)) throw ApiError.conflict(sayAway(doctor), { code: 'DOCTOR_AWAY' });
  const notIn = whyNotIn(doctor);
  if (notIn && !saidAnyway(body, 'DOCTOR_NOT_IN')) throw ApiError.conflict(notIn, { code: 'DOCTOR_NOT_IN' });
}

async function createWalkIn(user, { payment, ...body }) {
  const { doctor, columns } = await readBooking(user, body);
  await assertIn(doctor, body);

  const startsAt = new Date();
  const visit = await priceVisit(user.hospitalId, { patientId: columns.patientId, doctor, startsAt });
  const due = consultationDue({ doctor, ...visit, paymentDue: visit.consultationFee > 0 }, payment);
  if (due && !payment) throw paymentRequired(doctor.name);
  const bill = payment && (await prepareBill(user, { patientId: columns.patientId, consultation: due, payment }));

  const endsAt = new Date(startsAt.getTime() + doctor.slotMinutes * 60 * 1000);
  return prisma.$transaction(async (tx) => {
    if (bill) await startBill(tx, bill);
    await assertNotBooked(tx, { ...columns, startsAt, endsAt, isWalkIn: true }, saidAnyway(body, 'ALREADY_BOOKED'));
    const token = await nextToken(tx, doctor.id, localDay(startsAt));
    const data = { ...columns, ...arrival(user), ...token, startsAt, endsAt, isWalkIn: true, followsId: due ? due.followsId : (visit.followUp?.id ?? null) };
    const { id } = await tx.appointment.create({ data, select: { id: true } });
    await settleBooking(tx, { id, ...columns });
    if (bill) await issueBill(tx, { ...bill, data: { ...bill.data, appointmentId: id } });
    return toAppointment(await tx.appointment.findUnique({ where: { id }, select: appointmentSelect }));
  });
}

/**
 * Somebody who is waiting goes to another doctor, such as when theirs has to leave. They
 * get a new number at the end of that doctor's queue, and the fee they paid goes with them.
 */
export async function changeDoctor(user, id, body) {
  const current = await findAppointment(user, { id });
  if (current.status !== 'CHECKED_IN') throw wrongStatus(current);
  if (current.emergencyId) throw ApiError.conflict('This is an emergency visit. Another doctor can take the patient over there.', { code: 'EMERGENCY_VISIT', emergencyId: current.emergencyId });
  const doctor = await findDoctor(user.hospitalId, readId(body.doctorId, 'Choose a doctor'));
  if (doctor.id === current.doctor.id) throw ApiError.badRequest(`${current.patient.name} is already waiting for ${doctor.name}. Choose another doctor.`);
  await assertIn(doctor, body);
  const followsId = await assertSameFee(user, current, doctor, { startsAt: current.startsAt, body });

  const today = localDay();
  return prisma.$transaction(async (tx) => {
    await assertNotStarted(tx, id);
    const { count } = await tx.appointment.updateMany({
      where: { id, status: 'CHECKED_IN', doctorId: current.doctor.id, tokenDay: toDateColumn(today) },
      data: { doctorId: doctor.id, departmentId: doctor.department?.id ?? null, followsId, isWalkIn: true, calledAt: null, ...(await nextToken(tx, doctor.id, today)) },
    });
    if (!count) throw ApiError.conflict(`${current.patient.name} isn't waiting for ${current.doctor.name} today any more.`, { code: 'CHANGED' });
    await settleMove(tx, { id, patientId: current.patient.id, doctorId: doctor.id });
    return toAppointment(await tx.appointment.findUnique({ where: { id }, select: appointmentSelect }));
  });
}
