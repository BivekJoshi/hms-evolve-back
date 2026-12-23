import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { betweenDays, OFFSET_MINUTES } from '../../utils/localTime.js';
import { readPeriod } from './report.service.js';

/**
 * How long patients wait, worked out from the moments the app notes anyway. Half of
 * them waited less than `half` minutes and nine in ten less than `most`: an average
 * would let one forgotten patient spoil a whole month.
 */

// Pieces of a query. What goes in here is written in this file, never typed by anyone.
const local = (column) => Prisma.raw(`(${column} + interval '${OFFSET_MINUTES} minutes')`);
const minutes = (from, to) => Prisma.raw(`EXTRACT(EPOCH FROM ${to} - ${from}) / 60`);
const half = (value) => Prisma.raw(`ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${value}))::int`);
const most = (value) => Prisma.raw(`ROUND(percentile_cont(0.9) WITHIN GROUP (ORDER BY ${value}))::int`);

/** No visit takes longer: past this the doctor finished the notes later on. */
const LONGEST_VISIT = Prisma.raw("interval '4 hours'");

/**
 * The waits, by doctor, by hour of coming in, and all together. Who comes before their
 * appointment waits from its time, not from the door. Seen is when they were called, or
 * when the doctor began to write if nobody pressed the button; notes written on another
 * day say nothing about the wait.
 */
const readWaits = (hospitalId, { gte, lt }) => prisma.$queryRaw`
  WITH visits AS (
    SELECT a.doctor_id, a.checked_in_at, c.finished_at, LEAST(a.called_at, c.created_at) AS seen_at,
           CASE WHEN a.is_walk_in THEN a.checked_in_at ELSE GREATEST(a.checked_in_at, a.starts_at) END AS waits_from
    FROM appointments a LEFT JOIN consultations c ON c.appointment_id = a.id
    WHERE a.hospital_id = ${hospitalId} AND a.checked_in_at >= ${gte} AND a.checked_in_at < ${lt} AND a.status IN ('CHECKED_IN', 'COMPLETED')
      AND NOT EXISTS (SELECT 1 FROM emergency_visits e WHERE e.appointment_id = a.id) -- emergencyReport.service.js
  ),
  timed AS (
    SELECT doctor_id, EXTRACT(HOUR FROM ${local('checked_in_at')})::int AS hour,
           CASE WHEN ${local('seen_at')}::date = ${local('checked_in_at')}::date THEN GREATEST(0, ${minutes('waits_from', 'seen_at')}) END AS wait,
           CASE WHEN finished_at > seen_at AND finished_at < seen_at + ${LONGEST_VISIT} THEN ${minutes('seen_at', 'finished_at')} END AS visit
    FROM visits
  )
  SELECT doctor_id AS "doctorId", hour, COUNT(*)::int AS came, COUNT(wait)::int AS timed,
         ${half('wait')} AS half, ${most('wait')} AS most, ROUND(MAX(wait))::int AS longest, ${half('visit')} AS visit
  FROM timed GROUP BY GROUPING SETS ((doctor_id), (hour), ())`;

/**
 * Results and medicines, on the day they were ready. `half` and `most` run from the
 * order, `own` from the sample or the last picture: the part the lab or radiology can
 * help. Tests sent to another lab are left out.
 */
const readReady = (hospitalId, { gte, lt }) => prisma.$queryRaw`
  WITH ready AS (
    SELECT CASE WHEN o.is_urgent THEN 'LAB_URGENT' ELSE 'LAB' END AS what, ${minutes('o.created_at', 'o.done_at')} AS total,
           ${minutes('(SELECT MIN(s.taken_at) FROM lab_samples s WHERE s.order_id = o.id AND s.rejected_at IS NULL)', 'o.done_at')} AS own
    FROM lab_orders o
    WHERE o.hospital_id = ${hospitalId} AND o.status = 'DONE' AND o.done_at >= ${gte} AND o.done_at < ${lt}
      AND NOT EXISTS (SELECT 1 FROM send_outs t WHERE t.order_id = o.id AND t.status <> 'CANCELLED')
    UNION ALL
    SELECT CASE WHEN o.is_urgent THEN 'IMAGING_URGENT' ELSE 'IMAGING' END, ${minutes('o.created_at', 'o.done_at')},
           ${minutes('(SELECT MAX(s.taken_at) FROM imaging_order_studies s WHERE s.order_id = o.id)', 'o.done_at')}
    FROM imaging_orders o
    WHERE o.hospital_id = ${hospitalId} AND o.status = 'DONE' AND o.done_at >= ${gte} AND o.done_at < ${lt}
    UNION ALL
    SELECT 'MEDICINES', ${minutes('c.finished_at', 'd.given_at')}, NULL
    FROM consultations c JOIN LATERAL (SELECT MIN(created_at) AS given_at FROM dispenses WHERE consultation_id = c.id) d ON TRUE
    WHERE c.hospital_id = ${hospitalId} AND c.kind = 'VISIT' AND d.given_at >= ${gte} AND d.given_at < ${lt} AND d.given_at > c.finished_at
      AND ${local('d.given_at')}::date = ${local('c.finished_at')}::date
  )
  SELECT what, COUNT(*)::int AS done, ${half('total')} AS half, ${most('total')} AS most, ${half('own')} AS own FROM ready GROUP BY what`;

const WHAT = ['LAB_URGENT', 'LAB', 'IMAGING_URGENT', 'IMAGING', 'MEDICINES'];
const NOBODY = { came: 0, timed: 0, half: null, most: null, longest: null, visit: null };

export async function waitingReport(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const days = betweenDays(from, to);
  const [waits, ready, missed] = await Promise.all([
    readWaits(hospitalId, days),
    readReady(hospitalId, days),
    prisma.appointment.groupBy({ by: ['doctorId'], where: { hospitalId, status: 'NO_SHOW', startsAt: days }, _count: { _all: true } }),
  ]);
  const figuresOf = ({ came, timed, half, most, longest, visit }) => ({ came, timed, half, most, longest, visit });
  const byDoctor = new Map(waits.filter((row) => row.doctorId !== null).map((row) => [row.doctorId, figuresOf(row)]));
  const missedBy = new Map(missed.map((row) => [row.doctorId, row._count._all]));
  const doctors = await prisma.user.findMany({
    where: { hospitalId, id: { in: [...new Set([...byDoctor.keys(), ...missedBy.keys()])] } },
    select: { id: true, name: true },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return {
    from,
    to,
    totals: { ...figuresOf(waits.find((row) => row.doctorId === null && row.hour === null)), missed: [...missedBy.values()].reduce((sum, count) => sum + count, 0) },
    doctors: doctors.map((doctor) => ({ ...doctor, ...(byDoctor.get(doctor.id) ?? NOBODY), missed: missedBy.get(doctor.id) ?? 0 })),
    /** By the hour people came in. Only hours in which someone did. */
    hours: waits.filter((row) => row.hour !== null).map(({ hour, came, half: wait }) => ({ hour, came, half: wait })).sort((a, b) => a.hour - b.hour),
    ready: WHAT.flatMap((what) => ready.filter((row) => row.what === what)),
  };
}
