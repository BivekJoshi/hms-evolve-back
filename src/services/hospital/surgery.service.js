import { SURGERY_CHECKS } from '../../config/surgeryChecks.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { sayMoment } from '../../utils/localTime.js';
import { readChoice, readFlag, readId, readMoment, readText, readWholeNumber } from '../../utils/readBody.js';
import { findDoctor } from './doctor.service.js';
import { notify } from './notice.service.js';
import { assertAlive } from './patientBooking.service.js';
import { addCharges, assertAdmitted, lockStay } from './stayAccount.service.js';
import { findStayOf, getSurgery } from './surgeryView.service.js';

/**
 * Operations: planning them, and taking the patient through. The safety checklist
 * moves an operation on: sign in brings the patient into the room, time out begins
 * it, sign out ends it. Whatever else is locked, the stay is locked first.
 */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const name = { select: { id: true, name: true } };

/** Rooms, doctors and the price list, to plan an operation with. */
export async function planningOptions(user) {
  const { hospitalId } = user;
  const [rooms, doctors, services] = await Promise.all([
    prisma.operatingRoom.findMany({ where: { hospitalId, isActive: true }, select: name.select, orderBy: { name: 'asc' } }),
    prisma.user.findMany({ where: { hospitalId, role: 'DOCTOR', isActive: true }, select: name.select, orderBy: { name: 'asc' } }),
    prisma.service.findMany({ where: { hospitalId, isActive: true }, select: name.select, orderBy: { name: 'asc' } }),
  ]);
  return { rooms, doctors, services };
}

// -----------------------------------------------------------------------------
// Planning
// -----------------------------------------------------------------------------

async function readPlan(user, body) {
  const { hospitalId } = user;
  const startsAt = readMoment(body.startsAt, 'When it starts');
  const minutes = readWholeNumber(body.minutes, 'How long it takes (minutes)', { min: 10, max: 24 * 60 });
  // An emergency may be written down after it began, but not days later.
  if (startsAt.getTime() < Date.now() - DAY) throw ApiError.badRequest('That time is over. Choose a later one.');
  const plan = {
    operation: readText(body, 'operation', 'The operation', { maxLength: 255, required: true }),
    site: readText(body, 'site', 'Side or part', { maxLength: 120 }),
    note: readText(body, 'note', 'Note for the theatre', { maxLength: 500 }),
    roomId: readId(body.roomId, 'Choose a room'),
    surgeonId: readId(body.surgeonId, 'Choose a surgeon'),
    anaesthetistId: body.anaesthetistId ? readId(body.anaesthetistId, 'Choose an anaesthetist') : null,
    serviceId: body.serviceId ? readId(body.serviceId, 'Choose what to charge') : null,
    isEmergency: readFlag(body.isEmergency ?? false, 'isEmergency'),
    startsAt,
    endsAt: new Date(startsAt.getTime() + minutes * MINUTE),
  };
  if (plan.anaesthetistId === plan.surgeonId) throw ApiError.badRequest('The surgeon and the anaesthetist must be two people');
  const [room, service] = await Promise.all([
    prisma.operatingRoom.count({ where: { id: plan.roomId, hospitalId, isActive: true } }),
    plan.serviceId ? prisma.service.count({ where: { id: plan.serviceId, hospitalId, isActive: true } }) : 1,
    findDoctor(hospitalId, plan.surgeonId),
    plan.anaesthetistId ? findDoctor(hospitalId, plan.anaesthetistId) : null,
  ]);
  if (!room) throw ApiError.badRequest('Choose a room');
  if (!service) throw ApiError.badRequest('This service is no longer on the price list');
  return plan;
}

const TAKEN = {
  surgeries_room_taken: ['This room already has an operation at that time.', 'ROOM_TAKEN'],
  surgeries_surgeon_taken: ['This surgeon already has an operation at that time.', 'SURGEON_TAKEN'],
  surgeries_patient_taken: ['This patient already has an operation at that time.', 'PATIENT_TAKEN'],
};

/** The database has the last word when two people plan the same time at once. Locking the rooms makes them take turns. */
async function writePlan(user, admissionId, write) {
  try {
    return await prisma.$transaction(async (tx) => {
      const stay = await lockStay(tx, user, admissionId);
      assertAdmitted(stay);
      await assertAlive(tx, stay.patientId);
      await tx.$queryRaw`SELECT id FROM operating_rooms WHERE hospital_id = ${user.hospitalId} ORDER BY id FOR UPDATE`;
      return write(tx);
    });
  } catch (error) {
    const rule = Object.keys(TAKEN).find((key) => error.message?.includes(key));
    if (!rule) throw error;
    const [message, code] = TAKEN[rule];
    throw ApiError.conflict(message, { code });
  }
}

