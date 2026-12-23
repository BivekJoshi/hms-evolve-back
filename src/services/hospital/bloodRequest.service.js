import { BloodComponent, BloodDecisionKind, BloodUrgency } from '@prisma/client';
import { rolesWith } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { COMPONENT_NAMES, howItFits } from '../../utils/bloodMatch.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readId, readText, readWholeNumber, saidAnyway } from '../../utils/readBody.js';
import { assertSame } from '../../utils/sentBefore.js';
import { readBankRules, readComponentSettings } from './bloodSetup.service.js';
import { groupFrom, readGroup, samplesOf, toSample } from './bloodGroup.service.js';
import { assertUsable, findUnit, lockUnits, sayUnit, toUnit, unitSelect } from './bloodUnit.service.js';
import { notify } from './notice.service.js';
import { findRecord } from './patientAccess.service.js';
import { assertAlive } from './patientBooking.service.js';
import { findPlace } from './patientPlace.service.js';
import { searchPatients } from './patient.service.js';
import { addCharges, assertAccountOpen, assertAdmitted, BLOOD_CHARGE, cancelCharges, currentStaySelect, lockStay, whereNow } from './stayAccount.service.js';

/**
 * Blood for one patient: a doctor asks, the laboratory matches units and gives them out.
 * What fits whom is utils/bloodMatch.js. A match is made against the confirmed group and
 * looked at again whenever the unit moves on, because a group can turn out to be wrong.
 *
 * Locks, always in this order: the patient, the stay, the request, the units.
 */

const MAX_UNITS = 20;
const LISTED_UNITS = 100;
const NEEDS_CROSSMATCH = ['WHOLE_BLOOD', 'RED_CELLS'];
const by = { select: { name: true } };

const matchSelect = {
  id: true, result: true, warning: true, note: true, createdAt: true, validUntil: true, issuedAt: true, issuedTo: true, endedAt: true, endReason: true,
  matchedBy: by, issuedBy: by,
  unit: { select: unitSelect },
  transfusion: {
    select: {
      id: true, startedAt: true, endedAt: true, volumeMl: true, endNote: true, startedBy: by, checkedBy: by, endedBy: by,
      reaction: { select: { id: true, signs: true, done: true, createdAt: true, finding: true, lookedAtAt: true, reportedBy: by, lookedAtBy: by } },
    },
  },
};
export const requestSelect = {
  id: true, component: true, units: true, urgency: true, reason: true, status: true, createdAt: true, closedAt: true, closeReason: true,
  requestedBy: { select: { id: true, name: true } },
  closedBy: by,
  decisions: { select: { id: true, kind: true, reason: true, createdAt: true, decidedBy: by }, orderBy: { id: 'asc' } },
  matches: { select: matchSelect, orderBy: { id: 'asc' } },
};

const toReaction = (reaction) => reaction && { ...reaction, reportedBy: reaction.reportedBy.name, lookedAtBy: reaction.lookedAtBy?.name ?? null };
const toMatch = ({ matchedBy, issuedBy, transfusion, unit, ...match }) => ({
  ...match,
  matchedBy: matchedBy.name,
  issuedBy: issuedBy?.name ?? null,
  unit: toUnit(unit),
  transfusion: transfusion && {
    ...transfusion,
    startedBy: transfusion.startedBy.name,
    checkedBy: transfusion.checkedBy.name,
    endedBy: transfusion.endedBy?.name ?? null,
    reaction: toReaction(transfusion.reaction),
  },
});

export const toRequest = ({ requestedBy, closedBy, decisions, matches, ...request }) => {
  const live = matches.filter((match) => !match.endedAt);
  return {
    ...request,
    requestedBy: requestedBy.name,
    closedBy: closedBy?.name ?? null,
    decisions: decisions.map(({ decidedBy, ...decision }) => ({ ...decision, decidedBy: decidedBy.name })),
    matches: matches.map(toMatch),
    // How far it is: kept for the patient, given out, and hung up.
    kept: live.filter((match) => !match.issuedAt).length,
    issued: live.filter((match) => match.issuedAt && !match.transfusion).length,
    given: live.filter((match) => match.transfusion).length,
  };
};

const notFound = () => ApiError.notFound('Request for blood not found');

