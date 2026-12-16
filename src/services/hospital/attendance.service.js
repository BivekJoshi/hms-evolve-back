import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { betweenDays, isDay, localDay } from '../../utils/localTime.js';
import { readId, readMoment, readText } from '../../utils/readBody.js';
import { approvedLeaveDuring } from './leave.service.js';
import { readShifts, rosterPeople } from './roster.service.js';

/** When people came and went. An entry belongs to the day they came. */

const HOUR = 60 * 60 * 1000;
/** Someone who came longer ago than this forgot to press the button when they left. */
const FORGOTTEN_AFTER = 18 * HOUR;
const LONGEST = 24 * HOUR;

const entrySelect = { id: true, userId: true, cameAt: true, leftAt: true, note: true, enteredById: true };
const inUse = { cancelledAt: null };

/** Locks the person, so that two presses, or a press and a correction, take turns. */
const lockPerson = (tx, userId) => tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;

const findOpen = (db, userId) =>
  db.attendance.findFirst({ where: { userId, ...inUse, leftAt: null, cameAt: { gt: new Date(Date.now() - FORGOTTEN_AFTER) } }, select: entrySelect, orderBy: { cameAt: 'desc' } });

/** The entry of someone who is here now, or null. */
export const openEntry = (userId) => findOpen(prisma, userId);

/** "I'm here" or "I'm leaving". `isHere` says what the person saw, so a second press changes nothing. */
export async function pressClock(user, body) {
  if (typeof body.isHere !== 'boolean') throw ApiError.badRequest('Say whether you are coming or leaving');
  await prisma.$transaction(async (tx) => {
    await lockPerson(tx, user.id);
    const open = await findOpen(tx, user.id);
    if (body.isHere === Boolean(open)) return;
    if (open) await tx.attendance.update({ where: { id: open.id }, data: { leftAt: new Date() } });
    else await tx.attendance.create({ data: { hospitalId: user.hospitalId, userId: user.id, cameAt: new Date(), enteredById: user.id } });
  });
  return openEntry(user.id);
}

/** One day: everyone with a shift, an entry or leave, and everyone else. */
export async function getDay(hospitalId, query) {
  const day = isDay(query.day) ? query.day : localDay();
  const [people, shifts, entries, leave] = await Promise.all([
    rosterPeople(hospitalId),
    readShifts({ hospitalId, startsAt: betweenDays(day, day) }),
    prisma.attendance.findMany({ where: { hospitalId, ...inUse, cameAt: betweenDays(day, day) }, select: { ...entrySelect, user: { select: { name: true } } }, orderBy: { cameAt: 'asc' } }),
    approvedLeaveDuring(hospitalId, day, day),
  ]);
  const forgotten = new Date(Date.now() - FORGOTTEN_AFTER);
  const of = (rows, id) => rows.filter((row) => row.userId === id);
  return {
    day,
    people: people.map((person) => ({
      ...person,
      shifts: of(shifts, person.id),
      entries: of(entries, person.id).map(({ user, enteredById, ...entry }) => ({ ...entry, isCorrected: enteredById !== person.id, isOpen: !entry.leftAt && entry.cameAt > forgotten })),
      leave: of(leave, person.id)[0] ?? null,
    })),
  };
}

function readTimes(body) {
  const cameAt = readMoment(body.cameAt, 'When they came');
  const leftAt = body.leftAt ? readMoment(body.leftAt, 'When they left') : null;
  if (leftAt && leftAt <= cameAt) throw ApiError.badRequest('They must leave after they came');
  if ((leftAt ?? cameAt) > new Date()) throw ApiError.badRequest("The time can't be in the future");
  if (leftAt && leftAt - cameAt > LONGEST) throw ApiError.badRequest('One entry can be 24 hours at most');
  return { cameAt, leftAt };
}

async function addEntry(tx, user, userId, { cameAt, leftAt }, note) {
  const clash = await tx.attendance.count({
    where: { userId, ...inUse, cameAt: { lt: leftAt ?? new Date(cameAt.getTime() + 1) }, OR: [{ leftAt: { gt: cameAt } }, { leftAt: null, cameAt: { gte: cameAt } }] },
  });
  if (clash) throw ApiError.conflict('There is already an entry at that time. Correct that one.', { code: 'HAS_ENTRY' });
  await tx.attendance.create({ data: { hospitalId: user.hospitalId, userId, cameAt, leftAt, note, enteredById: user.id } });
}

/** Someone came and nobody pressed the button. */
export async function addAttendance(user, body) {
  const userId = readId(body.staffId, 'Choose who it was');
  const times = readTimes(body);
  const note = readText(body, 'note', 'Note', { maxLength: 255, required: true });
  if (!(await prisma.user.count({ where: { id: userId, hospitalId: user.hospitalId } }))) throw ApiError.notFound('Staff account not found');
  await prisma.$transaction(async (tx) => {
    await lockPerson(tx, userId);
    await addEntry(tx, user, userId, times, note);
  });
  return localDay(times.cameAt);
}

/** Put an entry right: it is cancelled, and another takes its place, or none if it was wrong altogether. */
export async function correctAttendance(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const times = body.cameAt ? readTimes(body) : null;
  const entry = await prisma.attendance.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { userId: true, cameAt: true } });
  if (!entry) throw ApiError.notFound('This entry was not found');
  await prisma.$transaction(async (tx) => {
    await lockPerson(tx, entry.userId);
    const { count } = await tx.attendance.updateMany({ where: { id, ...inUse }, data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason } });
    if (!count) throw ApiError.conflict('This entry has already been corrected.', { code: 'CHANGED_ELSEWHERE' });
    if (times) await addEntry(tx, user, entry.userId, times, cancelReason);
  });
  return localDay(times?.cameAt ?? entry.cameAt);
}

/** Days and hours at work in a period, by person: `Map(userId → { daysWorked, hoursWorked, openEntries })`. */
export async function workedDuring(db, userIds, from, to) {
  const entries = await db.attendance.findMany({ where: { userId: { in: userIds }, ...inUse, cameAt: betweenDays(from, to) }, select: entrySelect });
  return new Map(
    userIds.map((id) => {
      const own = entries.filter((entry) => entry.userId === id);
      const hours = own.reduce((sum, entry) => sum + (entry.leftAt ? entry.leftAt - entry.cameAt : 0), 0) / HOUR;
      return [id, { daysWorked: new Set(own.map((entry) => localDay(entry.cameAt))).size, hoursWorked: Math.round(hours * 100) / 100, openEntries: own.filter((entry) => !entry.leftAt).length }];
    }),
  );
}
