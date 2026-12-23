import { EmergencyArrival, EmergencyOutcome, Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { betweenDays } from '../../utils/localTime.js';
import { PRIORITIES, readSetup } from './emergencySetup.service.js';
import { readPeriod } from './report.service.js';

/**
 * The emergency department over a period: who came, how urgent, how long until a doctor,
 * and how it ended. A visit counts on the day of the arrival, by its first triage: that is
 * what the doctor was called with. Half waited less than `half`, nine in ten less than `most`.
 */

const quantile = (share) => Prisma.raw(`ROUND(percentile_cont(${share}) WITHIN GROUP (ORDER BY wait))::int`);

const count = (rows, field, keys) => Object.fromEntries(keys.map((key) => [key, rows.find((row) => row[field] === key)?._count._all ?? 0]));

export async function emergencyReport(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const { gte, lt } = betweenDays(from, to);
  const where = { hospitalId, arrivedAt: { gte, lt } };
  const { minutes } = await readSetup(hospitalId);
  // A target that isn't set can't be kept or missed.
  const targets = Prisma.join(PRIORITIES.map((priority) => Prisma.sql`(${priority}::int, ${minutes[priority]}::int)`));
  const [rows, cameBy, outcomes, policeCases] = await Promise.all([
    prisma.$queryRaw`
      WITH targets (priority, minutes) AS (VALUES ${targets}),
      visits AS (
        SELECT t.priority, EXTRACT(EPOCH FROM v.seen_at - v.arrived_at) / 60 AS wait, EXTRACT(EPOCH FROM t.created_at - v.arrived_at) / 60 AS triaged_after
        FROM emergency_visits v
        LEFT JOIN LATERAL (SELECT priority, created_at FROM emergency_triages WHERE visit_id = v.id ORDER BY id LIMIT 1) t ON TRUE
        WHERE v.hospital_id = ${hospitalId} AND v.arrived_at >= ${gte} AND v.arrived_at < ${lt}
      )
      SELECT v.priority, GROUPING(v.priority) = 1 AS "isTotal", COUNT(*)::int AS came, COUNT(wait)::int AS seen,
             ${quantile(0.5)} AS half, ${quantile(0.9)} AS most, ROUND(MAX(wait))::int AS longest,
             COUNT(*) FILTER (WHERE wait <= g.minutes)::int AS "inTime", COUNT(*) FILTER (WHERE wait IS NOT NULL AND g.minutes IS NOT NULL)::int AS "withTarget",
             ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY triaged_after))::int AS "triageHalf"
      FROM visits v LEFT JOIN targets g ON g.priority = v.priority
      GROUP BY GROUPING SETS ((v.priority), ())`,
    prisma.emergencyVisit.groupBy({ by: ['cameBy'], where, _count: { _all: true } }),
    prisma.emergencyVisit.groupBy({ by: ['outcome'], where, _count: { _all: true } }),
    prisma.emergencyVisit.count({ where: { ...where, isPoliceCase: true } }),
  ]);
  const figures = ({ came, seen, half, most, longest, inTime, withTarget }) => ({ came, seen, half, most, longest, inTime, withTarget });
  const nobody = { came: 0, seen: 0, half: null, most: null, longest: null, inTime: 0, withTarget: 0 };
  const total = rows.find((row) => row.isTotal);
  const ofPriority = (priority) => rows.find((row) => !row.isTotal && row.priority === priority) ?? nobody;
  return {
    from,
    to,
    totals: { ...figures(total ?? nobody), triageHalf: total?.triageHalf ?? null, policeCases, stillHere: outcomes.find((row) => row.outcome === null)?._count._all ?? 0 },
    /** `priority` null: never triaged. */
    priorities: [...PRIORITIES, null].map((priority) => ({ priority, minutes: minutes[priority] ?? null, ...figures(ofPriority(priority)) })),
    cameBy: count(cameBy, 'cameBy', Object.values(EmergencyArrival)),
    outcomes: count(outcomes, 'outcome', Object.values(EmergencyOutcome)),
  };
}