// -----------------------------------------------------------------------------
// The doctor
// -----------------------------------------------------------------------------

/** Ask for blood: `{ component, units, urgency, reason, requestKey }`. */
export async function askForBlood(user, patientId, body) {
  const { hospitalId } = user;
  const patient = await findRecord(user, patientId);
  const data = {
    component: readChoice(body.component, Object.values(BloodComponent), 'Choose what is needed'),
    units: readWholeNumber(body.units, 'Units', { min: 1, max: MAX_UNITS }),
    urgency: readChoice(body.urgency ?? 'ROUTINE', Object.values(BloodUrgency), 'Choose how urgent it is'),
    reason: readText(body, 'reason', 'Why it is needed', { maxLength: 500, required: true }),
    requestKey: readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true }),
  };
  const { admissionId } = await findPlace(user, patientId);
  const id = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
    const sent = await tx.bloodRequest.findFirst({ where: { hospitalId, requestKey: data.requestKey }, select: { component: true, units: true, urgency: true } });
    if (sent) {
      const { component, units, urgency } = data;
      assertSame(sent, { component, units, urgency }, `as ${sent.units} of ${COMPONENT_NAMES[sent.component]}, ${{ ROUTINE: 'not urgent', URGENT: 'urgent', EMERGENCY: 'an emergency' }[sent.urgency]}`);
      return null;
    }
    await assertAlive(tx, patientId);
    if (admissionId) assertAdmitted(await lockStay(tx, user, admissionId));
    const open = await tx.bloodRequest.findFirst({ where: { patientId, component: data.component, status: 'OPEN' }, select: { units: true, requestedBy: by } });
    if (open && !saidAnyway(body, 'ALREADY_ASKED')) {
      throw ApiError.conflict(`${open.requestedBy.name} has already asked for ${open.units} of ${COMPONENT_NAMES[data.component]} for this patient.`, { code: 'ALREADY_ASKED' });
    }
    return (await tx.bloodRequest.create({ data: { ...data, hospitalId, patientId, admissionId, requestedById: user.id }, select: { id: true } })).id;
  });
  if (!id) return;
  const urgent = { ROUTINE: '', URGENT: 'Urgent: ', EMERGENCY: 'Emergency: ' }[data.urgency];
  await notify(user, {
    roles: ['LAB_TECHNICIAN'],
    text: `${urgent}${data.units} of ${COMPONENT_NAMES[data.component]} for ${patient.name}, patient ${patient.patientNo}`,
    page: 'BLOOD_REQUEST',
    targetId: id,
    isUrgent: data.urgency !== 'ROUTINE',
  });
}

/** Lock the patient, then the request, and read it. `where` narrows whose it may be. */
async function lockRequest(tx, user, id, where = {}) {
  const found = await tx.bloodRequest.findFirst({ where: { id, hospitalId: user.hospitalId, ...where }, select: { patientId: true } });
  if (!found) throw notFound();
  await tx.$queryRaw`SELECT id FROM patients WHERE id = ${found.patientId} FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM blood_requests WHERE id = ${id} FOR NO KEY UPDATE`;
  return tx.bloodRequest.findUnique({
    where: { id },
    select: { id: true, patientId: true, component: true, units: true, status: true, requestedById: true, decisions: { select: { kind: true } }, matches: { where: { endedAt: null }, select: { id: true } } },
  });
}

function assertOpen({ status }) {
  if (status !== 'OPEN') throw ApiError.conflict(status === 'DONE' ? 'All that was asked for has been given.' : 'This request was cancelled.', { code: 'REQUEST_CLOSED' });
}

/**
 * A risk only a doctor can take on: `{ kind: RH_POSITIVE | NO_CROSSMATCH, reason }`. It
 * counts for this one request, and is never taken back; the request can be cancelled.
 */
