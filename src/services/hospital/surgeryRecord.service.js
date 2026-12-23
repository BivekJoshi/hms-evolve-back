import { CountPhase, TheatreRole } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { patientSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, sayMoment, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readDay, readId, readMoment, readText, readWholeNumber } from '../../utils/readBody.js';
import { createLabOrder } from './labOrder.service.js';
import { notify } from './notice.service.js';
import { toPatient } from './patient.service.js';
import { findStayOf, getSurgery, visibleTo } from './surgeryView.service.js';
import { readReadings } from './vitals.service.js';
import { listColleagues } from './witness.service.js';

/**
 * What is written down in the operating room beside the checklist and the doctors'
 * notes: who takes part, what was counted, what was left in the patient, what was
 * taken out, and readings during the anaesthetic and in recovery. A line is never
 * changed. One written by mistake is crossed out and stays to be seen.
 */

const CLOCK_SLACK_MS = 2 * 60 * 1000; // a screen's clock may run a little ahead
const TEAM = ['DOCTOR', 'NURSE', 'STAFF'];
const COUNTERS = ['DOCTOR', 'NURSE'];

const tooEarly = (message) => ApiError.conflict(message, { code: 'WRONG_STATUS' });
const readKey = (body) => readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });

/** A whole number that somebody wrote down. A blank is not a zero here: "0 swabs" has to be meant. */
const readGiven = (raw, label, limits) => readWholeNumber(raw === null || raw === '' ? undefined : raw, label, limits);

const notCancelled = ({ status }) => {
  if (status === 'CANCELLED') throw tooEarly('This operation was cancelled.');
};
const inRoom = (surgery) => {
  if (!surgery.inRoomAt) throw tooEarly('The patient has not been signed in yet.');
};
const begun = ({ begunAt }) => {
  if (!begunAt) throw tooEarly('The operation has not begun yet.');
};

