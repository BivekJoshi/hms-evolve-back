import prisma from '../../lib/prisma.js';
import { atMinute, toMinutes, weekdayOf } from '../../utils/localTime.js';

/** Appointment times, worked out from a doctor's weekly hours when asked for. They are not stored. */

const overlaps = (slot, busy) => slot.startsAt < busy.endsAt && slot.endsAt > busy.startsAt;

const isAway = (doctorId, startsAt, endsAt) => ({ doctorId, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } });

/** Whether the doctor has time off at this moment. */
export const isOffNow = async (doctorId, now = new Date()) =>
  (await prisma.doctorTimeOff.count({ where: isAway(doctorId, now, now) })) > 0;

/**
 * The doctor's free times that day: working hours cut into appointments, without
 * those that have passed, fall in time off, or are booked. `exceptId` ignores one
 * appointment, the one being moved. `doctor` comes from findDoctor().
 */
export async function freeSlots(doctor, day, { exceptId } = {}) {
  const now = new Date();
  const slots = doctor.hours
    .filter((hours) => hours.weekday === weekdayOf(day))
    .flatMap(({ start, end }) => {
      const times = [];
      for (let minute = toMinutes(start); minute + doctor.slotMinutes <= toMinutes(end); minute += doctor.slotMinutes) {
        times.push({ startsAt: atMinute(day, minute), endsAt: atMinute(day, minute + doctor.slotMinutes) });
      }
      return times;
    })
    .filter((slot) => slot.startsAt > now);
  if (!slots.length) return [];

  const window = [slots[0].startsAt, slots.at(-1).endsAt];
  const [timeOff, booked] = await Promise.all([
    prisma.doctorTimeOff.findMany({ where: isAway(doctor.id, ...window), select: { startsAt: true, endsAt: true } }),
    prisma.appointment.findMany({
      where: {
        ...isAway(doctor.id, ...window),
        isWalkIn: false,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { startsAt: true, endsAt: true },
    }),
  ]);
  const busy = [...timeOff, ...booked];
  return slots.filter((slot) => !busy.some((taken) => overlaps(slot, taken)));
}