export async function decide(user, patientId, id, body) {
  const patient = await findRecord(user, patientId);
  const kind = readChoice(body.kind, Object.values(BloodDecisionKind), 'Choose what you decide');
  const reason = readText(body, 'reason', 'Your reason', { maxLength: 500, required: true });
  await prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, user, id, { patientId });
    assertOpen(request);
    if (!NEEDS_CROSSMATCH.includes(request.component) && kind === 'RH_POSITIVE') throw ApiError.badRequest('This is only decided for whole blood and red cells');
    if (request.decisions.some((decision) => decision.kind === kind)) throw ApiError.conflict('This is already decided.', { code: 'DECIDED' });
    await tx.bloodDecision.create({ data: { requestId: id, kind, reason, decidedById: user.id } });
  });
  const what = { RH_POSITIVE: 'may be given Rh-positive blood', NO_CROSSMATCH: 'gets blood without a crossmatch, as an emergency' }[kind];
  await notify(user, { roles: ['LAB_TECHNICIAN'], text: `${patient.name}, patient ${patient.patientNo}, ${what}`, page: 'BLOOD_REQUEST', targetId: id, isUrgent: true });
}

/** Close an open request whose patient is locked. Answers how many units were kept for it and are free again. */
async function closeRequest(tx, user, id, closeReason, endReason = 'The request was cancelled') {
  const now = new Date();
  const kept = await tx.bloodMatch.findMany({ where: { requestId: id, endedAt: null, issuedAt: null }, select: { id: true, unitId: true } });
  await lockUnits(tx, user.hospitalId, kept.map((match) => match.unitId));
  const { count } = await tx.bloodMatch.updateMany({ where: { requestId: id, endedAt: null, issuedAt: null }, data: { endedAt: now, endedById: user.id, endReason } });
  await tx.bloodUnit.updateMany({ where: { id: { in: kept.map((match) => match.unitId) }, status: 'RESERVED' }, data: { status: 'AVAILABLE' } });
  await tx.bloodRequest.update({ where: { id }, data: { status: 'CANCELLED', closedAt: now, closedById: user.id, closeReason } });
  return count;
}

/** Units given out for a patient and neither started nor brought back. */
const stillOut = (db, patientId) =>
  db.bloodMatch.findMany({ where: { request: { patientId }, issuedAt: { not: null }, endedAt: null, transfusion: null }, select: { requestId: true, unit: { select: { unitNo: true } } }, orderBy: { id: 'asc' } });

/**
 * The patient goes home (`why`: "has left the hospital") or has died: nothing more is given
 * to them. What was kept is free again; what is out has to come back. Blood that still runs
 * has to be ended first, unless `mayRun`. The caller has locked the patient, then the stay,
 * and calls tellBloodEnded() with the answer once it is saved.
 */
export async function endBloodOf(tx, user, patientId, why, { mayRun = false } = {}) {
  if (!mayRun && (await tx.transfusion.count({ where: { patientId, endedAt: null } }))) {
    // The front desk reads this as well, and is not told that it is blood.
    throw ApiError.conflict('Something given on the ward is still running. A nurse or doctor has to end it on the patient’s page first.', { code: 'STILL_RUNNING' });
  }
  const open = await tx.bloodRequest.findMany({ where: { patientId, status: 'OPEN' }, select: { id: true }, orderBy: { id: 'asc' } });
  let kept = 0;
  for (const { id } of open) kept += await closeRequest(tx, user, id, `The patient ${why}`, `The patient ${why}`);
  return { patientId, why, kept, requestIds: open.map(({ id }) => id), out: await stillOut(tx, patientId) };
}

export async function tellBloodEnded(user, { patientId, why, kept, requestIds, out }) {
  const requestId = out[0]?.requestId ?? requestIds[0];
  if (!requestId) return;
  const { name, patientNo } = await prisma.patient.findUnique({ where: { id: patientId }, select: { name: true, patientNo: true } });
  const units = out.map(({ unit }) => unit.unitNo).join(', ');
  const text = [
    `${name}, patient ${patientNo}, ${why}.`,
    out.length > 0 && `Still out, and to be brought back: unit ${units}.`,
    kept > 0 && `${kept === 1 ? 'The unit kept for them is' : `The ${kept} units kept for them are`} free again.`,
    !out.length && !kept && 'The blood asked for is not needed.',
  ].filter(Boolean).join(' ');
  await notify(user, { roles: ['LAB_TECHNICIAN'], text, page: 'BLOOD_REQUEST', targetId: requestId, isUrgent: out.length > 0 });
}

