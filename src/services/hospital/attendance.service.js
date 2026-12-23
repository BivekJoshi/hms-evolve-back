import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { betweenDays, isDay, localDay } from '../../utils/localTime.js';
import { countDays, leaveDaysWithin, moveDay } from '../../utils/payMath.js';
import { readId, readMoment, readText, readWholeNumber } from '../../utils/readBody.js';
import { approvedLeaveDuring } from './leave.service.js';
import { readPeriod } from './report.service.js';
import { peopleSelect, readShifts, rosterPeople, toPerson } from './roster.service.js';
import { keepReport, readReport } from './workReport.service.js';

/** When people came and went, and their breaks. An entry belongs to the day they came. */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Someone who came longer ago than this forgot to press the button when they left. */
const FORGOTTEN_AFTER = 18 * HOUR;
const LONGEST = 24 * HOUR;
/** Coming this long after the shift began is late. */
const LATE_AFTER = 15 * MINUTE;

const entrySelect = {
  id: true, userId: true, cameAt: true, leftAt: true, note: true, enteredById: true, breakMinutes: true,
  breaks: { select: { id: true, startedAt: true, endedAt: true }, orderBy: { startedAt: 'asc' } },
};
const inUse = { cancelledAt: null };

/** Locks the person, so that two presses, or a press and a correction, take turns. */
const lockPerson = (tx, userId) => tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;

const findOpen = (db, userId) =>
  db.attendance.findFirst({ where: { userId, ...inUse, leftAt: null, cameAt: { gt: new Date(Date.now() - FORGOTTEN_AFTER) } }, select: entrySelect, orderBy: { cameAt: 'desc' } });

/** The entry of someone who is here now, or null. */
export const openEntry = (userId) => findOpen(prisma, userId);

/** Whether this is the entry of someone who is here at `now`. */
export const isOpen = (entry, now = new Date()) => !entry.leftAt && entry.cameAt.getTime() > now.getTime() - FORGOTTEN_AFTER;

/** The break someone is on, if any. */
export const runningBreak = (entry) => entry?.breaks.find((item) => !item.endedAt);

/** Entries in use of the people `where` picks, by the day they came. */
export const entriesDuring = (where, from, to, db = prisma) =>
  db.attendance.findMany({ where: { ...where, ...inUse, cameAt: betweenDays(from, to) }, select: entrySelect, orderBy: { cameAt: 'asc' } });

/**
 * The time worked and the time on breaks, in milliseconds. Someone who is here counts up
 * to `now`; an entry nobody closed counts nothing, as when they left is not known.
 */
function timesOf(entry, now = new Date()) {
  const until = entry.leftAt ?? (isOpen(entry, now) ? now : null);
  if (!until) return { worked: 0, rested: 0 };
  const rested = entry.breaks.reduce((sum, { startedAt, endedAt }) => sum + ((endedAt ?? until) - startedAt), entry.breakMinutes * MINUTE);
  return { worked: Math.max(0, until - entry.cameAt - rested), rested };
}

/** Several entries together, in whole minutes. */
export function sumTimes(entries) {
  const times = entries.map((entry) => timesOf(entry));
  const minutes = (field) => Math.floor(times.reduce((sum, time) => sum + time[field], 0) / MINUTE);
  return { workedMinutes: minutes('worked'), breakMinutes: minutes('rested') };
}

/** The finished breaks of an entry in whole minutes, as an admin corrects them. */
const finishedBreaks = ({ breaks, breakMinutes }) =>
  breakMinutes + Math.floor(breaks.reduce((sum, { startedAt, endedAt }) => sum + (endedAt ? endedAt - startedAt : 0), 0) / MINUTE);

/**
 * "I'm here" or "I'm leaving". `isHere` says what the person saw, so a second press changes
 * nothing. Leaving ends a break too, and may bring the `report` on the day.
 */
export async function pressClock(user, body) {
  if (typeof body.isHere !== 'boolean') throw ApiError.badRequest('Say whether you are coming or leaving');
  const report = !body.isHere && body.report ? readReport(body.report) : null;
  await prisma.$transaction(async (tx) => {
    await lockPerson(tx, user.id);
    if (report) await keepReport(tx, user, report);
    const open = await findOpen(tx, user.id);
    if (body.isHere === Boolean(open)) return;
    const now = new Date();
    if (!open) {
      await tx.attendance.create({ data: { hospitalId: user.hospitalId, userId: user.id, cameAt: now, enteredById: user.id } });
      return;
    }
    await tx.attendanceBreak.updateMany({ where: { attendanceId: open.id, endedAt: null }, data: { endedAt: now } });
    await tx.attendance.update({ where: { id: open.id }, data: { leftAt: now } });
  });
}

