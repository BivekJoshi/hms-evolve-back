import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { judgeControl } from '../../utils/controlRules.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { isId, readDay, readFlag, readText } from '../../utils/readBody.js';

/**
 * Whether the lab measures right. A control is a sample whose content is known; it
 * is measured like a patient's, at least once a day, and judged by what it should
 * have been. While a test's control is off, or hasn't been run, entering patients'
 * results of that test needs a reason (assertControlled, used by labWork.service.js).
 */

const RUN_WITHIN_HOURS = 24;
const CHART_RUNS = 30;
const MAX_TARGETS = 40;

const runSelect = { id: true, value: true, verdict: true, rule: true, note: true, createdAt: true, runBy: { select: { name: true } } };
const toRun = ({ runBy, value, ...run }) => ({ ...run, value: Number(value), runBy: runBy.name });

const controlSelect = (runs) => ({
  id: true, name: true, lotNo: true, expiresOn: true, isActive: true,
  targets: {
    select: { id: true, partName: true, unit: true, mean: true, sd: true, test: { select: { id: true, name: true } }, runs: { select: runSelect, orderBy: { id: 'desc' }, take: runs } },
    orderBy: { id: 'asc' },
  },
});

const isRecent = (run) => Boolean(run) && Date.now() - run.createdAt.getTime() < RUN_WITHIN_HOURS * 60 * 60 * 1000;

function toControl({ targets, expiresOn, ...control }) {
  const day = fromDateColumn(expiresOn);
  return {
    ...control,
    expiresOn: day,
    isExpired: day < localDay(),
    isDue: control.isActive && day >= localDay() && targets.some((target) => !isRecent(target.runs[0])),
    targets: targets.map(({ mean, sd, runs, ...target }) => ({ ...target, mean: Number(mean), sd: Number(sd), runs: runs.map(toRun) })),
  };
}

/** Every control with the last measurement of each part; those in use first. */
export async function listControls(hospitalId) {
  const controls = await prisma.labControl.findMany({ where: { hospitalId }, select: controlSelect(1), orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'desc' }], take: 200 });
  return controls.map(toControl);
}

export async function getControl(hospitalId, id) {
  const control = await prisma.labControl.findFirst({ where: { id, hospitalId }, select: controlSelect(CHART_RUNS) });
  if (!control) throw ApiError.notFound('Control not found');
  return toControl(control);
}

function readAmount(raw, label) {
  const value = Number(raw);
  if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean' || !Number.isFinite(value) || Math.abs(value) > 999_999_999) throw ApiError.badRequest(`${label} must be a number`);
  return Math.round(value * 10_000) / 10_000;
}

/** `{ name, lotNo, expiresOn, targets: [{ testId, partName, mean, sd }] }`, from the leaflet that came with it. A new lot is a new control. */
export async function createControl(hospitalId, body) {
  const name = readText(body, 'name', 'The name', { maxLength: 160, required: true });
  const lotNo = readText(body, 'lotNo', 'The lot number', { maxLength: 60, required: true });
  const expiresOn = readDay(body.expiresOn, 'The expiry date');
  if (expiresOn < localDay()) throw ApiError.badRequest('This lot has already expired');
  const raw = Array.isArray(body.targets) ? body.targets : [];
  if (!raw.length || !raw.every((item) => isId(item?.testId))) throw ApiError.badRequest('Say what it should measure: at least one part of a test');
  if (raw.length > MAX_TARGETS) throw ApiError.badRequest(`A control can have at most ${MAX_TARGETS} parts`);

  const tests = await prisma.labTest.findMany({
    where: { hospitalId, id: { in: raw.map((item) => item.testId) } },
    select: { id: true, parts: { where: { isText: false }, select: { name: true, unit: true } } },
  });
  const targets = raw.map((item) => {
    const part = tests.find((test) => test.id === item.testId)?.parts.find((row) => row.name === item.partName);
    if (!part) throw ApiError.badRequest('Choose a part that is measured as a number');
    const mean = readAmount(item.mean, `What ${part.name} should be`);
    const sd = readAmount(item.sd, `The SD of ${part.name}`);
    if (sd <= 0) throw ApiError.badRequest(`The SD of ${part.name} must be more than 0`);
    return { testId: item.testId, partName: part.name, unit: part.unit, mean, sd };
  });
  if (new Set(targets.map((target) => `${target.testId} ${target.partName}`)).size !== targets.length) throw ApiError.badRequest('A part is on the list twice');

  try {
    const { id } = await prisma.labControl.create({ data: { hospitalId, name, lotNo, expiresOn: toDateColumn(expiresOn), targets: { create: targets } }, select: { id: true } });
    return await getControl(hospitalId, id);
  } catch (error) {
    if (error.code === 'P2002') throw ApiError.conflict('This control and lot are already on the list');
    throw error;
  }
}

