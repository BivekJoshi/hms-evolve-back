import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import { readChoice, readDay, readText } from '../../utils/readBody.js';

/**
 * What people say about their day's work, usually as they leave. Nothing in it has to
 * be filled in, and an empty one counts as none. Only they and the admins read it, so
 * the audit log leaves it out (config/audit.js).
 */

const RATINGS = ['SMOOTH', 'OK', 'DIFFICULT'];

const reportSelect = { userId: true, day: true, text: true, blocker: true, rating: true, createdAt: true, editedAt: true };
const toReport = ({ userId, day, ...report }) => report;

/** A report as the person typed it. It can be written on the day itself and the day after. */
export function readReport(body) {
  const day = readDay(body.day, 'The day');
  const today = localDay();
  if (day > today || day < moveDay(today, -1)) throw ApiError.badRequest('You can write about today and yesterday only');
  return {
    day,
    text: readText(body, 'text', 'What you worked on', { maxLength: 4000 }),
    blocker: readText(body, 'blocker', 'What holds you up', { maxLength: 500 }),
    rating: body.rating ? readChoice(body.rating, RATINGS, 'Choose how the day went') : null,
  };
}

/** Keeps what readReport() gave in place of what was there. */
export async function keepReport(db, user, { day, ...report }) {
  const where = { userId_day: { userId: user.id, day: toDateColumn(day) } };
  if (!Object.values(report).some(Boolean)) {
    await db.workReport.deleteMany({ where: where.userId_day });
    return;
  }
  const old = await db.workReport.findUnique({ where, select: reportSelect });
  if (old && Object.keys(report).every((field) => report[field] === old[field])) return; // saved again as it was
  await db.workReport.upsert({ where, create: { ...where.userId_day, ...report, hospitalId: user.hospitalId }, update: { ...report, editedAt: new Date() } });
}

/** Reports from one day to another: `Map(key → report)`, by whatever `keyOf({ userId, day })` makes of them. */
export async function reportsDuring(where, from, to, keyOf) {
  const rows = await prisma.workReport.findMany({ where: { ...where, day: { gte: toDateColumn(from), lte: toDateColumn(to) } }, select: reportSelect });
  return new Map(rows.map((row) => [keyOf({ userId: row.userId, day: fromDateColumn(row.day) }), toReport(row)]));
}