/** "Take a break" or "End break". `onBreak` says which, so a second press changes nothing. */
export async function pressBreak(user, body) {
  if (typeof body.onBreak !== 'boolean') throw ApiError.badRequest('Say whether your break starts or ends');
  await prisma.$transaction(async (tx) => {
    await lockPerson(tx, user.id);
    const open = await findOpen(tx, user.id);
    const running = runningBreak(open);
    if (body.onBreak === Boolean(running)) return;
    if (!open) throw ApiError.conflict('You are not at work. Press “I’m here” first.', { code: 'NOT_HERE' });
    if (running) await tx.attendanceBreak.update({ where: { id: running.id }, data: { endedAt: new Date() } });
    else await tx.attendanceBreak.create({ data: { attendanceId: open.id, startedAt: new Date() } });
  });
}

/** One day: everyone with a shift, an entry or leave, and everyone else. */
export async function getDay(hospitalId, query) {
  const day = isDay(query.day) ? query.day : localDay();
  const [people, shifts, entries, leave] = await Promise.all([
    rosterPeople(hospitalId),
    readShifts({ hospitalId, startsAt: betweenDays(day, day) }),
    entriesDuring({ hospitalId }, day, day),
    approvedLeaveDuring(hospitalId, day, day),
  ]);
  const of = (rows, id) => rows.filter((row) => row.userId === id);
  return {
    day,
    people: people.map((person) => ({
      ...person,
      shifts: of(shifts, person.id),
      ...sumTimes(of(entries, person.id)),
      entries: of(entries, person.id).map(({ enteredById, breaks, ...entry }) => ({
        ...entry,
        breakMinutes: finishedBreaks({ ...entry, breaks }),
        breakSince: runningBreak({ breaks })?.startedAt ?? null,
        isCorrected: enteredById !== person.id,
        isOpen: isOpen(entry),
      })),
      leave: of(leave, person.id)[0] ?? null,
    })),
  };
}

/** What someone's entries come to. One nobody closed is a day, but no hours: when they left is not known. */
function countUp(entries) {
  const hours = entries.reduce((sum, entry) => sum + (entry.leftAt ? timesOf(entry).worked : 0), 0) / HOUR;
  return { daysWorked: new Set(entries.map((entry) => localDay(entry.cameAt))).size, hoursWorked: Math.round(hours * 100) / 100, openEntries: entries.filter((entry) => !entry.leftAt).length };
}

/** Rows of several people over several days, found again by person and day. */
function byDay(rows, startsAt) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.userId} ${localDay(row[startsAt])}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return (person, day) => groups.get(`${person.id} ${day}`) ?? [];
}

/**
 * The sheet of a period: for each person how often they came, came late, stayed away from a
 * planned shift and were on leave. `marks` says the same day by day, null where nothing is
 * known. Days and hours are counted as the payroll counts them.
 */
export async function getSheet(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const now = new Date();
  const [shifts, entries, leaves] = await Promise.all([
    readShifts({ hospitalId, startsAt: betweenDays(from, to) }),
    entriesDuring({ hospitalId }, from, to),
    approvedLeaveDuring(hospitalId, from, to),
  ]);
  const people = await prisma.user.findMany({
    where: { hospitalId, OR: [{ isActive: true }, { id: { in: [...new Set(entries.map((entry) => entry.userId))] } }] },
    select: peopleSelect,
    orderBy: [{ role: 'asc' }, { name: 'asc' }, { id: 'asc' }],
  });
  const days = Array.from({ length: countDays(from, to) }, (_, index) => moveDay(from, index));
  const [shiftsOn, entriesOn] = [byDay(shifts, 'startsAt'), byDay(entries, 'cameAt')];

  const sheetOf = (person) => {
    const away = leaves.filter((leave) => leave.userId === person.id);
    const marks = days.map((day) => {
      const [shift] = shiftsOn(person, day);
      const came = entriesOn(person, day);
      const leave = away.find((item) => item.fromDay <= day && item.toDay >= day);
      if (came.length) {
        return {
          hours: came.every((entry) => entry.leftAt) ? countUp(came).hoursWorked : null,
          isLate: Boolean(shift) && came[0].cameAt - shift.startsAt > LATE_AFTER,
          isHere: came.some((entry) => isOpen(entry, now)),
        };
      }
      if (leave) return { leave: leave.type };
      return shift && shift.startsAt <= now ? { isMissed: true } : null;
    });
    const { daysWorked, hoursWorked } = countUp(days.flatMap((day) => entriesOn(person, day)));
    const count = (test) => marks.filter((mark) => mark && test(mark)).length;
    return {
      ...toPerson(person),
      daysPlanned: days.filter((day) => shiftsOn(person, day).length).length,
      daysWorked,
      hoursWorked,
      daysLate: count((mark) => mark.isLate),
      daysMissed: count((mark) => mark.isMissed),
      daysOnLeave: away.reduce((sum, leave) => sum + leaveDaysWithin(leave, from, to), 0),
      daysNotClosed: count((mark) => mark.hours === null && !mark.isHere),
      marks,
    };
  };
  return { from, to, days, people: people.map(sheetOf) };
}

