import { BillLineKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { bedDays } from '../../utils/bedDays.js';
import { betweenDays, daysBetween, localDay, OFFSET_MINUTES } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { periodBefore } from '../../utils/period.js';
import { readDay } from '../../utils/readBody.js';
import { readTakings } from './bill.service.js';
import { fullName } from './medicine.service.js';

/**
 * Reports for the admin and the accountant, over a period of whole days. They are
 * worked out from the records each time, never stored, so they can't drift apart
 * from the bills. They name medicines and wards, and no patients.
 */

const MAX_DAYS = 366;

/** `{ from, to }` from a query; this month so far when nothing is asked for. */
export function readPeriod(query) {
  const today = localDay();
  const to = query.to ? readDay(query.to, 'The last day') : today;
  const from = query.from ? readDay(query.from, 'The first day') : `${to.slice(0, 8)}01`;
  if (from > to) throw ApiError.badRequest('The first day is after the last day');
  if (daysBetween(from, to) >= MAX_DAYS) throw ApiError.badRequest('Choose a year at most');
  return { from, to };
}

/**
 * A report with `before`: the same figures for the days it is compared with
 * (utils/period.js), as far as `pick` takes them. Null when there is nothing to compare.
 */
export const compared = (report, pick) => async (hospitalId, query) => {
  const now = await report(hospitalId, query);
  const days = periodBefore(now);
  return { ...now, before: days && { ...days, ...pick(await report(hospitalId, days)) } };
};

const addUp = (rows, field) => toRupees(rows.reduce((sum, row) => sum + toPaisa(row[field]), 0));

// -----------------------------------------------------------------------------
// Income
// -----------------------------------------------------------------------------

/**
 * What was earned. A bill counts on the day it was made and a refund, with a
 * minus, on the day it was given, so every part of the report adds up to the
 * same total and a past month doesn't change afterwards. A deposit is not income
 * until it pays a bill; the till, beside it, counts money as it changes hands.
 */
export async function incomeReport(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const { gte, lt } = betweenDays(from, to);
  const [days, kinds, insurers, takings] = await Promise.all([
    prisma.$queryRaw`
      WITH moved AS (
        SELECT created_at, 1 AS bill, 0 AS refunded, discount, tax_total, total
        FROM bills WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt}
        UNION ALL
        SELECT r.created_at, 0, b.total, -b.discount, -b.tax_total, -b.total
        FROM refunds r JOIN bills b ON b.id = r.bill_id
        WHERE r.hospital_id = ${hospitalId} AND r.created_at >= ${gte} AND r.created_at < ${lt}
      )
      SELECT to_char(created_at + make_interval(mins => ${OFFSET_MINUTES}::int), 'YYYY-MM-DD') AS day,
             SUM(bill)::int AS bills, SUM(refunded)::float AS refunded, SUM(discount)::float AS discount,
             SUM(tax_total)::float AS tax, SUM(total)::float AS earned
      FROM moved GROUP BY 1 ORDER BY 1`,
    prisma.$queryRaw`
      SELECT l.kind::text AS kind, SUM(l.amount * moved.sign)::float AS amount
      FROM (
        SELECT id, 1 AS sign FROM bills WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt}
        UNION ALL
        SELECT bill_id, -1 FROM refunds WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt}
      ) moved JOIN bill_lines l ON l.bill_id = moved.id
      GROUP BY l.kind`,
    prisma.$queryRaw`
      SELECT i.name AS insurer, COUNT(*)::int AS bills, SUM(b.discount)::float AS discount
      FROM bills b JOIN patient_insurances p ON p.id = b.insurance_id JOIN insurers i ON i.id = p.insurer_id
      WHERE b.hospital_id = ${hospitalId} AND b.created_at >= ${gte} AND b.created_at < ${lt}
        AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.bill_id = b.id)
      GROUP BY i.id ORDER BY 3 DESC, i.name`,
    readTakings(hospitalId, { gte, lt }),
  ]);
  const amounts = new Map(kinds.map((row) => [row.kind, row.amount]));
  return {
    from,
    to,
    days,
    totals: {
      bills: days.reduce((sum, row) => sum + row.bills, 0),
      ...Object.fromEntries(['refunded', 'discount', 'tax', 'earned'].map((field) => [field, addUp(days, field)])),
    },
    /** Before discount and tax. */
    kinds: Object.keys(BillLineKind).map((kind) => ({ kind, amount: amounts.get(kind) ?? 0 })),
    insurers,
    takings,
  };
}

// -----------------------------------------------------------------------------
// Deposits
// -----------------------------------------------------------------------------

/** What the hospital held for its patients when the period began, what changed, and what it holds at the end. */
export async function depositReport(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const { gte, lt } = betweenDays(from, to);
  const [opening, changes, patients] = await Promise.all([
    prisma.depositEntry.groupBy({ by: ['pot'], where: { hospitalId, createdAt: { lt: gte } }, _sum: { amount: true } }),
    prisma.depositEntry.groupBy({ by: ['pot', 'change'], where: { hospitalId, createdAt: { gte, lt } }, _sum: { amount: true } }),
    prisma.patient.count({ where: { hospitalId, OR: [{ depositTreatment: { gt: 0 } }, { depositMedicine: { gt: 0 } }] } }),
  ]);
  const pots = ['TREATMENT', 'MEDICINE'].map((pot) => {
    const changed = (change) => Number(changes.find((row) => row.pot === pot && row.change === change)?._sum.amount ?? 0);
    const row = {
      pot,
      opening: Number(opening.find((item) => item.pot === pot)?._sum.amount ?? 0),
      paidIn: changed('PAID_IN'),
      used: changed('USED'),
      refunded: changed('REFUNDED'),
      paidOut: changed('PAID_OUT'),
    };
    const { pot: name, ...amounts } = row;
    return { ...row, closing: toRupees(Object.values(amounts).reduce((sum, amount) => sum + toPaisa(amount), 0)) };
  });
  return { from, to, pots, /** Today, whatever the period. */ patientsNow: patients };
}

// -----------------------------------------------------------------------------
// Beds
// -----------------------------------------------------------------------------

/** How many days two stretches share, both ends included. */
const overlap = (firstA, lastA, firstB, lastB) => Math.max(0, daysBetween(firstA > firstB ? firstA : firstB, lastA < lastB ? lastA : lastB) + 1);

const dayAfter = (day, count) => new Date(Date.parse(day) + count * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** How the stays ended: `{ HOME: 12, REFERRED: 1 }`. Stays from before this was written down are UNKNOWN. */
function countOutcomes(stays) {
  const counts = {};
  for (const { outcome } of stays) counts[outcome ?? 'UNKNOWN'] = (counts[outcome ?? 'UNKNOWN'] ?? 0) + 1;
  return counts;
}

/**
 * How the beds were used, ward by ward. `chargedDays` are the days patients pay
 * for, which count the first and the last (utils/bedDays.js). `fullPercent` is the
 * average share of beds with someone in them at the end of each day, so one bed
 * used by two patients on one day is not more than full.
 */
export async function bedReport(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const { gte, lt } = betweenDays(from, to);
  const now = new Date();
  const today = localDay(now);
  const last = to < today ? to : today; // days still to come say nothing

  const [wards, admissions] = await Promise.all([
    prisma.ward.findMany({
      where: { hospitalId },
      select: { id: true, name: true, isActive: true, beds: { select: { id: true, isActive: true, createdAt: true, stays: { where: { endedAt: null }, select: { id: true } } } } },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    }),
    prisma.admission.findMany({
      where: { hospitalId, status: { in: ['ADMITTED', 'DISCHARGED'] }, admittedAt: { lt }, OR: [{ dischargedAt: null }, { dischargedAt: { gte } }] },
      select: { admittedAt: true, dischargedAt: true, outcome: true, stays: { select: { bedId: true, startedAt: true, endedAt: true }, orderBy: { id: 'asc' } } },
    }),
  ]);

  const beds = new Map(); // bed → its ward's figures, and whether it is in use
  const rows = wards.map((ward) => {
    const open = ward.beds.filter((bed) => ward.isActive && bed.isActive);
    const row = {
      id: ward.id,
      name: ward.name,
      beds: open.length,
      takenNow: open.filter((bed) => bed.stays.length).length,
      chargedDays: 0,
      nights: 0,
      possible: open.reduce((sum, bed) => sum + (from <= last ? overlap(from, last, localDay(bed.createdAt), last) : 0), 0),
    };
    for (const bed of ward.beds) beds.set(bed.id, { row, isOpen: open.includes(bed) });
    return row;
  });

  for (const { stays } of admissions) {
    for (const { bedId, startedAt, endedAt, days } of bedDays(stays, now)) {
      const { row, isOpen } = beds.get(bedId);
      const first = localDay(startedAt);
      if (days > 0) row.chargedDays += overlap(first, dayAfter(first, days - 1), from, last);
      const lastNight = endedAt ? dayAfter(localDay(endedAt), -1) : today;
      if (isOpen) row.nights += overlap(first, lastNight, from, last);
    }
  }

  const left = admissions.filter(({ dischargedAt }) => dischargedAt && dischargedAt < lt);
  const lengths = left.map(({ admittedAt, dischargedAt }) => daysBetween(localDay(admittedAt), localDay(dischargedAt)) + 1);
  const percent = (nights, possible) => (possible ? Math.round((nights / possible) * 1000) / 10 : null);
  const total = (field) => rows.reduce((sum, row) => sum + row[field], 0);
  return {
    from,
    to,
    wards: rows.map(({ nights, possible, ...row }) => ({ ...row, fullPercent: percent(nights, possible) })),
    totals: { beds: total('beds'), takenNow: total('takenNow'), chargedDays: total('chargedDays'), fullPercent: percent(total('nights'), total('possible')) },
    admitted: admissions.filter(({ admittedAt }) => admittedAt >= gte).length,
    discharged: left.length,
    outcomes: countOutcomes(left),
    averageDays: lengths.length ? Math.round((lengths.reduce((sum, days) => sum + days, 0) / lengths.length) * 10) / 10 : null,
  };
}

// -----------------------------------------------------------------------------
// Operating rooms
// -----------------------------------------------------------------------------

/** Minutes after the plan from which an operation counts as late. */
const LATE_MINUTES = 15;

/**
 * How each operating room was used. An operation counts on the day it was planned
 * for. `usedMinutes` run from sign in to sign out; how late operations began is
 * worked out without emergencies, whose plan is written as they come in.
 */
export async function theatreReport(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const { gte, lt } = betweenDays(from, to);
  const rooms = await prisma.$queryRaw`
    SELECT r.id, r.name, r.is_active AS "isActive",
           COUNT(s.id) FILTER (WHERE s.status IN ('RECOVERY', 'DONE'))::int AS done,
           COUNT(s.id) FILTER (WHERE s.status IN ('PLANNED', 'IN_THEATRE'))::int AS open,
           COUNT(s.id) FILTER (WHERE s.status = 'CANCELLED')::int AS cancelled,
           COUNT(s.id) FILTER (WHERE s.is_emergency AND s.status IN ('RECOVERY', 'DONE'))::int AS emergencies,
           COALESCE(SUM(EXTRACT(EPOCH FROM s.ends_at - s.starts_at) / 60) FILTER (WHERE s.out_of_room_at IS NOT NULL), 0)::int AS "plannedMinutes",
           COALESCE(SUM(EXTRACT(EPOCH FROM s.out_of_room_at - s.in_room_at) / 60), 0)::int AS "usedMinutes",
           COUNT(s.id) FILTER (WHERE s.in_room_at IS NOT NULL AND NOT s.is_emergency AND s.status <> 'CANCELLED')::int AS timed,
           COUNT(s.id) FILTER (WHERE s.in_room_at > s.starts_at + make_interval(mins => ${LATE_MINUTES}::int) AND NOT s.is_emergency AND s.status <> 'CANCELLED')::int AS late,
           ROUND(AVG(EXTRACT(EPOCH FROM s.in_room_at - s.starts_at) / 60) FILTER (WHERE NOT s.is_emergency AND s.status <> 'CANCELLED'))::int AS "averageDelay"
    FROM operating_rooms r
    LEFT JOIN surgeries s ON s.room_id = r.id AND s.starts_at >= ${gte} AND s.starts_at < ${lt}
    WHERE r.hospital_id = ${hospitalId}
    GROUP BY r.id HAVING r.is_active OR COUNT(s.id) > 0 ORDER BY r.name, r.id`;
  const sum = (field) => rooms.reduce((total, room) => total + room[field], 0);
  return { from, to, lateMinutes: LATE_MINUTES, rooms, totals: Object.fromEntries(['done', 'open', 'cancelled', 'emergencies', 'plannedMinutes', 'usedMinutes', 'timed', 'late'].map((field) => [field, sum(field)])) };
}

// -----------------------------------------------------------------------------
// Medicines
// -----------------------------------------------------------------------------

/**
 * What left the shelf in the period, most first, and what is on it now. Stock is
 * worth what it sells for; what it cost is only known for deliveries where
 * someone entered it, and `withoutCost` says how much was left out.
 */
export async function medicineReport(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const { gte, lt } = betweenDays(from, to);
  const today = localDay();

  const [page, [totals]] = await Promise.all([
    paginate(query, {
      count: () => prisma.medicine.count({ where: { hospitalId } }),
      find: ({ skip, take }) => prisma.$queryRaw`
        SELECT m.id, m.name, m.strength, m.price::float AS price,
               COALESCE(shelf.good, 0)::int AS "onShelf", COALESCE(shelf.expired, 0)::int AS expired,
               COALESCE(moved.received, 0)::int AS received, COALESCE(moved.given, 0)::int AS given, COALESCE(moved.lost, 0)::int AS "writtenOff"
        FROM medicines m
        LEFT JOIN (
          SELECT medicine_id, SUM(quantity) FILTER (WHERE expires_on >= ${today}::date) AS good, SUM(quantity) FILTER (WHERE expires_on < ${today}::date) AS expired
          FROM stock_batches WHERE hospital_id = ${hospitalId} GROUP BY medicine_id
        ) shelf ON shelf.medicine_id = m.id
        LEFT JOIN (
          SELECT b.medicine_id,
                 SUM(s.quantity) FILTER (WHERE s.change = 'RECEIVED') AS received,
                 -SUM(s.quantity) FILTER (WHERE s.change IN ('GIVEN_OUT', 'RETURNED')) AS given,
                 -SUM(s.quantity) FILTER (WHERE s.change = 'WRITTEN_OFF') AS lost
          FROM stock_movements s JOIN stock_batches b ON b.id = s.batch_id
          WHERE s.hospital_id = ${hospitalId} AND s.created_at >= ${gte} AND s.created_at < ${lt} GROUP BY b.medicine_id
        ) moved ON moved.medicine_id = m.id
        WHERE m.hospital_id = ${hospitalId}
        ORDER BY given DESC, m.name, m.id OFFSET ${skip} LIMIT ${take}`,
    }),
    prisma.$queryRaw`
      SELECT COALESCE(SUM(b.quantity * m.price) FILTER (WHERE b.expires_on >= ${today}::date), 0)::float AS "saleValue",
             COALESCE(SUM(b.value) FILTER (WHERE b.expires_on >= ${today}::date), 0)::float AS cost,
             COALESCE(SUM(b.quantity) FILTER (WHERE b.expires_on >= ${today}::date AND b.unit_cost IS NULL), 0)::int AS "withoutCost",
             COALESCE(SUM(b.quantity * m.price) FILTER (WHERE b.expires_on < ${today}::date), 0)::float AS "expiredValue"
      FROM stock_batches b JOIN medicines m ON m.id = b.medicine_id WHERE b.hospital_id = ${hospitalId} AND b.quantity > 0`,
  ]);
  return { from, to, totals, ...page, rows: page.rows.map(({ strength, ...row }) => ({ ...row, name: fullName({ name: row.name, strength }) })) };
}