/** Those who operate hear about it: when, and for whom. */
const tellTeam = (user, { id, surgeon, anaesthetist, patient, startsAt, isEmergency }, what) =>
  notify(user, { to: [surgeon.id, anaesthetist?.id], text: `${what}: ${patient.name}, ${sayMoment(startsAt)}`, page: 'SURGERY', targetId: id, isUrgent: isEmergency });

/** Plan an operation for someone who is admitted. Sent twice (the same `requestKey`), it is planned once. */
export async function planSurgery(user, body) {
  const { hospitalId } = user;
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const admissionId = readId(body.admissionId, 'Choose a patient');
  const plan = await readPlan(user, body);
  let isNew = false;
  const id = await writePlan(user, admissionId, async (tx) => {
    const same = await tx.surgery.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { id: true } });
    if (same) return same.id;
    isNew = true;
    const { lastSurgeryNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastSurgeryNo: { increment: 1 } }, select: { lastSurgeryNo: true } });
    return (await tx.surgery.create({ data: { ...plan, hospitalId, admissionId, requestKey, surgeryNo: lastSurgeryNo, createdById: user.id }, select: { id: true } })).id;
  });
  const surgery = await getSurgery(user, id);
  if (isNew) await tellTeam(user, surgery, 'You have an operation');
  return surgery;
}

const WRONG_STEP = { IN_THEATRE: 'The patient is already in the room.', RECOVERY: 'The operation is over.', DONE: 'The operation is over.', CANCELLED: 'This operation was cancelled.', PLANNED: 'The patient has not been signed in yet.' };
const wrongStep = ({ status }) => ApiError.conflict(WRONG_STEP[status], { code: 'WRONG_STATUS' });

/** Call it with the stay locked. The operation is locked too: a count or a reading may be written at the same moment. */
async function readStep(tx, id) {
  await tx.$queryRaw`SELECT id FROM surgeries WHERE id = ${id} FOR UPDATE`;
  return tx.surgery.findUnique({
    where: { id },
    select: {
      status: true,
      begunAt: true,
      serviceId: true,
      checks: { select: { step: true } },
      counts: { select: { phase: true, agrees: true }, orderBy: { id: 'asc' } },
      readings: { where: { cancelledAt: null, scoreTotal: { not: null } }, select: { scoreTotal: true }, orderBy: [{ takenAt: 'desc' }, { id: 'desc' }], take: 1 },
    },
  });
}

/** Change the plan: the time, the room, who operates. Only before the patient is signed in. */
export async function changePlan(user, id, body) {
  const admissionId = await findStayOf(user, id);
  const plan = await readPlan(user, body);
  await writePlan(user, admissionId, async (tx) => {
    const surgery = await readStep(tx, id);
    if (surgery.status !== 'PLANNED') throw wrongStep(surgery);
    await tx.surgery.update({ where: { id }, data: plan });
  });
  const surgery = await getSurgery(user, id);
  await tellTeam(user, surgery, 'Operation changed');
  return surgery;
}

/** Not going ahead. Possible until the operation begins; after that it is ended with sign out. */
export async function cancelSurgery(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const admissionId = await findStayOf(user, id);
  await prisma.$transaction(async (tx) => {
    await lockStay(tx, user, admissionId);
    const surgery = await readStep(tx, id);
    if (surgery.status !== 'PLANNED' && !(surgery.status === 'IN_THEATRE' && !surgery.begunAt)) throw wrongStep(surgery);
    await tx.surgery.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: user.id, cancelReason } });
  });
  const surgery = await getSurgery(user, id);
  await tellTeam(user, surgery, 'Operation cancelled');
  return surgery;
}

/**
 * When a stay ends: nobody goes home from the theatre, and what was still planned won't
 * happen. Call it with the stay locked. Answers with the ids of what it cancelled, for
 * tellCancelled() once that is saved.
 */
export async function endSurgeriesOf(tx, user, admissionId) {
  if (await tx.surgery.count({ where: { admissionId, status: { in: ['IN_THEATRE', 'RECOVERY'] } } })) {
    throw ApiError.conflict('This patient is still in the theatre or in recovery.', { code: 'IN_THEATRE' });
  }
  return cancelPlanned(tx, user, { admissionId }, 'The patient left the hospital');
}

/** Cancel every operation still planned `where`, and answer with their ids. */
export async function cancelPlanned(tx, user, where, cancelReason) {
  const planned = await tx.surgery.findMany({ where: { ...where, status: 'PLANNED' }, select: { id: true } });
  const ids = planned.map((surgery) => surgery.id);
  await tx.surgery.updateMany({ where: { id: { in: ids }, status: 'PLANNED' }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: user.id, cancelReason } });
  return ids;
}