/** A stay was cancelled as a mistake. Blood asked for before it may still be needed, so the laboratory is only told. */
export async function pointOutBlood(user, patientId) {
  const [open, out] = await Promise.all([
    prisma.bloodRequest.findFirst({ where: { patientId, status: 'OPEN' }, select: { id: true } }),
    stillOut(prisma, patientId),
  ]);
  const requestId = open?.id ?? out[0]?.requestId;
  if (!requestId) return;
  const { name, patientNo } = await prisma.patient.findUnique({ where: { id: patientId }, select: { name: true, patientNo: true } });
  await notify(user, { roles: ['LAB_TECHNICIAN'], text: `${name}, patient ${patientNo}, is not admitted any more. Ask whether the blood is still needed.`, page: 'BLOOD_REQUEST', targetId: requestId });
}

/** Not needed any more. What was kept goes back to the shelf; what is given out has to be brought back. */
async function cancelRequest(user, id, body, where) {
  const closeReason = readText(body, 'reason', 'Why', { maxLength: 255, required: true });
  const request = await prisma.$transaction(async (tx) => {
    const found = await lockRequest(tx, user, id, where);
    assertOpen(found);
    await closeRequest(tx, user, id, closeReason);
    return found;
  });
  return request;
}

export async function cancelByDoctor(user, patientId, id, body) {
  await findRecord(user, patientId);
  await cancelRequest(user, id, body, { patientId });
  await notify(user, { roles: ['LAB_TECHNICIAN'], text: 'A request for blood was cancelled', page: 'BLOOD_REQUEST', targetId: id });
}

export async function cancelByLab(user, id, body) {
  const { requestedById, patientId } = await cancelRequest(user, id, body, {});
  await notify(user, { to: [requestedById], text: 'The blood bank cancelled your request for blood', page: 'PATIENT_BLOOD', targetId: patientId, isUrgent: true });
}

// -----------------------------------------------------------------------------
// Matching
// -----------------------------------------------------------------------------

/**
 * Refuse a unit that may not go to this patient. Returns what the person was warned of
 * and went on with: `anyway: ['NOT_BEST_GROUP']` in the body says that they were asked.
 */
export function assertFits(unit, patientGroup, { component, decisions }, body = {}) {
  if (unit.component !== component) throw ApiError.badRequest(`The doctor asked for ${COMPONENT_NAMES[component]}, and this unit is ${COMPONENT_NAMES[unit.component]}.`, { code: 'OTHER_COMPONENT' });
  const { fit, reason } = howItFits(component, patientGroup, unit.bloodGroup);
  if (fit === 'NO') throw ApiError.conflict(reason, { code: 'DOES_NOT_FIT' });
  if (fit === 'ASK_RH' && !decisions.some((decision) => decision.kind === 'RH_POSITIVE')) throw ApiError.conflict(reason, { code: 'NEEDS_RH_DECISION' });
  if (fit === 'WARN' && !saidAnyway(body, 'NOT_BEST_GROUP')) throw ApiError.conflict(`${reason} Give it all the same?`, { code: 'NOT_BEST_GROUP' });
  return reason;
}

const failedBefore = (tx, patientId, unitId) => tx.bloodMatch.count({ where: { unitId, result: 'INCOMPATIBLE', request: { patientId } } });

/** The checks every unit goes through before it is kept for, or handed out to, a patient. */
async function assertCanTake(tx, user, request, unitId) {
  assertOpen(request);
  await assertAlive(tx, request.patientId);
  if (request.matches.length >= request.units) throw ApiError.conflict(`${request.units} ${request.units === 1 ? 'unit was' : 'units were'} asked for, and as many are kept or given out. The doctor has to ask for more.`, { code: 'ENOUGH' });
  await lockUnits(tx, user.hospitalId, [unitId]);
  const unit = await findUnit(tx, user.hospitalId, unitId);
  assertUsable(unit);
  if (unit.status === 'TESTING') throw ApiError.conflict(`${sayUnit(unit)} is still being tested.`, { code: 'NOT_CLEARED' });
  if (unit.status !== 'AVAILABLE') throw ApiError.conflict(`${sayUnit(unit)} is not free: it is kept for a patient, given out or gone.`, { code: 'NOT_FREE' });
  if (await failedBefore(tx, request.patientId, unitId)) throw ApiError.conflict(`${sayUnit(unit)} did not match this patient before.`, { code: 'DID_NOT_MATCH' });
  return unit;
}