function readTimes(body) {
  const cameAt = readMoment(body.cameAt, 'When they came');
  const leftAt = body.leftAt ? readMoment(body.leftAt, 'When they left') : null;
  if (leftAt && leftAt <= cameAt) throw ApiError.badRequest('They must leave after they came');
  if ((leftAt ?? cameAt) > new Date()) throw ApiError.badRequest("The time can't be in the future");
  if (leftAt && leftAt - cameAt > LONGEST) throw ApiError.badRequest('One entry can be 24 hours at most');
  const isSaid = ![undefined, null, ''].includes(body.breakMinutes);
  return { cameAt, leftAt, breakMinutes: isSaid ? readWholeNumber(body.breakMinutes, 'The break in minutes', { min: 0, max: LONGEST / MINUTE }) : undefined };
}

/** `breakSince` is when a break they are still on began. */
async function addEntry(tx, user, userId, { cameAt, leftAt, breakMinutes = 0, breakSince }, note) {
  if (breakMinutes * MINUTE > (leftAt ?? new Date()) - cameAt) throw ApiError.badRequest('The break is longer than the time they were here. Change the break too.');
  // Someone who hasn't left is here until now, unless they forgot to say so.
  const stillHere = new Date(Date.now() - FORGOTTEN_AFTER);
  const until = leftAt ?? (cameAt > stillHere ? new Date() : new Date(cameAt.getTime() + 1));
  const clash = await tx.attendance.count({
    where: { userId, ...inUse, cameAt: { lt: until }, OR: [{ leftAt: { gt: cameAt } }, { leftAt: null, cameAt: { gte: cameAt } }, { leftAt: null, cameAt: { gt: stillHere } }] },
  });
  if (clash) throw ApiError.conflict('There is already an entry at that time. Correct that one.', { code: 'HAS_ENTRY' });
  await tx.attendance.create({
    data: { hospitalId: user.hospitalId, userId, cameAt, leftAt, breakMinutes, note, enteredById: user.id, ...(breakSince && { breaks: { create: { startedAt: breakSince } } }) },
  });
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

/**
 * Put an entry right: it is cancelled, and another takes its place, or none if it was
 * wrong altogether. Breaks stay as they were unless `breakMinutes` says otherwise, and
 * someone who is on a break now stays on it.
 */
export async function correctAttendance(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const times = body.cameAt ? readTimes(body) : null;
  const found = await prisma.attendance.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { userId: true, cameAt: true } });
  if (!found) throw ApiError.notFound('This entry was not found');
  await prisma.$transaction(async (tx) => {
    await lockPerson(tx, found.userId);
    const { count } = await tx.attendance.updateMany({ where: { id, ...inUse }, data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason } });
    if (!count) throw ApiError.conflict('This entry has already been corrected.', { code: 'CHANGED_ELSEWHERE' });
    if (!times) return;
    const old = await tx.attendance.findUniqueOrThrow({ where: { id }, select: entrySelect });
    const running = times.leftAt ? null : runningBreak(old);
    const breakSince = running && new Date(Math.max(running.startedAt, times.cameAt));
    await addEntry(tx, user, found.userId, { ...times, breakMinutes: times.breakMinutes ?? finishedBreaks(old), breakSince }, cancelReason);
  });
  return localDay(times?.cameAt ?? found.cameAt);
}

/** Days and hours at work in a period without the breaks, by person: `Map(userId → { daysWorked, hoursWorked, openEntries })`. */
export async function workedDuring(db, userIds, from, to) {
  const entries = await entriesDuring({ userId: { in: userIds } }, from, to, db);
  return new Map(userIds.map((id) => [id, countUp(entries.filter((entry) => entry.userId === id))]));
}