/** A lot that is used up is switched off; its tests then wait for the next one. */
export async function switchControl(hospitalId, id, body) {
  const isActive = readFlag(body.isActive, 'isActive');
  const { count } = await prisma.labControl.updateMany({ where: { id, hospitalId }, data: { isActive } });
  if (!count) throw ApiError.notFound('Control not found');
  return getControl(hospitalId, id);
}

/** Write down one run: `{ values: { [targetId]: "5.1" }, note }`. Parts left blank were not measured. */
export async function runControl(user, id, body) {
  const { hospitalId } = user;
  const note = readText(body, 'note', 'The note', { maxLength: 255 });
  const values = body.values && typeof body.values === 'object' ? body.values : {};
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM lab_controls WHERE id = ${id} AND hospital_id = ${hospitalId} FOR UPDATE`;
    const control = await tx.labControl.findFirst({ where: { id, hospitalId }, select: { isActive: true, expiresOn: true, targets: { select: { id: true, partName: true, mean: true, sd: true } } } });
    if (!control) throw ApiError.notFound('Control not found');
    if (!control.isActive) throw ApiError.conflict('This control is switched off.', { code: 'CONTROL_OFF' });
    if (fromDateColumn(control.expiresOn) < localDay()) throw ApiError.conflict('This lot has expired. Use a new one.', { code: 'EXPIRED' });
    const measured = control.targets.filter((target) => String(values[target.id] ?? '').trim() !== '');
    if (!measured.length) throw ApiError.badRequest('Enter at least one result');

    for (const target of measured) {
      const value = readAmount(values[target.id], target.partName);
      const distance = (number) => (Number(number) - Number(target.mean)) / Number(target.sd);
      const earlier = await tx.controlRun.findMany({ where: { targetId: target.id }, select: { value: true, verdict: true }, orderBy: { id: 'desc' }, take: 9 });
      // Once it was off and put right, what came before doesn't count any more.
      const lastOut = earlier.findIndex((run) => run.verdict === 'OUT');
      const before = (lastOut < 0 ? earlier : earlier.slice(0, lastOut)).map((run) => distance(run.value));
      await tx.controlRun.create({ data: { hospitalId, targetId: target.id, value, ...judgeControl(distance(value), before), note, runById: user.id } });
    }
  });
  return getControl(hospitalId, id);
}

/**
 * What stands in the way of entering results of these tests, as `Map(testId → why)`.
 * Only for tests the hospital has a control for.
 */
export async function controlProblems(db, hospitalId, testIds) {
  const targets = await db.controlTarget.findMany({
    where: { testId: { in: testIds }, control: { hospitalId, isActive: true, expiresOn: { gte: toDateColumn(localDay()) } } },
    select: { testId: true, partName: true, control: { select: { name: true } }, runs: { select: { verdict: true, createdAt: true }, orderBy: { id: 'desc' }, take: 1 } },
  });
  const problems = new Map();
  for (const { testId, partName, control, runs: [last] } of targets) {
    if (last?.verdict === 'OUT') problems.set(testId, `The control ${control.name} was off for ${partName}. Put it right and run it again first.`);
    else if (!isRecent(last) && !problems.has(testId)) problems.set(testId, `The control ${control.name} has not been run for ${partName} in the last ${RUN_WITHIN_HOURS} hours.`);
  }
  return problems;
}