/** Write one line about an operation, with the operation locked. Answers with the whole of it. */
async function writeLine(user, id, assertTime, write) {
  await findStayOf(user, id);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM surgeries WHERE id = ${id} FOR UPDATE`;
    const surgery = await tx.surgery.findUnique({ where: { id }, select: { status: true, inRoomAt: true, begunAt: true, backOnWardAt: true } });
    assertTime(surgery);
    await write(tx, surgery);
  });
  return getSurgery(user, id);
}

/** Cross out one line. Doing it twice says so. */
async function crossOut(user, id, model, where, data, gone) {
  await findStayOf(user, id);
  const { count } = await model.updateMany({ where: { ...where, surgeryId: id }, data });
  if (!count) throw ApiError.notFound(gone);
  return getSurgery(user, id);
}

const byMistake = (body) => readText(body, 'reason', 'Why this is crossed out', { maxLength: 255, required: true });

// -----------------------------------------------------------------------------
// The team
// -----------------------------------------------------------------------------

/** Everyone who may take part. The person asking is among them, as they often are. */
export async function listTheatreStaff(user) {
  const people = await listColleagues(user, TEAM);
  return [...people, ...(TEAM.includes(user.role) ? [{ id: user.id, name: user.name, role: user.role }] : [])].sort((a, b) => a.name.localeCompare(b.name));
}

/** A colleague (`userId`) or someone from outside (`name`). */
export async function addMember(user, id, body) {
  const role = readChoice(body.role, Object.values(TheatreRole), 'Choose what they do');
  const colleague = body.userId ? await prisma.user.findFirst({ where: { id: readId(body.userId, 'Choose who it is'), hospitalId: user.hospitalId, isActive: true, role: { in: TEAM } }, select: { id: true, name: true } }) : null;
  if (body.userId && !colleague) throw ApiError.badRequest('Choose who it is');
  const name = colleague?.name ?? readText(body, 'name', 'The name', { maxLength: 120, required: true });
  const surgery = await writeLine(user, id, notCancelled, async (tx) => {
    const plan = await tx.surgery.findUnique({ where: { id }, select: { surgeonId: true, anaesthetistId: true } });
    if (colleague && [plan.surgeonId, plan.anaesthetistId].includes(colleague.id)) throw ApiError.conflict(`${name} is already in the plan of this operation.`, { code: 'ALREADY_THERE' });
    const same = colleague ? { userId: colleague.id } : { userId: null, name: { equals: name, mode: 'insensitive' } };
    if (await tx.surgeryMember.count({ where: { surgeryId: id, removedAt: null, ...same } })) throw ApiError.conflict(`${name} is already on the team.`, { code: 'ALREADY_THERE' });
    await tx.surgeryMember.create({ data: { surgeryId: id, role, userId: colleague?.id ?? null, name, addedById: user.id } });
  });
  if (colleague && colleague.id !== user.id && surgery.status === 'PLANNED') {
    await notify(user, { to: [colleague.id], text: `You take part in an operation: ${surgery.patient.name}, ${sayMoment(surgery.startsAt)}`, page: 'SURGERY', targetId: id, isUrgent: surgery.isEmergency });
  }
  return surgery;
}

export const removeMember = (user, id, memberId) =>
  crossOut(user, id, prisma.surgeryMember, { id: memberId, removedAt: null }, { removedAt: new Date(), removedById: user.id }, 'This person is no longer on the team');

// -----------------------------------------------------------------------------
// Counts
// -----------------------------------------------------------------------------

const KINDS = { SWAB: 'Swabs', NEEDLE: 'Needles', BLADE: 'Blades', INSTRUMENT: 'Instruments', OTHER: 'Other things' };
const amount = (raw, label) => readGiven(raw, label, { min: 0, max: 999 });

/** `[{ kind, expected, counted }]`. What was counted before has to be counted again: leaving it out is how something is missed. */
function readItems(body, phase, before) {
  if (!Array.isArray(body.items) || !body.items.length) throw ApiError.badRequest('Count at least one kind');
  const items = Object.entries(KINDS).flatMap(([kind, label]) => {
    const lines = body.items.filter((item) => item?.kind === kind);
    if (!lines.length) return [];
    if (lines.length > 1) throw ApiError.badRequest(`${label} are there twice`);
    const counted = amount(lines[0].counted, `${label} counted`);
    // At the first count, what is there is what there should be.
    return [{ kind, expected: phase === 'FIRST' ? counted : amount(lines[0].expected, `${label} expected`), counted }];
  });
  if (items.length !== body.items.length) throw ApiError.badRequest('Choose what was counted');
  const left = (before?.items ?? []).find((item) => item.expected > 0 && !items.some((other) => other.kind === item.kind));
  if (left) throw ApiError.badRequest(`${KINDS[left.kind]} were counted before. Count them again.`);
  return items;
}

export async function addCount(user, id, body) {
  const phase = readChoice(body.phase, Object.values(CountPhase), 'Choose which count it is');
  const countedWithId = readId(body.countedWithId, 'Choose who counted with you');
  if (countedWithId === user.id) throw ApiError.badRequest('Two people count. Choose someone else.');
  if (!(await prisma.user.count({ where: { id: countedWithId, hospitalId: user.hospitalId, isActive: true, role: { in: COUNTERS } } }))) throw ApiError.badRequest('Choose who counted with you');
  const note = readText(body, 'note', 'Note', { maxLength: 255 });
  const requestKey = readKey(body);
  const isTime = (surgery) => {
    notCancelled(surgery);
    if (['RECOVERY', 'DONE'].includes(surgery.status)) throw tooEarly('The operation is over.');
    if (phase !== 'FIRST') begun(surgery);
  };
  return writeLine(user, id, isTime, async (tx) => {
    const counts = await tx.surgeryCount.findMany({ where: { surgeryId: id }, select: { requestKey: true, phase: true, items: true }, orderBy: { id: 'asc' } });
    if (counts.some((count) => count.requestKey === requestKey)) return;
    if (phase === 'FIRST' && counts.some((count) => count.phase !== 'FIRST')) throw ApiError.conflict('This operation is already being closed. Write a closing or a final count.', { code: 'COUNT_OVER' });
    if (phase !== 'FIRST' && !counts.length) throw ApiError.conflict('Nothing was counted at the start. Write down the first count.', { code: 'COUNT_NEEDED' });
    const items = readItems(body, phase, phase === 'FIRST' ? null : counts.at(-1));
    const agrees = items.every((item) => item.expected === item.counted);
    if (!agrees && !note) throw ApiError.badRequest('The numbers differ. Write what is being done about it.', { code: 'SAY_WHY' });
    await tx.surgeryCount.create({ data: { surgeryId: id, phase, items, agrees, note, requestKey, countedById: user.id, countedWithId } });
  });
}

// -----------------------------------------------------------------------------
// Left in the patient, and taken out
// -----------------------------------------------------------------------------

export async function addImplant(user, id, body) {
  const short = (field, label, maxLength = 80) => readText(body, field, label, { maxLength });
  const implant = {
    name: readText(body, 'name', 'What it is', { maxLength: 160, required: true }),
    maker: short('maker', 'The maker', 120),
    productCode: short('productCode', 'The product code'),
    batchNo: short('batchNo', 'The batch number'),
    serialNo: short('serialNo', 'The serial number'),
    expiresOn: body.expiresOn ? toDateColumn(readDay(body.expiresOn, 'The expiry date')) : null,
    place: short('place', 'Where it is', 120),
  };
  const requestKey = readKey(body);
  return writeLine(user, id, begun, async (tx) => {
    if (await tx.surgeryImplant.count({ where: { surgeryId: id, requestKey } })) return;
    await tx.surgeryImplant.create({ data: { ...implant, surgeryId: id, hospitalId: user.hospitalId, requestKey, addedById: user.id } });
  });
}

export const removeImplant = (user, id, implantId, body) =>
  crossOut(user, id, prisma.surgeryImplant, { id: implantId, removedAt: null }, { removeReason: byMistake(body), removedAt: new Date(), removedById: user.id }, 'This implant is already crossed out');

/**
 * Every implant of the hospital, to find who has one that its maker calls back. Whoever
 * works in the theatre finds all of them; the operation opens only for those who may see it.
 */
export async function findImplants(user, query) {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : '';
  const contains = { contains: search, mode: 'insensitive' };
  const where = {
    hospitalId: user.hospitalId,
    removedAt: null,
    ...(search ? { OR: [{ name: contains }, { maker: contains }, { productCode: contains }, { batchNo: contains }, { serialNo: contains }] } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.surgeryImplant.count({ where }),
    find: (range) =>
      prisma.surgeryImplant.findMany({
        where,
        select: {
          id: true, name: true, maker: true, productCode: true, batchNo: true, serialNo: true, expiresOn: true, place: true, createdAt: true,
          surgery: { select: { id: true, surgeryNo: true, operation: true, begunAt: true, surgeon: { select: { name: true } }, admission: { select: { patient: { select: patientSelect } } } } },
        },
        orderBy: { id: 'desc' },
        ...range,
      }),
  });
  const open = await prisma.surgery.findMany({ where: { AND: [visibleTo(user), { id: { in: page.rows.map((row) => row.surgery.id) } }] }, select: { id: true } });
  return {
    ...page,
    rows: page.rows.map(({ surgery: { admission, surgeon, ...surgery }, expiresOn, ...row }) => ({
      ...row,
      expiresOn: fromDateColumn(expiresOn),
      surgery: { ...surgery, surgeon: surgeon.name, canOpen: open.some((item) => item.id === surgery.id) },
      patient: toPatient(admission.patient),
    })),
  };
}

export async function addSample(user, id, body) {
  const sample = { name: readText(body, 'name', 'What was taken out', { maxLength: 160, required: true }), note: readText(body, 'note', 'How it is kept', { maxLength: 255 }) };
  const requestKey = readKey(body);
  return writeLine(user, id, begun, async (tx) => {
    if (await tx.surgerySample.count({ where: { surgeryId: id, requestKey } })) return;
    await tx.surgerySample.create({ data: { ...sample, surgeryId: id, requestKey, addedById: user.id } });
  });
}

export const removeSample = (user, id, sampleId, body) =>
  crossOut(user, id, prisma.surgerySample, { id: sampleId, removedAt: null, labOrderId: null }, { removeReason: byMistake(body), removedAt: new Date(), removedById: user.id }, 'This sample went to the lab, or is already crossed out');

/** Order tests for samples that aren't with the lab yet, all in one order on the account of the stay. */
export async function sendSamples(user, id, body) {
  const admissionId = await findStayOf(user, id);
  const ids = [...new Set(Array.isArray(body.sampleIds) ? body.sampleIds : [])];
  if (!ids.length || !ids.every(isId)) throw ApiError.badRequest('Choose at least one sample');
  const { surgeryNo, admission, samples } = await prisma.surgery.findUnique({
    where: { id },
    select: { surgeryNo: true, admission: { select: { patientId: true } }, samples: { where: { id: { in: ids }, labOrderId: null, removedAt: null }, select: { name: true } } },
  });
  if (samples.length !== ids.length) throw ApiError.conflict('A sample is already with the lab, or was crossed out.', { code: 'CHANGED_ELSEWHERE' });
  const note = `Operation ${surgeryNo}: ${samples.map((sample) => sample.name).join(', ')}`.slice(0, 255);
  const labOrderId = await createLabOrder(user, { patientId: admission.patientId, admissionId, isTaken: true }, { testIds: body.testIds, isUrgent: body.isUrgent, anyway: body.anyway, note });
  await prisma.surgerySample.updateMany({ where: { surgeryId: id, id: { in: ids }, labOrderId: null, removedAt: null }, data: { labOrderId } });
  return getSurgery(user, id);
}

// -----------------------------------------------------------------------------
// Readings
// -----------------------------------------------------------------------------

/** The recovery score (Aldrete): five parts of 0, 1 or 2. Ready for the ward from 9. */
const SCORE = { movement: 'Movement', breathing: 'Breathing', circulation: 'Circulation', awake: 'How awake', oxygen: 'Oxygen' };

function readScore(raw) {
  if (raw === undefined || raw === null) return { score: undefined, scoreTotal: undefined };
  if (typeof raw !== 'object') throw ApiError.badRequest('Send the recovery score part by part');
  const score = Object.fromEntries(Object.entries(SCORE).map(([part, label]) => [part, readGiven(raw[part], `${label} in the recovery score`, { min: 0, max: 2 })]));
  return { score, scoreTotal: Object.values(score).reduce((sum, points) => sum + points, 0) };
}

/** One set of readings, at `takenAt` or now. Can be written up afterwards, for a time the patient was there. */
export async function addReading(user, id, body) {
  const { weight, ...readings } = readReadings(body);
  const hasCarbon = body.carbonDioxide !== undefined && body.carbonDioxide !== null && body.carbonDioxide !== '';
  const reading = {
    ...readings,
    carbonDioxide: hasCarbon ? readWholeNumber(body.carbonDioxide, 'Carbon dioxide', { min: 0, max: 150 }) : null,
    ...readScore(body.score),
    note: readText(body, 'note', 'Note', { maxLength: 255 }),
    takenAt: body.takenAt ? readMoment(body.takenAt, 'When') : new Date(),
  };
  const requestKey = readKey(body);
  return writeLine(user, id, inRoom, async (tx, surgery) => {
    if (await tx.surgeryReading.count({ where: { surgeryId: id, requestKey } })) return;
    const at = reading.takenAt.getTime();
    // The form knows minutes, not seconds.
    if (at < surgery.inRoomAt.getTime() - CLOCK_SLACK_MS) throw ApiError.badRequest('That is before the patient came into the room');
    if (at > (surgery.backOnWardAt?.getTime() ?? Date.now()) + CLOCK_SLACK_MS) throw ApiError.badRequest(surgery.backOnWardAt ? 'That is after the patient went back to the ward' : "That is in the future");
    await tx.surgeryReading.create({ data: { ...reading, surgeryId: id, requestKey, recordedById: user.id } });
  });
}

export const cancelReading = (user, id, readingId, body) =>
  crossOut(user, id, prisma.surgeryReading, { id: readingId, cancelledAt: null }, { cancelReason: byMistake(body), cancelledAt: new Date(), cancelledById: user.id }, 'This reading is already crossed out');
