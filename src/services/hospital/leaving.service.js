import { LeavingStep } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readChoice, readText } from '../../utils/readBody.js';
import { lockStay } from './stayAccount.service.js';

/**
 * What has to be done before a patient goes home, and who did it. Nobody is kept
 * here by it: the front desk sees what is still open, and the stay remembers what
 * was open when they left. Whether someone may open the stay is for the caller to
 * check (admission.controller.js).
 */

const LISTED = ['ADMITTED', 'DISCHARGED'];

/** Medicines given out for the stay: how many altogether, and how many came back. */
async function countMedicines(db, admissionId) {
  const dispenses = await db.dispense.findMany({
    where: { admissionId },
    select: { restOfId: true, lines: { select: { quantity: true } }, charges: { where: { cancelledAt: null }, select: { id: true }, take: 1 } },
  });
  const count = (list) => list.reduce((sum, { lines }) => sum + lines.reduce((all, line) => all + line.quantity, 0), 0);
  const given = count(dispenses.filter((dispense) => !dispense.restOfId));
  return { given, returned: given - count(dispenses.filter((dispense) => dispense.charges.length)) };
}

/** Each step with who ticked it. Without medicines from the pharmacy there are none to bring back. */
async function readSteps(db, admissionId) {
  const [medicines, checks] = await Promise.all([
    countMedicines(db, admissionId),
    db.leavingCheck.findMany({ where: { admissionId, undoneAt: null }, select: { id: true, step: true, note: true, given: true, returned: true, doneAt: true, doneBy: { select: { name: true } } } }),
  ]);
  const ticked = new Map(checks.map((check) => [check.step, check]));
  return {
    medicines,
    steps: Object.values(LeavingStep)
      .filter((step) => step !== 'MEDICINES_BACK' || medicines.given > 0 || ticked.has(step))
      .map((step) => {
        const check = ticked.get(step);
        if (!check) return { step, check: null };
        const { given, returned, step: _step, doneBy, ...rest } = check;
        // Medicines given out or brought back since then are not what was looked at.
        const isOutdated = step === 'MEDICINES_BACK' && (given !== medicines.given || returned !== medicines.returned);
        return { step, check: { ...rest, doneBy: doneBy.name, isOutdated } };
      }),
  };
}

/** What still runs or lies ready at the bedside. Only those who give blood are told that it is blood. */
async function readBedside(user, patientId) {
  const [running, out] = await Promise.all([
    prisma.transfusion.count({ where: { patientId, endedAt: null } }),
    prisma.bloodMatch.count({ where: { request: { patientId }, issuedAt: { not: null }, endedAt: null, transfusion: null } }),
  ]);
  return { isRunning: running > 0, ...(permissionsOf(user.role).includes('blood:give') ? { blood: { running, out } } : {}) };
}

/** For the page of a stay; null before there is a bed. */
export async function readLeaving(user, admission) {
  if (!LISTED.includes(admission.status)) return null;
  const waiting = { admissionId: admission.id };
  const [{ medicines, steps }, bedside, tests, pictures] = await Promise.all([
    readSteps(prisma, admission.id),
    admission.status === 'ADMITTED' ? readBedside(user, admission.patient.id) : { isRunning: false },
    prisma.labOrder.count({ where: { ...waiting, status: { in: ['WAITING', 'SAMPLED'] } } }),
    prisma.imagingOrder.count({ where: { ...waiting, status: { in: ['WAITING', 'TAKEN'] } } }),
  ]);
  return { medicines, steps, ...bedside, resultsToCome: tests + pictures };
}

/** The steps nobody has ticked, for the stay to remember. */
export const openSteps = async (tx, admissionId) => (await readSteps(tx, admissionId)).steps.filter(({ check }) => !check || check.isOutdated).map(({ step }) => step);

async function lockListed(tx, user, id) {
  const { status } = await lockStay(tx, user, id);
  if (!LISTED.includes(status)) throw ApiError.conflict('This patient has not been given a bed yet.', { code: 'NOT_ADMITTED' });
}

const undo = (tx, user, where) => tx.leavingCheck.updateMany({ where: { ...where, undoneAt: null }, data: { undoneAt: new Date(), undoneById: user.id } });

/** Tick a step: `{ step, note }`. Ticking the medicines again after more were given out takes the place of the earlier one. */
export async function tickStep(user, id, body) {
  const step = readChoice(body.step, Object.values(LeavingStep), 'Say what was done');
  const note = readText(body, 'note', 'Note', { maxLength: 255 });
  await prisma.$transaction(async (tx) => {
    await lockListed(tx, user, id);
    const { medicines, steps } = await readSteps(tx, id);
    const earlier = steps.find((item) => item.step === step)?.check;
    if (earlier && !earlier.isOutdated) return; // someone was faster
    if (earlier) await undo(tx, user, { id: earlier.id });
    await tx.leavingCheck.create({ data: { hospitalId: user.hospitalId, admissionId: id, step, note, doneById: user.id, ...(step === 'MEDICINES_BACK' ? medicines : {}) } });
  });
}

/** It was ticked by mistake. */
export async function untickStep(user, id, checkId) {
  await prisma.$transaction(async (tx) => {
    await lockListed(tx, user, id);
    if (!(await undo(tx, user, { id: checkId, admissionId: id })).count) throw ApiError.notFound('This is not ticked any more');
  });
}