/** A unit crossmatched with the patient, and kept for them if it fits: `{ unitId, result, note, anyway }`. */
export async function matchUnit(user, id, body) {
  const { hospitalId } = user;
  const unitId = readId(body.unitId, 'Choose a unit');
  const result = readChoice(body.result, ['COMPATIBLE', 'INCOMPATIBLE', 'NOT_NEEDED'], 'Choose the result of the crossmatch');
  const note = readText(body, 'note', 'Note', { maxLength: 500 });
  const { matchHours } = await readBankRules(hospitalId);
  await prisma.$transaction(async (tx) => {
    const request = await lockRequest(tx, user, id);
    if (result === 'NOT_NEEDED' && NEEDS_CROSSMATCH.includes(request.component)) throw ApiError.badRequest('Whole blood and red cells have to be crossmatched', { code: 'NEEDS_CROSSMATCH' });
    const unit = await assertCanTake(tx, user, request, unitId);
    const { group, state } = await readGroup(tx, request.patientId);
    if (!group) {
      const why = { NONE: 'has not been measured', ONCE: 'was measured from one sample only', CONFLICT: 'is not clear: two samples disagree' }[state];
      throw ApiError.conflict(`The patient's blood group ${why}. Two samples that agree are needed.`, { code: 'GROUP_NOT_CONFIRMED' });
    }
    const warning = assertFits(unit, group, request, body);
    const now = new Date();
    const failed = result === 'INCOMPATIBLE';
    await tx.bloodMatch.create({
      data: {
        hospitalId, requestId: id, unitId, result, warning, note, patientGroup: group, matchedById: user.id,
        validUntil: matchHours && !failed ? new Date(now.getTime() + matchHours * 60 * 60 * 1000) : null,
        ...(failed ? { endedAt: now, endedById: user.id, endReason: 'It did not match' } : {}),
      },
    });
    if (!failed) await tx.bloodUnit.update({ where: { id: unitId }, data: { status: 'RESERVED' } });
  });
}

/** What of the stock would do for this request, the same group and the nearest to expire first. */
export async function listFitting(user, id, where = {}) {
  const request = await prisma.bloodRequest.findFirst({ where: { id, hospitalId: user.hospitalId, ...where }, select: { component: true, patientId: true } });
  if (!request) throw notFound();
  const { group } = await readGroup(prisma, request.patientId);
  const units = await prisma.bloodUnit.findMany({
    where: {
      hospitalId: user.hospitalId, component: request.component, status: 'AVAILABLE', blockedAt: null, expiresAt: { gt: new Date() },
      holds: { none: { endedAt: null } }, matches: { none: { result: 'INCOMPATIBLE', request: { patientId: request.patientId } } },
    },
    select: { id: true, unitNo: true, sourceNo: true, component: true, bloodGroup: true, volumeMl: true, expiresAt: true, place: true },
    orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
  });
  const fitting = units.map((unit) => ({ ...unit, ...howItFits(request.component, group, unit.bloodGroup) })).filter((unit) => unit.fit !== 'NO');
  const rank = (unit) => ({ OK: 0, WARN: 1, ASK_RH: 2 })[unit.fit] * 2 + (unit.bloodGroup === group ? 0 : 1);
  return { group, units: fitting.sort((a, b) => rank(a) - rank(b)).slice(0, LISTED_UNITS) };
}

// -----------------------------------------------------------------------------
// Giving out and bringing back
// -----------------------------------------------------------------------------

const chargeKey = (matchId) => `${BLOOD_CHARGE}${matchId}`;

/** What a unit costs here, if the hospital charges for it: also when the price was taken off the list since, until another one is chosen. */
async function readPrice(hospitalId, component) {
  const { serviceId } = (await readComponentSettings(hospitalId)).get(component);
  return serviceId ? prisma.service.findFirst({ where: { id: serviceId, hospitalId }, select: { id: true, name: true, price: true } }) : null;
}

/** The stay whose account the unit goes on, locked after the patient and before the request. Null for someone who isn't admitted. */
async function lockAccount(tx, user, patientId) {
  await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
  const stay = await tx.admission.findFirst({ where: { patientId, hospitalId: user.hospitalId, status: 'ADMITTED' }, select: { id: true } });
  if (!stay) return null;
  assertAccountOpen(await lockStay(tx, user, stay.id));
  return stay.id;
}

