import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { atMinute, betweenDays, isDay, localDay, sayDay, toMinutes, weekdayOf } from '../../utils/localTime.js';
import { countDays, moveDay } from '../../utils/payMath.js';
import { readDay, readId, readText } from '../../utils/readBody.js';
import { approvedLeaveDuring } from './leave.service.js';

/** Who works when. A shift belongs to the day it starts on. */

const DAY_MINUTES = 24 * 60;
const WEEK = 7;
const MAX_AT_ONCE = 500;

const shiftSelect = { id: true, userId: true, startsAt: true, endsAt: true, note: true, ward: { select: { id: true, name: true } } };
export const peopleSelect = { id: true, name: true, role: true, employment: { select: { jobTitle: true } } };
export const toPerson = ({ employment, ...person }) => ({ ...person, jobTitle: employment?.jobTitle ?? null });

export const readShifts = (where) => prisma.shift.findMany({ where, select: shiftSelect, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }] });

/** Everyone whose account is in use, for the roster and the day's attendance. */
export async function rosterPeople(hospitalId) {
  const people = await prisma.user.findMany({ where: { hospitalId, isActive: true }, select: peopleSelect, orderBy: [{ role: 'asc' }, { name: 'asc' }] });
  return people.map(toPerson);
}

/** The Sunday that begins the week of a day. */
const weekOf = (day) => moveDay(day, -weekdayOf(day));

/** A week, from Sunday: everyone, their shifts, and who is away. */
export async function getRoster(hospitalId, query) {
  const from = weekOf(isDay(query.day) ? query.day : localDay());
  const to = moveDay(from, WEEK - 1);
  const [people, shifts, leave, wards] = await Promise.all([
    rosterPeople(hospitalId),
    readShifts({ hospitalId, startsAt: betweenDays(from, to) }),
    approvedLeaveDuring(hospitalId, from, to),
    prisma.ward.findMany({ where: { hospitalId, isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  return { from, to, people, shifts: shifts.map((shift) => ({ ...shift, day: localDay(shift.startsAt) })), leave, wards };
}

const overlapOf = (error, message) => (error.message?.includes('shifts_one_at_a_time') ? ApiError.conflict(message, { code: 'HAS_SHIFT' }) : error);

/** The same shift for several people on several days, all or none. One that ends before it starts ends the next day. */
export async function addShifts(user, body) {
  const { hospitalId } = user;
  if (!Array.isArray(body.staffIds) || !body.staffIds.length) throw ApiError.badRequest('Choose who works');
  if (!Array.isArray(body.days) || !body.days.length) throw ApiError.badRequest('Choose the days');
  const staffIds = [...new Set(body.staffIds)].map((id) => readId(id, 'Choose who works'));
  const days = [...new Set(body.days)].map((day) => readDay(day, 'Each day')).sort();
  if (staffIds.length * days.length > MAX_AT_ONCE) throw ApiError.badRequest('That is too many shifts at once');
  if (countDays(days[0], days.at(-1)) > 366) throw ApiError.badRequest('Plan a year at most');
  const [start, end] = [toMinutes(body.start), toMinutes(body.end)];
  if (start === null || end === null || start === DAY_MINUTES) throw ApiError.badRequest('Enter the times like 07:00 and 15:00');
  const note = readText(body, 'note', 'Note', { maxLength: 160 });
  const wardId = body.wardId ? readId(body.wardId, 'Choose a ward') : null;

  const [people, ward, leave] = await Promise.all([
    prisma.user.count({ where: { id: { in: staffIds }, hospitalId, isActive: true } }),
    wardId ? prisma.ward.count({ where: { id: wardId, hospitalId } }) : 1,
    approvedLeaveDuring(hospitalId, days[0], days.at(-1)),
  ]);
  if (people !== staffIds.length) throw ApiError.badRequest('Choose people whose accounts are in use');
  if (!ward) throw ApiError.badRequest('Choose a ward');
  for (const day of days) {
    const away = leave.find((item) => !item.isHalfDay && staffIds.includes(item.userId) && item.fromDay <= day && item.toDay >= day);
    if (away) throw ApiError.conflict(`${away.name} is on leave on ${sayDay(atMinute(day, 0))}.`, { code: 'ON_LEAVE' });
  }

  const data = staffIds.flatMap((userId) =>
    days.map((day) => ({ hospitalId, userId, startsAt: atMinute(day, start), endsAt: atMinute(day, end > start ? end : end + DAY_MINUTES), wardId, note, createdById: user.id })),
  );
  try {
    await prisma.shift.createMany({ data });
  } catch (error) {
    throw overlapOf(error, staffIds.length > 1 || days.length > 1 ? 'Someone already has a shift at one of these times. Nothing was added.' : 'This person already has a shift at that time.');
  }
  return data.length;
}

export async function removeShift(hospitalId, id) {
  const { count } = await prisma.shift.deleteMany({ where: { id, hospitalId } });
  if (!count) throw ApiError.notFound('This shift is no longer there');
}

/** Plan a week like an earlier one. Skips people who are away, gone, or already have a shift then. */
export async function copyWeek(user, body) {
  const { hospitalId } = user;
  const from = weekOf(readDay(body.from, 'The week to copy'));
  const to = weekOf(readDay(body.to, 'The week to plan'));
  if (from === to) throw ApiError.badRequest('Choose another week');
  const shift = (moment) => new Date(moment.getTime() + (Date.parse(to) - Date.parse(from)));

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`; // two people copying at once
    const [earlier, planned, leave] = await Promise.all([
      tx.shift.findMany({ where: { hospitalId, startsAt: betweenDays(from, moveDay(from, WEEK - 1)), user: { isActive: true } }, select: { userId: true, startsAt: true, endsAt: true, wardId: true, note: true } }),
      tx.shift.findMany({ where: { hospitalId, startsAt: { lt: atMinute(moveDay(to, WEEK + 1), 0) }, endsAt: { gt: atMinute(to, 0) } }, select: { userId: true, startsAt: true, endsAt: true } }),
      approvedLeaveDuring(hospitalId, to, moveDay(to, WEEK - 1)),
    ]);
    const data = earlier
      .map((row) => ({ ...row, hospitalId, createdById: user.id, startsAt: shift(row.startsAt), endsAt: shift(row.endsAt) }))
      .filter((row) => {
        const day = localDay(row.startsAt);
        const isBusy = planned.some((other) => other.userId === row.userId && other.startsAt < row.endsAt && other.endsAt > row.startsAt);
        return !isBusy && !leave.some((away) => !away.isHalfDay && away.userId === row.userId && away.fromDay <= day && away.toDay >= day);
      });
    await tx.shift.createMany({ data });
    return { copied: data.length, skipped: earlier.length - data.length };
  }).catch((error) => {
    throw overlapOf(error, 'Someone changed this week at the same time. Try again.');
  });
}