/** Those who would have operated hear that these operations were cancelled. */
export async function tellCancelled(user, ids) {
  if (!ids.length) return;
  const person = { select: { id: true } };
  const surgeries = await prisma.surgery.findMany({
    where: { id: { in: ids } },
    select: { id: true, startsAt: true, isEmergency: true, surgeon: person, anaesthetist: person, admission: { select: { patient: { select: { name: true } } } } },
  });
  for (const { admission, ...surgery } of surgeries) await tellTeam(user, { ...surgery, patient: admission.patient }, 'Operation cancelled');
}

// -----------------------------------------------------------------------------
// On the day
// -----------------------------------------------------------------------------

/** The recovery score from which a patient may go back to the ward. */
const READY_SCORE = 9;

/** What each part of the checklist needs to come before it, and what it changes. */
const STEPS = {
  SIGN_IN: { allowed: ({ status }) => status === 'PLANNED', change: (now) => ({ status: 'IN_THEATRE', inRoomAt: now }) },
  TIME_OUT: { allowed: ({ status, begunAt }) => status === 'IN_THEATRE' && !begunAt, change: (now) => ({ begunAt: now }) },
  SIGN_OUT: { allowed: ({ status, begunAt }) => status === 'IN_THEATRE' && begunAt, change: (now) => ({ status: 'RECOVERY', outOfRoomAt: now }) },
};

/**
 * "None is missing" has to be what was counted. A hospital that writes its counts
 * on paper has none here, and then only the checklist says so.
 */
function assertCounted({ counts }) {
  if (!counts.length) return;
  const final = counts.findLast((count) => count.phase === 'FINAL');
  if (!final) throw ApiError.conflict('The final count is not written down yet. Count first, or leave that line open and write why.', { code: 'COUNT_NEEDED' });
  if (!final.agrees) throw ApiError.conflict('Something was missing at the final count. Count again, or leave that line open and write what was done.', { code: 'COUNT_WRONG' });
}

/** One part of the checklist, read out and confirmed. Anything left open needs a note saying why. */
export async function checkSurgery(user, id, body) {
  const step = readChoice(body.step, Object.keys(STEPS), 'Choose which part of the checklist it is');
  if (!Array.isArray(body.confirmed)) throw ApiError.badRequest('Send what was confirmed as a list');
  const items = SURGERY_CHECKS[step].map(([key, text]) => ({ key, text, confirmed: body.confirmed.includes(key) }));
  const note = readText(body, 'note', items.every((item) => item.confirmed) ? 'Note' : 'Why something is not confirmed', { maxLength: 500, required: items.some((item) => !item.confirmed) });
  const admissionId = await findStayOf(user, id);

  try {
    await prisma.$transaction(async (tx) => {
      assertAdmitted(await lockStay(tx, user, admissionId));
      const surgery = await readStep(tx, id);
      if (surgery.checks.some((check) => check.step === step)) return; // sent twice, or two people at once
      if (!STEPS[step].allowed(surgery)) throw wrongStep(surgery);
      if (step === 'SIGN_OUT' && items.find((item) => item.key === 'counts').confirmed) assertCounted(surgery);
      await tx.surgery.update({ where: { id }, data: STEPS[step].change(new Date()) });
      await tx.surgeryCheck.create({ data: { surgeryId: id, step, items, note, createdById: user.id } });
      if (step === 'TIME_OUT' && surgery.serviceId) {
        const service = await tx.service.findUnique({ where: { id: surgery.serviceId }, select: { id: true, name: true, price: true } });
        await addCharges(tx, user, admissionId, [{ kind: 'SERVICE', serviceId: service.id, description: service.name, quantity: 1, unitPrice: service.price }], { requestKey: `surgery-${id}`, surgeryId: id });
      }
    });
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    throw ApiError.conflict('Another patient is still in this room. Sign them out first, or change the room.', { code: 'ROOM_IN_USE' });
  }
  return getSurgery(user, id);
}

/** Awake, and taken back to their bed. With a low recovery score somebody says why, such as "Goes to intensive care". */
export async function returnToWard(user, id, body) {
  const recoveryNote = readText(body, 'note', 'Why they leave recovery now', { maxLength: 255 });
  const admissionId = await findStayOf(user, id);
  await prisma.$transaction(async (tx) => {
    await lockStay(tx, user, admissionId);
    const surgery = await readStep(tx, id);
    if (surgery.status !== 'RECOVERY') throw surgery.status === 'IN_THEATRE' ? ApiError.conflict('Sign the patient out of the room first.', { code: 'WRONG_STATUS' }) : wrongStep(surgery);
    const [last] = surgery.readings;
    if (last && last.scoreTotal < READY_SCORE && !recoveryNote) {
      throw ApiError.conflict(`The last recovery score is ${last.scoreTotal} of 10. Wait until it is ${READY_SCORE}, or write why they leave now.`, { code: 'LOW_SCORE' });
    }
    await tx.surgery.update({ where: { id }, data: { status: 'DONE', backOnWardAt: new Date(), recoveryNote } });
  });
  return getSurgery(user, id);
}

