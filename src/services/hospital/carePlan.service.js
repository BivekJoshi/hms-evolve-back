import { CarePlanEntryKind, CarePlanProgress } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, toDateColumn } from '../../utils/localTime.js';
import { readChoice, readComingDay, readText } from '../../utils/readBody.js';
import { findRecord } from './patientAccess.service.js';
import { writeInPlace } from './patientPlace.service.js';

/**
 * Care plans: a problem, the goal, and what to do about it. They are looked at again
 * on a day that is agreed on, can be held for a while, and end with how it turned
 * out. One started during a hospital stay is on its ward chart as well, and goes on
 * after the patient has gone home until someone ends it.
 */

const name = { select: { name: true } };
export const planSelect = {
  id: true, admissionId: true, problem: true, goal: true, actions: true, reviewOn: true, outcome: true, createdAt: true, endedAt: true, startedBy: name, endedBy: name,
  entries: { select: { id: true, kind: true, progress: true, text: true, nextReviewOn: true, createdAt: true, writtenBy: name }, orderBy: { id: 'desc' } },
};

export function toPlan({ startedBy, endedBy, entries, reviewOn, ...plan }) {
  const held = entries.find((entry) => entry.kind !== 'REVIEW');
  const reviewed = entries.find((entry) => entry.kind === 'REVIEW');
  return {
    ...plan,
    startedBy: startedBy.name,
    endedBy: endedBy?.name ?? null,
    heldSince: held?.kind === 'HOLD' ? held.createdAt : null,
    // After a review only the day agreed on then counts.
    reviewOn: plan.endedAt ? null : fromDateColumn(reviewed ? reviewed.nextReviewOn : reviewOn),
    entries: entries.map(({ writtenBy, ...entry }) => ({ ...entry, nextReviewOn: fromDateColumn(entry.nextReviewOn), writtenBy: writtenBy.name })),
  };
}

/** Running ones first, then the latest. */
export async function listCarePlans(user, patientId) {
  await findRecord(user, patientId);
  const plans = await prisma.carePlan.findMany({
    where: { patientId, hospitalId: user.hospitalId },
    select: planSelect,
    orderBy: [{ endedAt: { sort: 'desc', nulls: 'first' } }, { id: 'desc' }],
  });
  return { rows: plans.map(toPlan) };
}

const asColumn = (day) => day && toDateColumn(day);

export const readPlan = (body) => ({
  problem: readText(body, 'problem', 'The problem', { maxLength: 255, required: true }),
  goal: readText(body, 'goal', 'The goal', { maxLength: 255 }),
  actions: readText(body, 'actions', 'What to do', { maxLength: 1000, required: true }),
  reviewOn: asColumn(readComingDay(body, 'reviewOn', 'The day to look again')),
});

export async function startPlan(user, patientId, body) {
  await findRecord(user, patientId);
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const plan = readPlan(body);
  await writeInPlace(user, patientId, async (tx, { admissionId }) => {
    if (await tx.carePlan.count({ where: { patientId, requestKey } })) return;
    await tx.carePlan.create({ data: { ...plan, requestKey, hospitalId: user.hospitalId, patientId, admissionId, startedById: user.id } });
  });
}

/** Run `change(tx, plan)` with a plan of this patient that is still running. */
async function withPlan(user, patientId, id, change) {
  await findRecord(user, patientId);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM care_plans WHERE id = ${id} FOR UPDATE`;
    const plan = await tx.carePlan.findFirst({ where: { id, patientId, hospitalId: user.hospitalId }, select: planSelect });
    if (!plan) throw ApiError.notFound('Care plan not found');
    if (plan.endedAt) throw ApiError.conflict('This care plan has already ended.', { code: 'PLAN_ENDED' });
    await change(tx, toPlan(plan));
  });
}

/** Looked at again (REVIEW), not followed for now (HOLD), or followed again (RESUME). */
export async function writePlanEntry(user, patientId, id, body) {
  const kind = readChoice(body.kind, Object.values(CarePlanEntryKind), 'Say whether it is a review, a hold, or going on');
  const isReview = kind === 'REVIEW';
  const entry = {
    kind,
    progress: isReview && body.progress ? readChoice(body.progress, Object.values(CarePlanProgress), 'Choose how it goes') : null,
    text: readText(body, 'text', { REVIEW: 'What you found', HOLD: 'The reason', RESUME: 'The note' }[kind], { maxLength: 1000, required: kind !== 'RESUME' }),
    nextReviewOn: isReview ? asColumn(readComingDay(body, 'nextReviewOn', 'The next day to look')) : null,
  };
  await withPlan(user, patientId, id, async (tx, plan) => {
    if (kind === 'HOLD' && plan.heldSince) throw ApiError.conflict('This care plan is already on hold.', { code: 'ON_HOLD' });
    if (kind === 'RESUME' && !plan.heldSince) throw ApiError.conflict('This care plan is not on hold.', { code: 'NOT_ON_HOLD' });
    await tx.carePlanEntry.create({ data: { ...entry, hospitalId: user.hospitalId, carePlanId: id, writtenById: user.id } });
  });
}

export async function endPlan(user, patientId, id, body) {
  const outcome = readText(body, 'outcome', 'How it turned out', { maxLength: 255, required: true });
  await withPlan(user, patientId, id, (tx) => tx.carePlan.update({ where: { id }, data: { outcome, endedAt: new Date(), endedById: user.id } }));
}