const chargeStay = (tx, user, stayId, service, matchId) =>
  stayId && service && addCharges(tx, user, stayId, [{ kind: 'SERVICE', serviceId: service.id, description: service.name, quantity: 1, unitPrice: service.price }], { requestKey: chargeKey(matchId) });

/** Someone who isn't admitted pays at the desk. It is told the name on the price list, and nothing else. */
const tellDesk = (user, patient, service) =>
  notify(user, { roles: ['RECEPTIONIST'], text: `${patient.name}, patient ${patient.patientNo}, has to pay at the desk: ${service.name}`, page: 'PATIENT', targetId: patient.id });

const patientOf = async (user, requestId, where = {}) => {
  const request = await prisma.bloodRequest.findFirst({ where: { id: requestId, hospitalId: user.hospitalId, ...where }, select: { component: true, requestedById: true, patient: { select: { id: true, name: true, patientNo: true } } } });
  if (!request) throw notFound();
  return request;
};

const readReceiver = (body) => readText(body, 'issuedTo', 'Who takes it', { maxLength: 160, required: true });

/**
 * Give a unit out at once, without a crossmatch. Only when a doctor has decided so with a
 * reason, or decides it now (`reason`). With no confirmed group it has to be red cells of
 * group O, or plasma of AB; the blood bank and the asking doctor may both do it, as at
 * night there may be nobody in the laboratory.
 */
export async function releaseAtOnce(user, id, body, { isDoctor = false, where = {} } = {}) {
  const { hospitalId } = user;
  const unitId = readId(body.unitId, 'Choose a unit');
  const issuedTo = readReceiver(body);
  const { component, patient } = await patientOf(user, id, where);
  const service = await readPrice(hospitalId, component);
  const stayId = await prisma.$transaction(async (tx) => {
    const stay = await lockAccount(tx, user, patient.id);
    const request = await lockRequest(tx, user, id, where);
    assertOpen(request);
    if (!request.decisions.some((decision) => decision.kind === 'NO_CROSSMATCH')) {
      if (!isDoctor) throw ApiError.conflict('Without a crossmatch only if a doctor decides so, with a reason.', { code: 'NEEDS_DECISION' });
      const reason = readText(body, 'reason', 'Your reason for giving it without a crossmatch', { maxLength: 500, required: true });
      await tx.bloodDecision.create({ data: { requestId: id, kind: 'NO_CROSSMATCH', reason, decidedById: user.id } });
    }
    const unit = await assertCanTake(tx, user, request, unitId);
    const { group } = await readGroup(tx, patient.id);
    const warning = assertFits(unit, group, request, body);
    const now = new Date();
    const match = await tx.bloodMatch.create({
      data: { hospitalId, requestId: id, unitId, result: 'NOT_DONE', warning, patientGroup: group, matchedById: user.id, issuedAt: now, issuedById: user.id, issuedTo },
      select: { id: true },
    });
    await tx.bloodUnit.update({ where: { id: unitId }, data: { status: 'ISSUED' } });
    await chargeStay(tx, user, stay, service, match.id);
    return stay;
  });
  if (service && !stayId) await tellDesk(user, patient, service);
}

/** A match with its request and unit, all locked. */
export async function lockMatch(tx, user, id, where = {}) {
  const found = await tx.bloodMatch.findFirst({ where: { id, hospitalId: user.hospitalId, ...where }, select: { requestId: true, unitId: true } });
  if (!found) throw ApiError.notFound('This unit was not found for this patient');
  const request = await lockRequest(tx, user, found.requestId);
  await lockUnits(tx, user.hospitalId, [found.unitId]);
  const match = await tx.bloodMatch.findUnique({ where: { id }, select: { id: true, result: true, patientGroup: true, validUntil: true, issuedAt: true, endedAt: true, transfusion: { select: { id: true, startedById: true, endedAt: true } } } });
  return { ...match, request, unit: await findUnit(tx, user.hospitalId, found.unitId) };
}