// -----------------------------------------------------------------------------
// The doctors' notes
// -----------------------------------------------------------------------------

const ANAESTHETICS = ['GENERAL', 'SPINAL', 'EPIDURAL', 'REGIONAL', 'LOCAL', 'SEDATION'];
const long = (body, field, label, required = false) => readText(body, field, label, { maxLength: 5000, required });
const optionalNumber = (body, field, label, limits) => (body[field] === undefined || body[field] === null || body[field] === '' ? null : readWholeNumber(body[field], label, limits));

const NOTES = {
  OPERATION: {
    allowed: ({ begunAt }) => begunAt,
    early: 'The operation has not begun yet.',
    read: (body) => ({
      procedure: long(body, 'procedure', 'What was done', true),
      findings: long(body, 'findings', 'What was found'),
      complications: long(body, 'complications', 'Complications'),
      bloodLossMl: optionalNumber(body, 'bloodLossMl', 'Blood lost (ml)', { min: 0, max: 20_000 }),
      implants: long(body, 'implants', 'Implants'),
      specimens: long(body, 'specimens', 'Specimens'),
      assistants: readText(body, 'assistants', 'Assistants', { maxLength: 255 }),
      instructions: long(body, 'instructions', 'Instructions for the ward'),
    }),
  },
  ANAESTHESIA: {
    allowed: ({ inRoomAt }) => inRoomAt,
    early: 'The patient has not been signed in yet.',
    read: (body) => ({
      type: readChoice(body.type, ANAESTHETICS, 'Choose the kind of anaesthetic'),
      asaClass: optionalNumber(body, 'asaClass', 'ASA class', { min: 1, max: 5 }),
      airwayIs: body.airwayIs ? readChoice(body.airwayIs, ['EASY', 'DIFFICULT'], 'Choose how the airway was') : null,
      airway: body.airwayIs ? readText(body, 'airway', 'How the airway was kept open', { maxLength: 200, required: body.airwayIs === 'DIFFICULT' }) : null,
      medicines: long(body, 'medicines', 'Medicines and fluids given'),
      events: long(body, 'events', 'What happened'),
      instructions: long(body, 'instructions', 'Instructions for the ward'),
    }),
  },
};

async function warnOfAirway(tx, user, patientId, detail) {
  const open = { hospitalId: user.hospitalId, patientId, kind: 'AIRWAY', endedAt: null };
  if (await tx.patientWarning.count({ where: { ...open, detail } })) return;
  await tx.patientWarning.create({ data: { hospitalId: user.hospitalId, patientId, kind: 'AIRWAY', detail, addedById: user.id } });
}

/**
 * Write the operation note or the anaesthetic record. Writing again corrects it: that
 * needs the `version` being replaced and a reason, and the earlier one stays. A
 * difficult airway becomes a warning on the patient's record, for the next anaesthetic.
 */
export async function writeSurgeryNote(user, id, body) {
  const kind = readChoice(body.kind, Object.keys(NOTES), 'Choose which note it is');
  const details = NOTES[kind].read(body);
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  await findStayOf(user, id);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM surgeries WHERE id = ${id} FOR UPDATE`;
    const surgery = await tx.surgery.findUnique({ where: { id }, select: { inRoomAt: true, begunAt: true, admission: { select: { patientId: true } }, notes: { where: { kind }, select: { version: true, details: true }, orderBy: { version: 'desc' }, take: 1 } } });
    if (!NOTES[kind].allowed(surgery)) throw ApiError.conflict(NOTES[kind].early, { code: 'WRONG_STATUS' });
    const [latest] = surgery.notes;
    if (latest && Object.keys(details).every((field) => latest.details[field] === details[field])) return; // sent twice
    if (latest && body.version !== latest.version) throw ApiError.conflict('Someone else has written this note. Open the operation again.', { code: 'CHANGED_ELSEWHERE' });
    if (latest && !reason) throw ApiError.badRequest('Write why the note is corrected');
    await tx.surgeryNote.create({ data: { surgeryId: id, kind, details, version: (latest?.version ?? 0) + 1, reason: latest ? reason : null, writtenById: user.id } });
    if (details.airwayIs === 'DIFFICULT') await warnOfAirway(tx, user, surgery.admission.patientId, details.airway);
  });
  return getSurgery(user, id);
}
