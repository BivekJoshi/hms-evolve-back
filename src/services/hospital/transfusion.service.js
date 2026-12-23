import prisma from '../../lib/prisma.js';
import { latestReadingFirst, readingsThatCount, vitalsSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { readChoice, readText, readWholeNumber, saidAnyway } from '../../utils/readBody.js';
import { toPatientNo } from '../../utils/search.js';
import { groupFrom, samplesOf, toSample } from './bloodGroup.service.js';
import { assertStillRight, listFitting, lockMatch, readReactions, releaseAtOnce, requestSelect, toRequest } from './bloodRequest.service.js';
import { blockUnits, lockSource, lockWithSisters, peopleOf, sayReaction, sayTheUnit, sayUnit, tellPeople } from './bloodUnit.service.js';
import { notify } from './notice.service.js';
import { findRecord, worksWith } from './patientAccess.service.js';
import { writeInPlace } from './patientPlace.service.js';
import { toVitals } from './visit.service.js';
import { readReadings } from './vitals.service.js';
import { askWitness, listColleagues } from './witness.service.js';

/**
 * Blood at the bedside. Two people compare the patient and the unit before it is hung up;
 * the numbers on the wristband and on the bag are typed in, not ticked off. Whatever the
 * laboratory found before is looked at once more here.
 */

const CHECKERS = ['DOCTOR', 'NURSE'];
const LATEST = 50;

/** A unit as the ward sees it: whether it may be given, and not why not. That can be about its donor, or about another patient. */
const forWard = ({ id, unitNo, component, bloodGroup, volumeMl, expiresAt, state, blockedAt }) => ({ id, unitNo, component, bloodGroup, volumeMl, expiresAt, state, isBlocked: Boolean(blockedAt) });

/** The blood section of a patient's page. Donors are not named here. */
export async function readBlood(user, patientId) {
  const patient = await findRecord(user, patientId);
  const [samples, requests, total, readings, reactions, checkers] = await Promise.all([
    prisma.bloodSample.findMany({ where: { patientId }, ...samplesOf }),
    prisma.bloodRequest.findMany({ where: { patientId }, select: requestSelect, orderBy: { id: 'desc' }, take: LATEST }),
    prisma.bloodRequest.count({ where: { patientId } }),
    prisma.vitalSigns.findMany({ where: { patientId, transfusionId: { not: null }, ...readingsThatCount }, select: { ...vitalsSelect, transfusionId: true }, orderBy: latestReadingFirst }),
    readReactions(patientId),
    listColleagues(user, CHECKERS),
  ]);
  const taken = (id) => readings.filter((row) => row.transfusionId === id).map(({ transfusionId: _transfusionId, ...row }) => toVitals(row));
  return {
    ...groupFrom(samples),
    said: patient.bloodGroup,
    samples: samples.map(toSample),
    reactions,
    checkers,
    total,
    requests: requests.map(toRequest).map((request) => ({
      ...request,
      matches: request.matches.map((match) => ({ ...match, unit: forWard(match.unit), transfusion: match.transfusion && { ...match.transfusion, readings: taken(match.transfusion.id) } })),
    })),
  };
}

export async function listFittingFor(user, patientId, requestId) {
  await findRecord(user, patientId);
  return listFitting(user, requestId, { patientId });
}

export async function releaseByDoctor(user, patientId, requestId, body) {
  await findRecord(user, patientId);
  await releaseAtOnce(user, requestId, body, { isDoctor: true, where: { patientId } });
  await notify(user, { roles: ['LAB_TECHNICIAN'], text: 'A doctor took blood without a crossmatch, as an emergency', page: 'BLOOD_REQUEST', targetId: requestId, isUrgent: true });
}

const hasUnclearReaction = (tx, patientId) => tx.transfusionReaction.count({ where: { lookedAtAt: null, transfusion: { patientId } } });

/**
 * Start a unit: `{ patientNo, unitNo, witnessId, witnessPassword }`, the numbers as they
 * stand on the wristband and the bag. After a reaction nobody has looked at yet, only a
 * doctor can go on, with `anyway: ['REACTION_OPEN']`.
 */
export async function startTransfusion(user, patientId, matchId, body) {
  const patient = await findRecord(user, patientId);
  const found = await prisma.bloodMatch.findFirst({ where: { id: matchId, hospitalId: user.hospitalId, request: { patientId } }, select: { unit: { select: { unitNo: true } } } });
  if (!found) throw ApiError.notFound('This unit was not found for this patient');
  if (toPatientNo(body.patientNo) !== patient.patientNo) throw ApiError.conflict('This is not the number of this patient. Look at the wristband again. Do not give the blood.', { code: 'WRONG_PATIENT' });
  if (Number(body.unitNo) !== found.unit.unitNo) throw ApiError.conflict('This is not the number of the unit kept for this patient. Look at the bag again. Do not give the blood.', { code: 'WRONG_UNIT' });
  const checkedById = await askWitness(user, body, { roles: CHECKERS, missing: 'A second nurse or doctor checks the patient and the unit, and types their own password' });

  await prisma.$transaction(async (tx) => {
    const match = await lockMatch(tx, user, matchId, { request: { patientId } });
    if (match.transfusion) throw ApiError.conflict(`${sayUnit(match.unit)} was already started.`, { code: 'STARTED' });
    if (!match.issuedAt) throw ApiError.conflict('The blood bank has not given this unit out yet.', { code: 'NOT_ISSUED' });
    await assertStillRight(tx, match);
    if (await hasUnclearReaction(tx, patientId)) {
      if (!worksWith(user).isDoctor) throw ApiError.conflict('This patient reacted to blood, and the laboratory has not found out why yet. Only a doctor can start more.', { code: 'REACTION_DOCTOR' });
      if (!saidAnyway(body, 'REACTION_OPEN')) throw ApiError.conflict('This patient reacted to blood, and the laboratory has not found out why yet. Start this unit all the same?', { code: 'REACTION_OPEN' });
    }
    const { request, unit } = match;
    await tx.transfusion.create({ data: { hospitalId: user.hospitalId, patientId, unitId: unit.id, matchId, startedAt: new Date(), startedById: user.id, checkedById } });
    await tx.bloodUnit.update({ where: { id: unit.id }, data: { status: 'USED' } });
    const given = await tx.transfusion.count({ where: { match: { requestId: request.id } } });
    if (given >= request.units) await tx.bloodRequest.update({ where: { id: request.id }, data: { status: 'DONE', closedAt: new Date(), closedById: user.id } });
  });
}

async function findTransfusion(tx, user, patientId, matchId) {
  const match = await lockMatch(tx, user, matchId, { request: { patientId } });
  if (!match.transfusion) throw ApiError.conflict('This unit has not been started.', { code: 'NOT_STARTED' });
  return match;
}

/** Readings while the blood runs, or after. They are the patient's readings like any others, and are put right there. */
export async function readDuring(user, patientId, matchId, body) {
  await findRecord(user, patientId);
  const readings = readReadings(body);
  await writeInPlace(user, patientId, async (tx, place) => {
    const { transfusion } = await findTransfusion(tx, user, patientId, matchId);
    await tx.vitalSigns.create({ data: { ...readings, ...place, transfusionId: transfusion.id, hospitalId: user.hospitalId, patientId, recordedById: user.id } });
  });
}

const readVolume = (raw, { volumeMl }) => readWholeNumber(raw, 'How much was given (ml)', { min: 0, max: volumeMl });

export async function endTransfusion(user, patientId, matchId, body) {
  await findRecord(user, patientId);
  const endNote = readText(body, 'note', 'Note', { maxLength: 500 });
  await prisma.$transaction(async (tx) => {
    const { transfusion, unit } = await findTransfusion(tx, user, patientId, matchId);
    if (transfusion.endedAt) throw ApiError.conflict('This unit has already ended.', { code: 'ENDED' });
    await tx.transfusion.update({ where: { id: transfusion.id }, data: { endedAt: new Date(), endedById: user.id, volumeMl: readVolume(body.volumeMl, unit), endNote } });
  });
}

/**
 * The patient reacts: `{ signs, done, volumeMl }`. It stops the unit if it still runs, and
 * holds back everything with the same blood in it. Also for a reaction hours later.
 */
export async function reportReaction(user, patientId, matchId, body) {
  const { hospitalId } = user;
  const patient = await findRecord(user, patientId);
  const signs = readText(body, 'signs', 'What you see', { maxLength: 1000, required: true });
  const done = readText(body, 'done', 'What was done', { maxLength: 1000 });
  const found = await prisma.bloodMatch.findFirst({ where: { id: matchId, hospitalId, request: { patientId } }, select: { unitId: true, request: { select: { requestedById: true } } } });
  if (!found) throw ApiError.notFound('This unit was not found for this patient');

  const { unit, sisters, people } = await prisma.$transaction(async (tx) => {
    await lockSource(tx, hospitalId, found.unitId);
    // Whoever starts the next unit for this patient at this moment waits, and then hears of the reaction.
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
    const [first, ...others] = await lockWithSisters(tx, hospitalId, found.unitId);
    const transfusion = await tx.transfusion.findFirst({ where: { matchId }, select: { id: true, endedAt: true, reaction: { select: { id: true } } } });
    if (!transfusion) throw ApiError.conflict('This unit has not been started.', { code: 'NOT_STARTED' });
    if (transfusion.reaction) throw ApiError.conflict('A reaction to this unit is already reported.', { code: 'REPORTED' });
    if (!transfusion.endedAt) {
      const volumeMl = body.volumeMl === undefined || body.volumeMl === null || body.volumeMl === '' ? null : readVolume(body.volumeMl, first);
      await tx.transfusion.update({ where: { id: transfusion.id }, data: { endedAt: new Date(), endedById: user.id, volumeMl, endNote: 'Stopped because of a reaction' } });
    }
    const { id: reactionId } = await tx.transfusionReaction.create({ data: { transfusionId: transfusion.id, signs, done, reportedById: user.id }, select: { id: true } });
    const held = others.filter((other) => other.status !== 'DISCARDED' && !other.blockedAt);
    const waiting = held.filter((other) => other.status !== 'USED');
    await tx.bloodHold.createMany({ data: waiting.map((other) => ({ unitId: other.id, reactionId, setById: user.id, reason: sayReaction(first.unitNo) })) });
    return { unit: first, sisters: held, people: await peopleOf(tx, held.map((other) => other.id)) };
  });

  const text = `${patient.name}, patient ${patient.patientNo}, reacted to ${sayTheUnit(unit)}`;
  await notify(user, { roles: ['LAB_TECHNICIAN'], text, page: 'BLOOD_UNIT', targetId: unit.id, isUrgent: true });
  await notify(user, { to: [found.request.requestedById], text, page: 'PATIENT_BLOOD', targetId: patientId, isUrgent: true });
  await tellPeople(user, people, sisters, 'Somebody else reacted to the same blood. Look at the patient, and give no more of it until the laboratory has looked.');
}

/** What the laboratory found: `{ finding, sisters: FREE | BLOCK }`, and with it what becomes of the units held back. */
export async function lookAtReaction(user, reactionId, body) {
  const { hospitalId } = user;
  const finding = readText(body, 'finding', 'What was found', { maxLength: 1000, required: true });
  const sisters = readChoice(body.sisters, ['FREE', 'BLOCK'], 'Say what happens to the units held back');
  const reaction = await prisma.transfusionReaction.findFirst({ where: { id: reactionId, transfusion: { hospitalId } }, select: { transfusion: { select: { unitId: true, patientId: true, startedById: true, match: { select: { request: { select: { requestedById: true } } } } } } } });
  if (!reaction) throw ApiError.notFound('Reaction not found');
  const { unitId, patientId, startedById, match } = reaction.transfusion;

  const told = await prisma.$transaction(async (tx) => {
    await lockSource(tx, hospitalId, unitId);
    const [unit, ...others] = await lockWithSisters(tx, hospitalId, unitId);
    const now = new Date();
    const { count } = await tx.transfusionReaction.updateMany({ where: { id: reactionId, lookedAtAt: null }, data: { finding, lookedAtAt: now, lookedAtById: user.id } });
    if (!count) throw ApiError.conflict('Someone has already looked at this.', { code: 'LOOKED_AT' });
    let people = [];
    if (sisters === 'BLOCK') {
      people = await peopleOf(tx, others.map((other) => other.id));
      // The unit itself as well, so that a bag of it that comes in later is stopped too. The finding is about a patient, and stays with the reaction.
      await blockUnits(tx, user, [unit, ...others], `After a reaction to unit ${unit.unitNo}`);
    }
    await tx.bloodHold.updateMany({ where: { reactionId, endedAt: null }, data: { endedAt: now, endedById: user.id, endNote: finding.slice(0, 500) } });
    return { units: others, people };
  });
  await notify(user, { to: [match.request.requestedById, startedById], text: `The laboratory looked at the reaction: ${finding}`, page: 'PATIENT_BLOOD', targetId: patientId, isUrgent: true });
  await tellPeople(user, told.people, told.units, 'Somebody else reacted to the same blood, and it is now blocked for good. Do not give it; if it was given, look at the patient.');
  return unitId;
}