/** The last look before a kept unit moves on: is it still good, still right for this patient, and still wanted? */
export async function assertStillRight(tx, { request, unit, ...match }) {
  if (match.endedAt) throw ApiError.conflict('This unit is no longer kept for this patient.', { code: 'NOT_KEPT' });
  assertUsable(unit);
  assertOpen(request);
  await assertAlive(tx, request.patientId);
  if (match.validUntil && match.validUntil <= new Date()) throw ApiError.conflict('The crossmatch is too old. Take a new sample and match again.', { code: 'MATCH_TOO_OLD' });
  const { group } = await readGroup(tx, request.patientId);
  if (match.patientGroup && match.patientGroup !== group) {
    throw ApiError.conflict(`This was matched for ${match.patientGroup}, and the patient's group is ${group ?? 'no longer confirmed'}. Bring it back and match again.`, { code: 'GROUP_CHANGED' });
  }
  // What was warned of when it was matched was said yes to then; a refusal still counts.
  assertFits(unit, group, request, { anyway: ['NOT_BEST_GROUP'] });
}

export async function issueUnit(user, id, body) {
  const { hospitalId } = user;
  const issuedTo = readReceiver(body);
  const found = await prisma.bloodMatch.findFirst({ where: { id, hospitalId }, select: { requestId: true } });
  if (!found) throw ApiError.notFound('This unit was not found for this patient');
  const { component, patient } = await patientOf(user, found.requestId);
  const service = await readPrice(hospitalId, component);
  const stayId = await prisma.$transaction(async (tx) => {
    const stay = await lockAccount(tx, user, patient.id);
    const match = await lockMatch(tx, user, id);
    if (match.issuedAt) throw ApiError.conflict(`${sayUnit(match.unit)} is already given out.`, { code: 'ISSUED' });
    await assertStillRight(tx, match);
    await tx.bloodMatch.update({ where: { id }, data: { issuedAt: new Date(), issuedById: user.id, issuedTo } });
    await tx.bloodUnit.update({ where: { id: match.unit.id }, data: { status: 'ISSUED' } });
    await chargeStay(tx, user, stay, service, id);
    return stay;
  });
  if (service && !stayId) await tellDesk(user, patient, service);
  return found.requestId;
}

/** A kept unit is let go: `reason`. */
export async function letGo(user, id, body) {
  const endReason = readText(body, 'reason', 'Why', { maxLength: 255, required: true });
  return prisma.$transaction(async (tx) => {
    const match = await lockMatch(tx, user, id);
    if (match.endedAt || match.issuedAt) throw ApiError.conflict('This unit is no longer only kept.', { code: 'NOT_KEPT' });
    await tx.bloodMatch.update({ where: { id }, data: { endedAt: new Date(), endedById: user.id, endReason } });
    await tx.bloodUnit.update({ where: { id: match.unit.id }, data: { status: 'AVAILABLE' } });
    return match.request.id;
  });
}

/**
 * A unit that was given out comes back unused. What is done with it is decided on the unit
 * (bloodUnit.service.js). Its charge comes off the stay's account. If that was paid, or
 * the patient was to pay at the desk, those who handle the money are told.
 */
