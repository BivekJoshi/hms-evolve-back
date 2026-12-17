import prisma from '../../lib/prisma.js';
import { atMinute, localDay, sayTime, toMinutes, weekdayOf } from '../../utils/localTime.js';

/** Appointment times, worked out from a doctor's weekly hours when asked for. They are not stored. */

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const overlaps = (slot, busy) => slot.startsAt < busy.endsAt && slot.endsAt > busy.startsAt;

const isAway = (doctorId, startsAt, endsAt) => ({ doctorId, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } });

export const sayAway = ({ name }) => `${name} is away right now.`;

/** Whether the doctor has time off at this moment. */
export const isOffNow = async (doctorId, now = new Date()) =>
  (await prisma.doctorTimeOff.count({ where: isAway(doctorId, now, now) })) > 0;

/** Appointments (or anything with a `doctor` and `startsAt`), each with `doctorAway`: whether it falls in the doctor's time off. */
export async function markAway(rows) {
  const coming = rows.filter(({ status, startsAt }) => status === 'BOOKED' && startsAt > new Date(Date.now() - 24 * 60 * 60 * 1000));
  if (!coming.length) return rows.map((row) => ({ ...row, doctorAway: false }));
  const times = coming.map(({ startsAt }) => startsAt.getTime());
  const timeOff = await prisma.doctorTimeOff.findMany({
    where: { doctorId: { in: coming.map(({ doctor }) => doctor.id) }, startsAt: { lte: new Date(Math.max(...times)) }, endsAt: { gt: new Date(Math.min(...times)) } },
    select: { doctorId: true, startsAt: true, endsAt: true },
  });
  return rows.map((row) => ({ ...row, doctorAway: coming.includes(row) && timeOff.some((off) => off.doctorId === row.doctor.id && off.startsAt <= row.startsAt && off.endsAt > row.startsAt) }));
}

/** Why a doctor doesn't see anybody any more today, by the weekly hours, or null. One without hours works by token numbers only. */
export function whyNotIn({ name, hours }, now = new Date()) {
  if (!hours.length) return null;
  const day = localDay(now);
  const today = hours.filter(({ weekday }) => weekday === weekdayOf(day));
  if (!today.length) return `${name} doesn't see patients on ${DAY_NAMES[weekdayOf(day)]}s.`;
  const ends = atMinute(day, Math.max(...today.map(({ end }) => toMinutes(end))));
  return ends <= now ? `${name}'s hours for today ended at ${sayTime(ends)}.` : null;
}

/** Doctors, each with `isAway` for time off now, and `notIn`: why somebody who comes without a booking won't be seen today, or null. */
export async function markNotIn(doctors, now = new Date()) {
  const off = await prisma.doctorTimeOff.findMany({ where: isAway({ in: doctors.map(({ id }) => id) }, now, now), select: { doctorId: true } });
  return doctors.map((doctor) => {
    const isOff = off.some(({ doctorId }) => doctorId === doctor.id);
    return { ...doctor, isAway: isOff, notIn: isOff ? sayAway(doctor) : whyNotIn(doctor, now) };
  });
}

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
