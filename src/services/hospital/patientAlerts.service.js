import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';

/** What has to catch the eye before anything is done for a patient. */

const by = { select: { name: true } };

/** Warnings that count today. */
const warningsNow = (patientId, kinds) => ({
  patientId,
  endedAt: null,
  OR: [{ untilDay: null }, { untilDay: { gte: toDateColumn(localDay()) } }],
  ...(kinds ? { kind: { in: kinds } } : {}),
});

export const readWarnings = async (patientId, kinds) =>
  (
    await prisma.patientWarning.findMany({
      where: warningsNow(patientId, kinds),
      select: { id: true, kind: true, detail: true, untilDay: true, createdAt: true, addedBy: by },
      orderBy: { id: 'asc' },
    })
  ).map(({ addedBy, ...warning }) => ({ ...warning, untilDay: fromDateColumn(warning.untilDay), addedBy: addedBy.name }));

export const decisionSelect = { id: true, choice: true, discussedWith: true, reason: true, createdAt: true, decidedBy: by };
export const toDecision = ({ decidedBy, ...decision }) => ({ ...decision, decidedBy: decidedBy.name });

export const readProblems = async (patientId, { openOnly = false } = {}) =>
  (
    await prisma.problem.findMany({
      where: { patientId, ...(openOnly ? { closedAt: null } : { OR: [{ closedAs: null }, { closedAs: 'RESOLVED' }] }) },
      select: { id: true, name: true, code: true, since: true, note: true, createdAt: true, closedAt: true, closedNote: true, addedBy: by, closedBy: by },
      orderBy: [{ closedAt: { sort: 'desc', nulls: 'first' } }, { id: 'asc' }],
    })
  ).map(({ addedBy, closedBy, ...problem }) => ({ ...problem, since: fromDateColumn(problem.since), addedBy: addedBy.name, closedBy: closedBy?.name ?? null }));

/** What has to catch the eye on a visit or a stay: warnings, what to do if the heart stops, and for doctors the long-term problems. */
export async function readAlerts(user, patientId) {
  const [warnings, decision, problems] = await Promise.all([
    readWarnings(patientId),
    prisma.resuscitation.findFirst({ where: { patientId }, select: decisionSelect, orderBy: { id: 'desc' } }),
    permissionsOf(user.role).includes('consultation:write') ? readProblems(patientId, { openOnly: true }) : undefined,
  ]);
  return { warnings, resuscitation: decision && decision.choice !== 'EVERYTHING' ? toDecision(decision) : null, problems };
}
