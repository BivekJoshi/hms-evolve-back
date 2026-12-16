import prisma from '../../lib/prisma.js';
import { atMinute, toMinutes, weekdayOf } from '../../utils/localTime.js';

/** Appointment times, worked out from a doctor's weekly hours when asked for. They are not stored. */

const overlaps = (slot, busy) => slot.startsAt < busy.endsAt && slot.endsAt > busy.startsAt;

const isAway = (doctorId, startsAt, endsAt) => ({ doctorId, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } });

/** Whether the doctor has time off at this moment. */
export const isOffNow = async (doctorId, now = new Date()) =>
  (await prisma.doctorTimeOff.count({ where: isAway(doctorId, now, now) })) > 0;

/**
 * The doctor's times that day: working hours cut into appointments, without those
 * that have passed. `free` can be booked; `taken` are booked, or fall in time off
 * (`isAway`). With nothing free, `noneFree` says why, because each calls for
 * something else: NO_HOURS (not working that day), OVER (the day's hours have
 * passed), AWAY, or FULL. `exceptId` ignores one appointment, the one being moved.
 * `doctor` comes from findDoctor().
 */
export async function daySlots(doctor, day, { exceptId } = {}) {
  const now = new Date();
  const worked = doctor.hours
    .filter((hours) => hours.weekday === weekdayOf(day))
    .flatMap(({ start, end }) => {
      const times = [];
      for (let minute = toMinutes(start); minute + doctor.slotMinutes <= toMinutes(end); minute += doctor.slotMinutes) {
        times.push({ startsAt: atMinute(day, minute), endsAt: atMinute(day, minute + doctor.slotMinutes) });
      }
      return times;
    });
  const slots = worked.filter((slot) => slot.startsAt > now);
  if (!slots.length) return { free: [], taken: [], noneFree: worked.length ? 'OVER' : 'NO_HOURS' };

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

  const free = [];
  const taken = [];
  for (const slot of slots) {
    const fallsIn = (busy) => busy.some((item) => overlaps(slot, item));
    const away = fallsIn(timeOff);
    if (away || fallsIn(booked)) taken.push({ ...slot, isAway: away });
    else free.push(slot);
  }
  const whyNone = taken.every((slot) => slot.isAway) ? 'AWAY' : 'FULL';
  return { free, taken, noneFree: free.length ? null : whyNone };
}

/** Only the times that can be booked. */
export const freeSlots = async (...args) => (await daySlots(...args)).free;
