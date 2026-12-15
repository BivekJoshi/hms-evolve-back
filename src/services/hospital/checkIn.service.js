import prisma from '../../lib/prisma.js';
import { appointmentSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { cleanBookingCode } from '../../utils/bookingCode.js';
import { localDay, sayDay, toDateColumn } from '../../utils/localTime.js';
import { findAppointment, readBooking, toAppointment, wrongStatus } from './appointment.service.js';
import { isOffNow } from './slot.service.js';

/**
 * Arriving at the hospital: find the booking by the code on its ticket, check the
 * patient in, and give them their number in the doctor's queue for the day.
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

/** Check a booked patient in. Doing it twice returns the number they already have. */
export async function checkIn(user, id) {
  const booking = await findAppointment(user, { id });
  if (booking.status === 'CHECKED_IN') return { appointment: booking, alreadyCheckedIn: true };
  if (booking.status !== 'BOOKED') throw wrongStatus(booking);

  const today = localDay();
  if (localDay(booking.startsAt) !== today) {
    throw ApiError.conflict(`This appointment is for ${sayDay(booking.startsAt)}. Reschedule it to check in today.`, {
      code: 'WRONG_DAY',
    });
  }

  const checkedIn = await prisma.$transaction(async (tx) => {
    // Claim it first: of two desks at once, only one gets past this line.
    const { count } = await tx.appointment.updateMany({ where: { id, status: 'BOOKED' }, data: arrival(user) });
    if (!count) return null;
    const token = await nextToken(tx, booking.doctor.id, today);
    return tx.appointment.update({ where: { id }, data: token, select: appointmentSelect });
  });
  if (checkedIn) return { appointment: toAppointment(checkedIn), alreadyCheckedIn: false };

  const now = await findAppointment(user, { id });
  if (now.status !== 'CHECKED_IN') throw wrongStatus(now);
  return { appointment: now, alreadyCheckedIn: true };
}

/** A patient who came without a booking: booked and checked in at once. They queue by number and take nobody's time. */
export async function addWalkIn(user, body) {
  const { doctor, columns } = await readBooking(user, body);
  if (await isOffNow(doctor.id)) throw ApiError.conflict(`${doctor.name} is away right now.`, { code: 'DOCTOR_AWAY' });

  const startsAt = new Date();
  const endsAt = new Date(startsAt.getTime() + doctor.slotMinutes * 60 * 1000);
  return prisma.$transaction(async (tx) => {
    const token = await nextToken(tx, doctor.id, localDay(startsAt));
    const data = { ...columns, ...arrival(user), ...token, startsAt, endsAt, isWalkIn: true };
    return toAppointment(await tx.appointment.create({ data, select: appointmentSelect }));
  });
}
