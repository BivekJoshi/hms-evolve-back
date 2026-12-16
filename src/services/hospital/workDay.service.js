import prisma from '../../lib/prisma.js';
import { isDay, localDay } from '../../utils/localTime.js';
import { moveDay, moveMonths } from '../../utils/payMath.js';
import { entriesDuring, isOpen, openEntry, runningBreak, sumTimes } from './attendance.service.js';
import { peopleSelect, toPerson } from './roster.service.js';
import { keepReport, readReport, reportsDuring } from './workReport.service.js';

/** A day at work: how long someone worked and rested, and what they wrote about it. */

/**
 * Where someone stands now: since when they are here and on a break, or null. The times
 * and the report are those of `day`: the day they came, or today if they are not here.
 */
export async function getClock(user) {
  const open = await openEntry(user.id);
  const day = localDay(open?.cameAt);
  const [entries, reports] = await Promise.all([entriesDuring({ userId: user.id }, day, day), reportsDuring({ userId: user.id }, day, day, (row) => row.day)]);
  return { hereSince: open?.cameAt ?? null, breakSince: runningBreak(open)?.startedAt ?? null, day, ...sumTimes(entries), report: reports.get(day) ?? null };
}

export const saveReport = (user, body) => keepReport(prisma, user, readReport(body));

/** The days of a month ("2026-12") that someone worked or wrote about, the newest first. */
export async function getMonth(userId, query) {
  const month = isDay(`${query.month}-01`) ? query.month : localDay().slice(0, 7);
  const from = `${month}-01`;
  const to = moveDay(moveMonths(from, 1), -1);
  const [entries, reports] = await Promise.all([entriesDuring({ userId }, from, to), reportsDuring({ userId }, from, to, (row) => row.day)]);
  const days = [...new Set([...entries.map((entry) => localDay(entry.cameAt)), ...reports.keys()])].sort().reverse();
  return { month, days: days.map((day) => ({ day, ...sumTimes(entries.filter((entry) => localDay(entry.cameAt) === day)), report: reports.get(day) ?? null })) };
}

/** What an admin should read first: who is held up, then whose day was difficult, then the others who wrote. */
function rankOf({ report }) {
  if (!report) return 3;
  if (report.blocker) return 0;
  return report.rating === 'DIFFICULT' ? 1 : 2;
}

/** One day for the admin: everyone who was here or wrote. */
export async function getReports(hospitalId, query) {
  const day = isDay(query.day) ? query.day : localDay();
  const [entries, reports] = await Promise.all([entriesDuring({ hospitalId }, day, day), reportsDuring({ hospitalId }, day, day, (row) => row.userId)]);
  const people = await prisma.user.findMany({ where: { id: { in: [...entries.map((entry) => entry.userId), ...reports.keys()] } }, select: peopleSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  const rows = people.map((person) => {
    const own = entries.filter((entry) => entry.userId === person.id);
    return { ...toPerson(person), isHere: own.some((entry) => isOpen(entry)), ...sumTimes(own), report: reports.get(person.id) ?? null };
  });
  return { day, people: rows.sort((a, b) => rankOf(a) - rankOf(b)) };
}