export async function takeBack(user, id, body) {
  const endReason = readText(body, 'reason', 'Why it came back', { maxLength: 255, required: true });
  const found = await prisma.bloodMatch.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { request: { select: { component: true, patient: { select: { id: true, name: true, patientNo: true } } } } } });
  if (!found) throw ApiError.notFound('This unit was not found for this patient');
  const { component, patient } = found.request;
  const service = await readPrice(user.hospitalId, component);
  const { requestId, charge, billId } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patient.id} FOR NO KEY UPDATE`;
    // Read with the patient locked: it may have been given out a moment ago.
    const charge = await tx.admissionCharge.findFirst({ where: { requestKey: chargeKey(id), admission: { patientId: patient.id } }, select: { id: true, admissionId: true, description: true, unitPrice: true, cancelledAt: true } });
    const billId = charge && (await lockStay(tx, user, charge.admissionId)).paidBillId;
    const match = await lockMatch(tx, user, id);
    if (match.endedAt || !match.issuedAt) throw ApiError.conflict('This unit is not given out.', { code: 'NOT_ISSUED' });
    if (match.transfusion) throw ApiError.conflict("This unit was started, so it can't go back.", { code: 'STARTED' });
    await tx.bloodMatch.update({ where: { id }, data: { endedAt: new Date(), endedById: user.id, endReason } });
    await tx.bloodUnit.update({ where: { id: match.unit.id }, data: { status: match.unit.blockedAt ? 'BLOCKED' : 'RETURNED' } });
    if (charge && !billId) await cancelCharges(tx, user, { id: charge.id }, 'Not used');
    return { requestId: match.request.id, charge, billId };
  });
  if (charge?.cancelledAt) return { requestId }; // somebody took it off the account by hand before
  const who = `${patient.name}, patient ${patient.patientNo}`;
  if (billId) {
    await notify(user, { roles: rolesWith('bill:refund'), text: `${who}: ${charge.description}, NPR ${Number(charge.unitPrice)}, was not used after all, and is on the paid final bill. The money has to go back.`, page: 'BILL', targetId: billId });
    return { requestId, more: 'The final bill was paid, so the price has to be given back. The accounts are told' };
  }
  if (!charge && service) {
    await notify(user, { roles: ['RECEPTIONIST'], text: `${who}, does not have to pay for one “${service.name}”: it was not used. If it was paid, the money goes back.`, page: 'PATIENT', targetId: patient.id });
    return { requestId, more: 'It is on the account of no stay, so the front desk is told that it is not to be paid' };
  }
  return { requestId };
}

// -----------------------------------------------------------------------------
// Looking
// -----------------------------------------------------------------------------

const patientSelect = { select: { id: true, name: true, patientNo: true, gender: true, dateOfBirth: true, diedAt: true, admissions: currentStaySelect, bloodSamples: samplesOf } };

function withPatient({ patient: { admissions, bloodSamples, dateOfBirth, ...patient }, ...row }, { withSamples = false } = {}) {
  return {
    ...toRequest(row),
    patient: { ...patient, dateOfBirth: fromDateColumn(dateOfBirth) },
    stay: whereNow(admissions),
    group: groupFrom(bloodSamples),
    ...(withSamples ? { samples: bloodSamples.map(toSample) } : {}),
  };
}

const STATUSES = ['OPEN', 'DONE', 'CANCELLED'];

/** `?list=&search=`: open ones the most urgent first, then who has waited longest. */
export async function listRequests(user, query) {
  const list = STATUSES.includes(query.list) ? query.list : 'OPEN';
  const search = typeof query.search === 'string' ? query.search.trim() : '';
  const all = { hospitalId: user.hospitalId, ...(search ? { patient: searchPatients({ search }) } : {}) };
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.bloodRequest.count({ where: { ...all, status: list } }),
      find: (range) =>
        prisma.bloodRequest.findMany({ where: { ...all, status: list }, ...range, select: { ...requestSelect, patient: patientSelect }, orderBy: list === 'OPEN' ? [{ urgency: 'desc' }, { id: 'asc' }] : { closedAt: 'desc' } }),
    }),
    ...STATUSES.map((key) => prisma.bloodRequest.count({ where: { ...all, status: key } })),
  ]);
  return { ...page, list, rows: page.rows.map((row) => withPatient(row)), counts: Object.fromEntries(STATUSES.map((key, i) => [key, counts[i]])) };
}

/** One request as the laboratory works on it, with earlier reactions of this patient to blood. */
export async function getRequest(user, id) {
  const row = await prisma.bloodRequest.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { ...requestSelect, patient: patientSelect } });
  if (!row) throw notFound();
  const [fitting, reactions] = await Promise.all([row.status === 'OPEN' ? listFitting(user, id) : { units: [] }, readReactions(row.patient.id)]);
  return { ...withPatient(row, { withSamples: true }), fitting: fitting.units, reactions };
}

/** Every reaction of a patient to blood they were given. */
export async function readReactions(patientId) {
  const rows = await prisma.transfusionReaction.findMany({
    where: { transfusion: { patientId } },
    select: { id: true, signs: true, createdAt: true, finding: true, transfusion: { select: { unit: { select: { unitNo: true, component: true, bloodGroup: true } } } } },
    orderBy: { id: 'desc' },
  });
  return rows.map(({ transfusion, ...reaction }) => ({ ...reaction, ...transfusion.unit }));
}
