import { BloodComponent } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { BLOOD_GROUPS, COMPONENT_NAMES } from '../../utils/bloodMatch.js';
import { atMinute, fromDateColumn, localDay, toDateColumn, toMinutes } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { moveDay } from '../../utils/payMath.js';
import { isId, readChoice, readDay, readFlag, readId, readPastDay, readText, readWholeNumber, saidAnyway } from '../../utils/readBody.js';
import { assertSame } from '../../utils/sentBefore.js';
import { readComponentSettings } from './bloodSetup.service.js';
import { notify } from './notice.service.js';

/**
 * Units of blood: tested, cleared, kept, and thrown away. A unit can be used only once
 * every test on the hospital's list is clear and its group was measured twice with the
 * same result. A reactive test blocks it for good, with everything else from that donation.
 *
 * Whoever changes a unit locks it first (lockUnits), always several in the order of
 * their ids, and after the patient, the stay and the request.
 */

const by = { select: { name: true } };
const person = { select: { id: true, name: true, patientNo: true } };
const LONGEST_DAYS = 3650; // nothing keeps longer; whatever is beyond is a slip in the year
const DAY_END = 23 * 60 + 59;
const LAST = { USED: 'USED', DISCARDED: 'DISCARDED' };

export const lockUnits = (tx, hospitalId, ids) => tx.$queryRaw`SELECT id FROM blood_units WHERE id = ANY(${ids}::int[]) AND hospital_id = ${hospitalId} ORDER BY id FOR NO KEY UPDATE`;

export const openHolds = { where: { endedAt: null }, select: { id: true, reason: true, reactionId: true }, orderBy: { id: 'asc' } };
export const unitSelect = {
  id: true, unitNo: true, donationId: true, source: true, sourceNo: true, sourceKey: true, component: true, bloodGroup: true, volumeMl: true, collectedOn: true, expiresAt: true,
  place: true, status: true, blockedAt: true, blockReason: true, clearedAt: true, clearNote: true, holds: openHolds,
};

/** How a unit stands now. That it has expired or is held shows before the status, unless it is gone anyway. */
export function stateOf({ status, blockedAt, holds, expiresAt }) {
  if (LAST[status]) return status;
  if (blockedAt) return 'BLOCKED';
  if (expiresAt <= new Date()) return 'EXPIRED';
  return holds.length ? 'HELD' : status;
}

export const toUnit = ({ collectedOn, sourceKey: _sourceKey, ...unit }) => ({ ...unit, collectedOn: fromDateColumn(collectedOn), state: stateOf(unit) });

export const sayUnit = ({ unitNo, component, bloodGroup }) => `Unit ${unitNo} (${COMPONENT_NAMES[component]}, ${bloodGroup})`;

/** The same within a sentence. */
export const sayTheUnit = (unit) => sayUnit(unit).replace('Unit', 'unit');

/** Refuse a unit nobody may be given: blocked, expired or held. Why stands on its page; the ward may read this too, and it can be about the donor. */
export function assertUsable(unit) {
  if (unit.blockedAt) throw ApiError.conflict(`${sayUnit(unit)} is blocked for good.`, { code: 'BLOCKED' });
  if (unit.expiresAt <= new Date()) throw ApiError.conflict(`${sayUnit(unit)} has expired.`, { code: 'EXPIRED' });
  if (unit.holds.length) throw ApiError.conflict(`${sayUnit(unit)} is held back by the laboratory.`, { code: 'HELD' });
}

const notFound = () => ApiError.notFound('Unit not found');

export async function findUnit(tx, hospitalId, id, select = unitSelect) {
  const unit = isId(id) ? await tx.bloodUnit.findFirst({ where: { id, hospitalId }, select }) : null;
  if (!unit) throw notFound();
  return unit;
}

// -----------------------------------------------------------------------------
// Coming in
// -----------------------------------------------------------------------------

/** When a unit expires: the day and time on its label, or worked out from the days the hospital has set. */
function readExpiry(body, collectedOn, { shelfLifeDays }, component) {
  const longest = collectedOn && shelfLifeDays ? moveDay(collectedOn, shelfLifeDays) : null;
  const day = body.expiresOn ? readDay(body.expiresOn, 'The day it expires') : longest;
  if (!day) throw ApiError.badRequest(`Enter the day it expires. The hospital has not set how long ${COMPONENT_NAMES[component]} keeps.`, { code: 'NO_EXPIRY' });
  const minute = body.expiresTime ? toMinutes(body.expiresTime) : DAY_END;
  if (minute === null) throw ApiError.badRequest('The time it expires must be like 14:30');
  const expiresAt = atMinute(day, minute);
  if (expiresAt <= new Date()) throw ApiError.badRequest('This unit has already expired', { code: 'EXPIRED' });
  if (collectedOn && day < collectedOn) throw ApiError.badRequest("It can't expire before it was collected");
  if (day > moveDay(localDay(), LONGEST_DAYS)) throw ApiError.badRequest('Check the year it expires', { code: 'CHECK_YEAR' });
  return { expiresAt, longest, day };
}

const readUnit = (body) => ({
  component: readChoice(body.component, Object.values(BloodComponent), 'Choose a component'),
  volumeMl: readWholeNumber(body.volumeMl, 'Volume (ml)', { min: 1, max: 1000 }),
  place: readText(body, 'place', 'Where it is kept', { maxLength: 120 }),
});

/** Whoever takes the next number waits here. Look for a request key after this and before counting up, so that no number is skipped. */
export const lockHospital = (tx, hospitalId) => tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;

/** The hospital's next unit numbers. It locks the hospital's row, so call it before locking anything else but a bag's number. */
export async function nextUnitNos(tx, hospitalId, count) {
  const { lastBloodUnitNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastBloodUnitNo: { increment: count } }, select: { lastBloodUnitNo: true } });
  return lastBloodUnitNo - count + 1;
}

/** What was typed when a unit came in, to hold a form sent again against: the unit's own group may have been put right since. */
export const firstGroup = { where: { bloodGroup: { not: null } }, select: { bloodGroup: true }, orderBy: { id: 'asc' }, take: 1 };

/** The group read off at the start is the first of the two measurements. */
const createUnit = (tx, user, data) =>
  tx.bloodUnit.create({ data: { ...data, hospitalId: user.hospitalId, addedById: user.id, tests: { create: { bloodGroup: data.bloodGroup, doneById: user.id, note: 'When it came in' } } }, select: { id: true } });

/** The units made from one donation, to go in with it (bloodDonor.service.js). */
export async function readDonatedUnits(user, body, donatedOn) {
  const list = Array.isArray(body.units) ? body.units : [];
  if (!list.length || list.length > 5) throw ApiError.badRequest('Enter one to five units');
  const bloodGroup = readChoice(body.bloodGroup, BLOOD_GROUPS, 'Choose the blood group');
  const settings = await readComponentSettings(user.hospitalId);
  return list.map((raw) => {
    const item = raw && typeof raw === 'object' ? raw : {};
    const unit = readUnit(item);
    const { expiresAt, longest, day } = readExpiry(item, donatedOn, settings.get(unit.component), unit.component);
    if (longest && day > longest) throw ApiError.badRequest(`${COMPONENT_NAMES[unit.component]} keeps until ${longest} at the longest here`.replace(/^./, (first) => first.toUpperCase()), { code: 'KEEPS_TOO_LONG' });
    return { ...unit, bloodGroup, expiresAt, collectedOn: toDateColumn(donatedOn) };
  });
}

export async function createDonatedUnits(tx, user, donationId, units, firstNo) {
  for (const [index, unit] of units.entries()) await createUnit(tx, user, { ...unit, donationId, unitNo: firstNo + index });
}

/** Without signs, spaces and capitals: "RC 200" is "RC-200". Only signs are left as they are. */
const bare = (text) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '') || text.toLowerCase();
const sourceKeyOf = ({ source, sourceNo }) => `${bare(source)}|${bare(sourceNo)}`.slice(0, 255);

/** A bag coming in and a finding about the same number take turns. Before every other lock; nothing to lock for blood given here. */
async function lockNumber(tx, hospitalId, sourceKey) {
  if (sourceKey) await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(${hospitalId}::int, hashtext(${sourceKey}))`;
}
export async function lockSource(tx, hospitalId, id) {
  await lockNumber(tx, hospitalId, (await findUnit(tx, hospitalId, id, { sourceKey: true })).sourceKey);
}

/** What was found about a donation counts for a bag of it that comes in later. Answers what became of the bag. */
async function followSisters(tx, user, unit) {
  const sisters = await tx.bloodUnit.findMany({
    where: { hospitalId: user.hospitalId, ...sameBlood(unit) },
    select: { unitNo: true, blockedAt: true, blockReason: true, transfusion: { select: { reaction: { select: { id: true, lookedAtAt: true } } } } },
    orderBy: { id: 'asc' },
  });
  const blocked = sisters.find((sister) => sister.blockedAt);
  if (blocked) {
    await blockUnits(tx, user, [{ id: unit.id, status: 'TESTING', blockedAt: null }], blocked.blockReason);
    return 'Unit added. It is blocked for good, like what came before from the same donation';
  }
  const reacted = sisters.filter(({ transfusion }) => transfusion?.reaction && !transfusion.reaction.lookedAtAt);
  await tx.bloodHold.createMany({ data: reacted.map(({ unitNo, transfusion }) => ({ unitId: unit.id, reactionId: transfusion.reaction.id, setById: user.id, reason: sayReaction(unitNo) })) });
  return reacted.length ? 'Unit added. It is held back: a patient reacted to blood of the same donation' : null;
}

export const sayReaction = (unitNo) => `A patient reacted to unit ${unitNo}, with the same blood in it`;

/** The blood banks units came from so far, to choose from: one way of writing each. */
export async function listSources(hospitalId) {
  const rows = await prisma.bloodUnit.groupBy({ by: ['source'], where: { hospitalId, source: { not: null } }, _count: { _all: true }, orderBy: { _count: { source: 'desc' } }, take: 200 });
  return [...new Map(rows.toReversed().map(({ source }) => [bare(source), source])).values()].toReversed();
}

/** A unit from another blood bank, with its number there. The same one is never written down twice. */
export async function receiveUnit(user, body) {
  const { hospitalId } = user;
  const unit = readUnit(body);
  const collectedOn = readPastDay(body, 'collectedOn', 'The day it was collected');
  const settings = (await readComponentSettings(hospitalId)).get(unit.component);
  const { expiresAt, day } = readExpiry(body, collectedOn, settings, unit.component);
  // It was collected today at the latest. A year typed wrong would keep it on the shelf for good.
  const latest = settings.shelfLifeDays && moveDay(collectedOn ?? localDay(), settings.shelfLifeDays);
  if (latest && day > latest && !saidAnyway(body, 'KEEPS_TOO_LONG')) {
    throw ApiError.conflict(`${COMPONENT_NAMES[unit.component]} keeps ${settings.shelfLifeDays} days here, so until ${latest} at the longest. Look at the date on the bag again.`.replace(/^./, (first) => first.toUpperCase()), { code: 'KEEPS_TOO_LONG' });
  }
  const data = {
    ...unit,
    source: readText(body, 'source', 'Where it comes from', { maxLength: 160, required: true }),
    sourceNo: readText(body, 'sourceNo', 'Its number there', { maxLength: 60, required: true }).toUpperCase(),
    bloodGroup: readChoice(body.bloodGroup, BLOOD_GROUPS, 'Choose the blood group'),
    collectedOn: collectedOn && toDateColumn(collectedOn),
    expiresAt,
    requestKey: readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true }),
  };
  data.sourceKey = sourceKeyOf(data);
  return prisma.$transaction(async (tx) => {
    await lockNumber(tx, hospitalId, data.sourceKey);
    await lockHospital(tx, hospitalId);
    const sent = await tx.bloodUnit.findFirst({
      where: { hospitalId, requestKey: data.requestKey },
      select: { id: true, unitNo: true, component: true, volumeMl: true, expiresAt: true, sourceKey: true, tests: firstGroup },
    });
    if (sent) {
      const { component, sourceKey, volumeMl, bloodGroup } = data;
      assertSame({ ...sent, bloodGroup: sent.tests[0]?.bloodGroup }, { component, sourceKey, volumeMl, expiresAt, bloodGroup }, `as unit ${sent.unitNo}`);
      return { id: sent.id };
    }
    const known = await tx.bloodUnit.findFirst({ where: { hospitalId, component: data.component, sourceKey: data.sourceKey }, select: { unitNo: true } });
    if (known) throw ApiError.conflict(`This unit is already here, as unit ${known.unitNo}.`, { code: 'UNIT_EXISTS' });
    // What is found in one bag stops the others of its donation, so a bank must not go by two names.
    const alike = await tx.bloodUnit.findFirst({ where: { hospitalId, sourceKey: { endsWith: `|${bare(data.sourceNo)}`, not: data.sourceKey } }, select: { unitNo: true, source: true } });
    if (alike && !saidAnyway(body, 'SAME_NUMBER')) {
      throw ApiError.conflict(`Unit ${alike.unitNo} has the same number and came from “${alike.source}”. If that is the same blood bank, write its name like that.`, { code: 'SAME_NUMBER' });
    }
    const unitNo = await nextUnitNos(tx, hospitalId, 1);
    const { id } = await createUnit(tx, user, { ...data, unitNo });
    return { id, message: await followSisters(tx, user, { ...data, id, donationId: null }) };
  });
}

// -----------------------------------------------------------------------------
// Tests
// -----------------------------------------------------------------------------

/** What a unit still needs: the tests on today's list without a result, and whether its group was measured twice alike. */
export async function readProgress(db, hospitalId, unitId) {
  const [list, results] = await Promise.all([
    db.bloodScreeningTest.findMany({ where: { hospitalId, isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    db.bloodUnitTest.findMany({ where: { unitId }, select: { testId: true, isReactive: true, bloodGroup: true }, orderBy: { id: 'desc' } }),
  ]);
  const groups = results.filter((result) => result.bloodGroup).map((result) => result.bloodGroup);
  return {
    hasList: list.length > 0,
    missing: list.filter((test) => !results.some((result) => result.testId === test.id && result.isReactive === false)),
    isGroupConfirmed: groups.length > 1 && groups[0] === groups[1],
    lastGroup: groups[0] ?? null,
  };
}

/** Everything else with the same blood in it: of the same donation, or with the same number from the same bank. */
export const sameBlood = ({ id, donationId, sourceKey }) => ({ id: { not: id }, ...(donationId ? { donationId } : { donationId: null, sourceKey }) });

/** What the same donor gave at other times, and is not gone yet. */
const fromSameDonor = ({ donationId }, donorId) => ({ donation: { donorId }, donationId: { not: donationId }, blockedAt: null, status: { notIn: ['USED', 'DISCARDED'] } });

/**
 * Lock a unit together with all that has the same blood in it, and read them again:
 * `[unit, ...others]`. With `donorId` all else the donor gave is locked as well.
 */
export async function lockWithSisters(tx, hospitalId, id, donorId = null) {
  const unit = await findUnit(tx, hospitalId, id);
  const sisters = await tx.bloodUnit.findMany({ where: { hospitalId, ...sameBlood(unit) }, select: { id: true } });
  const others = donorId ? await tx.bloodUnit.findMany({ where: fromSameDonor(unit, donorId), select: { id: true } }) : [];
  const ids = [id, ...sisters.map((sister) => sister.id)];
  await lockUnits(tx, hospitalId, [...ids, ...others.map((other) => other.id)]);
  const units = await tx.bloodUnit.findMany({ where: { id: { in: ids } }, select: unitSelect, orderBy: { id: 'asc' } });
  return [units.find((item) => item.id === id), ...units.filter((item) => item.id !== id)];
}

const canBeCleared = (progress) => progress.hasList && !progress.missing.length && progress.isGroupConfirmed;
const clearIt = (tx, user, id, clearNote = null) =>
  tx.bloodUnit.updateMany({ where: { id, status: 'TESTING', blockedAt: null }, data: { status: 'AVAILABLE', clearedAt: new Date(), clearedById: user.id, clearNote } });

async function clearIfDone(tx, user, unit) {
  if (unit.status === 'TESTING' && canBeCleared(await readProgress(tx, user.hospitalId, unit.id))) await clearIt(tx, user, unit.id);
}

/** Whoever has to know what became of a unit: the doctor who asked for it and the one of the stay, and whoever hung it up while it runs. */
export async function peopleOf(db, unitIds) {
  const matches = await db.bloodMatch.findMany({
    where: { unitId: { in: unitIds }, OR: [{ endedAt: null }, { transfusion: { isNot: null } }] },
    select: {
      unitId: true,
      request: { select: { requestedById: true, admission: { select: { doctorId: true } }, patient: { select: { ...person.select, admissions: { where: { status: 'ADMITTED' }, select: { doctorId: true } } } } } },
      transfusion: { select: { startedById: true, endedAt: true } },
    },
  });
  return matches.map(({ request: { requestedById, admission, patient }, transfusion, unitId }) => ({
    unitId,
    patient,
    state: transfusion ? (transfusion.endedAt ? 'GIVEN' : 'RUNNING') : 'WAITING',
    doctors: [requestedById, admission?.doctorId, ...patient.admissions.map((stay) => stay.doctorId)].filter(Boolean),
    nurseId: transfusion && !transfusion.endedAt ? transfusion.startedById : null,
  }));
}

/**
 * Block locked units for good. One that is out or already given keeps its status, so that
 * it is still brought back or followed up; one kept for a patient is taken from them.
 */
export async function blockUnits(tx, user, units, reason) {
  const now = new Date();
  for (const { id, status, blockedAt } of units) {
    if (status === 'DISCARDED' || blockedAt) continue;
    const stays = ['ISSUED', 'USED'].includes(status);
    if (status === 'RESERVED') await tx.bloodMatch.updateMany({ where: { unitId: id, endedAt: null }, data: { endedAt: now, endedById: user.id, endReason: 'The unit was blocked' } });
    await tx.bloodUnit.update({ where: { id }, data: { blockedAt: now, blockReason: reason.slice(0, 255), ...(stays ? {} : { status: 'BLOCKED' }) } });
  }
}

const GOT_IT = { WAITING: 'is to get', RUNNING: 'is being given', GIVEN: 'was given' };

/**
 * Tell the doctors and nurses of patients these units were for: "<patient> was given
 * <unit>. <text>". If none of the doctors works here any more every doctor hears it, as
 * somebody has to see to the patient. Call it after the change is saved.
 */
export async function tellPeople(user, people, units, text) {
  for (const { patient, unitId, state, doctors, nurseId } of people) {
    const unit = units.find((item) => item.id === unitId);
    const hasDoctor = await prisma.user.count({ where: { id: { in: doctors }, isActive: true } });
    await notify(user, {
      to: [...doctors, nurseId],
      roles: hasDoctor ? [] : ['DOCTOR'],
      text: `${patient.name}, patient ${patient.patientNo}, ${GOT_IT[state]} ${sayTheUnit(unit)}. ${typeof text === 'string' ? text : text[state]}`,
      page: 'PATIENT_BLOOD',
      targetId: patient.id,
      isUrgent: true,
    });
  }
}
const NOT_SAFE = {
  WAITING: 'It is not safe: a test was reactive. It must not be given.',
  RUNNING: 'It is not safe: a test was reactive. Stop it now.',
  GIVEN: 'It was not safe: a test was reactive. See to the patient.',
};

/** Screening results: `{ results: [{ testId, isReactive }], note, wholeDonation }`. */
export async function addResults(user, id, body) {
  const { hospitalId } = user;
  const note = readText(body, 'note', 'Note', { maxLength: 255 });
  const results = (Array.isArray(body.results) ? body.results : []).map((result) => ({
    testId: readId(result?.testId, 'Choose a test'),
    isReactive: readFlag(result.isReactive, 'Whether it is reactive'),
  }));
  if (!results.length) throw ApiError.badRequest('Enter at least one result');
  const testIds = results.map((result) => result.testId);
  if (new Set(testIds).size !== testIds.length) throw ApiError.badRequest('Enter one result for each test');
  const tests = await prisma.bloodScreeningTest.findMany({ where: { hospitalId, id: { in: testIds } }, select: { id: true, name: true } });
  if (tests.length !== testIds.length) throw ApiError.badRequest('A test is not on the list. Choose again.');
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64 });
  const reactive = tests.filter((test) => results.some((result) => result.testId === test.id && result.isReactive)).map((test) => test.name);

  const told = await prisma.$transaction(async (tx) => {
    const given = reactive.length ? await tx.bloodUnit.findFirst({ where: { id, hospitalId }, select: { donation: { select: { donorId: true } } } }) : null;
    const donorId = given?.donation?.donorId ?? null;
    if (reactive.length) await lockSource(tx, hospitalId, id);
    // A donation written down at this moment waits, and is then refused (bloodDonor.service.js).
    if (donorId) await tx.$queryRaw`SELECT id FROM blood_donors WHERE id = ${donorId} FOR NO KEY UPDATE`;
    const [unit, ...sisters] = await lockWithSisters(tx, hospitalId, id, donorId);
    const sent = requestKey ? await tx.bloodUnitTest.findMany({ where: { unitId: id, requestKey, testId: { not: null } }, select: { testId: true, isReactive: true } }) : [];
    if (sent.length) {
      const say = (list) => JSON.stringify(list.map((result) => [result.testId, result.isReactive]).sort(([a], [b]) => a - b));
      assertSame({ results: say(sent) }, { results: say(results) }, 'with other results');
      return null;
    }
    if (unit.status === 'DISCARDED') throw ApiError.conflict('This unit was thrown away.', { code: 'DISCARDED' });
    const alike = body.wholeDonation === true ? sisters.filter((sister) => sister.status === 'TESTING') : [];
    for (const target of [unit, ...alike]) {
      await tx.bloodUnitTest.createMany({ data: results.map((result) => ({ ...result, note, requestKey, unitId: target.id, doneById: user.id })) });
    }
    if (!reactive.length) {
      for (const target of [unit, ...alike]) await clearIfDone(tx, user, target);
      return null;
    }
    // It is the same blood in all of them, whichever unit it was found in.
    const units = [unit, ...sisters];
    const people = await peopleOf(tx, units.map((item) => item.id));
    await blockUnits(tx, user, units, `${reactive.join(', ')} reactive in unit ${unit.unitNo}`);
    return { units, people, held: donorId ? await barAndHold(tx, user, units, donorId) : null };
  });
  if (told) await tellPeople(user, told.people, told.units, NOT_SAFE);
  if (told?.held) await tellPeople(user, told.held.people, told.held.units, 'It is held back by the laboratory and must not be given now.');
}

/** The donor gives no more, and what they gave at other times waits until someone has looked at it. */
async function barAndHold(tx, user, donation, donorId) {
  // One donation is one reason, however many of its bags and tests turn out reactive.
  const reasons = donation.map(({ unitNo }) => `A test of unit ${unitNo} was reactive`);
  const [reason] = reasons;
  if (!(await tx.bloodDonorBar.count({ where: { donorId, endedAt: null, reason: { in: reasons } } }))) await tx.bloodDonorBar.create({ data: { donorId, reason, setById: user.id } });
  const known = { in: reasons.map((text) => `${text}, from the same donor`) };
  const units = await tx.bloodUnit.findMany({ where: { ...fromSameDonor(donation[0], donorId), holds: { none: { endedAt: null, reason: known } } }, select: unitSelect });
  await tx.bloodHold.createMany({ data: units.map((other) => ({ unitId: other.id, reason: `${reason}, from the same donor`, setById: user.id })) });
  return { units, people: await peopleOf(tx, units.map((other) => other.id)) };
}

/** The group measured again: `{ bloodGroup, note, wholeDonation }`. Two alike in a row confirm it. */
export async function confirmGroup(user, id, body) {
  const { hospitalId } = user;
  const bloodGroup = readChoice(body.bloodGroup, BLOOD_GROUPS, 'Choose the blood group');
  const note = readText(body, 'note', 'Note', { maxLength: 255 });
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64 });
  return prisma.$transaction(async (tx) => {
    const [unit, ...sisters] = await lockWithSisters(tx, hospitalId, id);
    const measured = { where: { unitId: id, bloodGroup: { not: null } }, select: { id: true, bloodGroup: true }, orderBy: { id: 'desc' } };
    const sent = requestKey ? await tx.bloodUnitTest.findFirst({ ...measured, where: { ...measured.where, requestKey } }) : null;
    if (sent) {
      // One measurement stays one. The warning is said again: the first answer may never have come.
      assertSame(sent, { bloodGroup }, `as ${sent.bloodGroup}`);
      const before = await tx.bloodUnitTest.findFirst({ ...measured, where: { ...measured.where, id: { lt: sent.id } } });
      return { isDifferent: before?.bloodGroup !== bloodGroup };
    }
    if (LAST[unit.status] || unit.blockedAt) throw ApiError.conflict('This unit is no longer being tested.', { code: 'NOT_TESTING' });
    const alike = body.wholeDonation === true ? sisters.filter((sister) => sister.status === 'TESTING' && !sister.blockedAt) : [];
    let isDifferent = false;
    for (const target of [unit, ...alike]) {
      const { lastGroup } = await readProgress(tx, hospitalId, target.id);
      await tx.bloodUnitTest.create({ data: { unitId: target.id, bloodGroup, note, requestKey, doneById: user.id } });
      if (lastGroup !== bloodGroup) isDifferent = true;
      if (target.clearedAt) {
        // It was cleared as another group: nobody may have it until someone knows which is right.
        if (target.bloodGroup !== bloodGroup) await tx.bloodHold.create({ data: { unitId: target.id, reason: `Its group was measured again as ${bloodGroup}`, setById: user.id } });
      } else {
        if (target.bloodGroup !== bloodGroup) await tx.bloodUnit.update({ where: { id: target.id }, data: { bloodGroup } });
        await clearIfDone(tx, user, target);
      }
    }
    return { isDifferent };
  });
}

/**
 * Without a list of tests nobody can say by the results that a unit is safe: then a person
 * says so with their name, and on what grounds. With a list, only the results count.
 */
export async function clearUnit(user, id, body) {
  const { hospitalId } = user;
  await prisma.$transaction(async (tx) => {
    await lockUnits(tx, hospitalId, [id]);
    const unit = await findUnit(tx, hospitalId, id);
    if (unit.status !== 'TESTING') throw ApiError.conflict('This unit is no longer being tested.', { code: 'NOT_TESTING' });
    assertUsable(unit);
    const progress = await readProgress(tx, hospitalId, id);
    if (!progress.isGroupConfirmed) throw ApiError.conflict('The group has to be measured a second time first, with the same result.', { code: 'GROUP_NOT_CONFIRMED' });
    if (progress.hasList) {
      if (progress.missing.length) throw ApiError.conflict(`These results are missing: ${progress.missing.map((test) => test.name).join(', ')}.`, { code: 'TESTS_MISSING' });
      return clearIt(tx, user, id);
    }
    if (body.isSafe !== true) throw ApiError.badRequest('Say that you vouch for this unit', { code: 'NOT_CONFIRMED' });
    return clearIt(tx, user, id, readText(body, 'statement', 'Why it is safe', { maxLength: 500, required: true }));
  });
}

// -----------------------------------------------------------------------------
// Holding back, bringing back, throwing away
// -----------------------------------------------------------------------------

/** One change of a locked unit. `change(tx, unit)` */
async function changeUnit(user, id, change) {
  return prisma.$transaction(async (tx) => {
    await lockUnits(tx, user.hospitalId, [id]);
    return change(tx, await findUnit(tx, user.hospitalId, id));
  });
}

export async function holdUnit(user, id, body) {
  const reason = readText(body, 'reason', 'Why', { maxLength: 255, required: true });
  await changeUnit(user, id, async (tx, { status }) => {
    if (LAST[status]) throw ApiError.conflict('This unit is no longer here.', { code: 'GONE' });
    if (await tx.bloodHold.count({ where: { unitId: id, reason, endedAt: null } })) return; // sent twice
    await tx.bloodHold.create({ data: { unitId: id, reason, setById: user.id } });
  });
}

/** Let it go again. What waits for a reaction is let go with that (transfusion.service.js). */
export async function endHold(user, id, holdId, body) {
  const endNote = readText(body, 'note', 'What was found', { maxLength: 500, required: true });
  await changeUnit(user, id, async (tx) => {
    const hold = await tx.bloodHold.findFirst({ where: { id: holdId, unitId: id, endedAt: null }, select: { reactionId: true } });
    if (!hold) throw ApiError.notFound('This was not found, or is already ended');
    if (hold.reactionId) throw ApiError.conflict('Write down first what the reaction came from.', { code: 'REACTION_OPEN' });
    await tx.bloodHold.update({ where: { id: holdId }, data: { endedAt: new Date(), endedById: user.id, endNote } });
  });
}

/** A unit that came back unused goes on the shelf only if someone says how it was kept. */
export async function putBack(user, id, body) {
  const how = readText(body, 'note', 'How it was kept while it was out', { maxLength: 255, required: true });
  await changeUnit(user, id, async (tx, unit) => {
    if (unit.status !== 'RETURNED') throw ApiError.conflict('This unit has not been brought back.', { code: 'NOT_RETURNED' });
    if (unit.expiresAt <= new Date()) assertUsable(unit);
    if (body.isGood !== true) throw ApiError.badRequest('Say that the unit can be used again', { code: 'NOT_CONFIRMED' });
    await tx.bloodUnit.update({ where: { id }, data: { status: 'AVAILABLE' } });
    // How it was kept is written down with the unit, as a remark that holds nothing back.
    await tx.bloodHold.create({ data: { unitId: id, reason: 'It was brought back', setById: user.id, endedAt: new Date(), endedById: user.id, endNote: how } });
  });
}

export async function moveUnit(user, id, body) {
  const place = readText(body, 'place', 'Where it is kept', { maxLength: 120, required: true });
  await changeUnit(user, id, (tx, { status }) => {
    if (LAST[status]) throw ApiError.conflict('This unit is no longer here.', { code: 'GONE' });
    return tx.bloodUnit.update({ where: { id }, data: { place } });
  });
}

export async function discardUnit(user, id, body) {
  const closeReason = readText(body, 'reason', 'Why', { maxLength: 255, required: true });
  const people = await changeUnit(user, id, async (tx, unit) => {
    if (LAST[unit.status]) throw ApiError.conflict('This unit is no longer here.', { code: 'GONE' });
    if (unit.status === 'ISSUED') throw ApiError.conflict('This unit is given out. Write down first that it was brought back.', { code: 'ISSUED' });
    const waiting = unit.status === 'RESERVED' ? await peopleOf(tx, [id]) : [];
    const now = new Date();
    await tx.bloodMatch.updateMany({ where: { unitId: id, endedAt: null }, data: { endedAt: now, endedById: user.id, endReason: 'The unit was thrown away' } });
    await tx.bloodUnit.update({ where: { id }, data: { status: 'DISCARDED', closedAt: now, closedById: user.id, closeReason } });
    return { units: [unit], people: waiting };
  });
  await tellPeople(user, people.people, people.units, 'It was thrown away, and the patient needs another one.');
}

// -----------------------------------------------------------------------------
// Looking
// -----------------------------------------------------------------------------

const IN_STOCK = { status: { notIn: ['USED', 'DISCARDED'] } };

/** The unit shelves, as lists: each unit is on exactly one, by its state. */
function listsAt(now) {
  const good = { blockedAt: null, expiresAt: { gt: now }, holds: { none: { endedAt: null } } };
  return {
    TESTING: { ...good, status: 'TESTING' },
    AVAILABLE: { ...good, status: 'AVAILABLE' },
    KEPT: { ...good, status: { in: ['RESERVED', 'ISSUED'] } },
    RETURNED: { ...good, status: 'RETURNED' },
    STOPPED: { ...IN_STOCK, OR: [{ blockedAt: { not: null } }, { holds: { some: { endedAt: null } } }] },
    EXPIRED: { ...IN_STOCK, blockedAt: null, holds: { none: { endedAt: null } }, expiresAt: { lte: now } },
    USED: { status: 'USED' },
    DISCARDED: { status: 'DISCARDED' },
  };
}

/** `?list=&component=&group=&search=`; `search` is a number of ours or of the other bank. */
export async function listUnits(hospitalId, query) {
  const lists = listsAt(new Date());
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 60) : '';
  const number = Number(search);
  // Looking for a number means that unit, wherever it stands.
  const list = Object.hasOwn(lists, query.list ?? '') ? query.list : 'AVAILABLE';
  const narrowed = {
    hospitalId,
    ...(Object.hasOwn(BloodComponent, query.component ?? '') ? { component: query.component } : {}),
    ...(BLOOD_GROUPS.includes(query.group) ? { bloodGroup: query.group } : {}),
    ...(search ? { AND: [{ OR: [{ sourceNo: { contains: search, mode: 'insensitive' } }, ...(isId(number) ? [{ unitNo: number }] : [])] }] } : {}),
  };
  const where = search ? narrowed : { AND: [narrowed, lists[list]] };
  const isGone = ['USED', 'DISCARDED'].includes(list);
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.bloodUnit.count({ where }),
      find: (range) => prisma.bloodUnit.findMany({ where, ...range, select: unitSelect, orderBy: isGone || search ? { id: 'desc' } : [{ expiresAt: 'asc' }, { id: 'asc' }] }),
    }),
    ...Object.values(lists).map((of) => prisma.bloodUnit.count({ where: { AND: [narrowed, of] } })),
  ]);
  return { ...page, list, rows: page.rows.map(toUnit), counts: Object.fromEntries(Object.keys(lists).map((key, i) => [key, counts[i]])) };
}

/** What there is of each component and group: numbers only, for everyone who works with blood. */
export async function getStock(hospitalId) {
  const now = new Date();
  const [settings, units] = await Promise.all([
    readComponentSettings(hospitalId),
    prisma.bloodUnit.findMany({ where: { hospitalId, ...IN_STOCK }, select: { component: true, bloodGroup: true, status: true, blockedAt: true, expiresAt: true, holds: openHolds } }),
  ]);
  const states = units.map((unit) => ({ ...unit, state: stateOf(unit) }));
  const count = (test) => states.filter(test).length;
  return {
    components: [...settings].map(([component, { minimums, warnDays }]) => {
      const soonBy = warnDays ? atMinute(moveDay(localDay(now), warnDays), DAY_END) : null;
      return {
        component,
        groups: BLOOD_GROUPS.map((group) => {
          const free = states.filter((unit) => unit.component === component && unit.bloodGroup === group && unit.state === 'AVAILABLE');
          const minimum = minimums[group] ?? null;
          return { group, free: free.length, soon: soonBy ? free.filter((unit) => unit.expiresAt <= soonBy).length : 0, minimum, isLow: minimum !== null && free.length < minimum };
        }),
      };
    }),
    testing: count((unit) => unit.state === 'TESTING'),
    kept: count((unit) => ['RESERVED', 'ISSUED'].includes(unit.state)),
    stopped: count((unit) => ['HELD', 'BLOCKED'].includes(unit.state)),
    expired: count((unit) => unit.state === 'EXPIRED'),
    returned: count((unit) => unit.state === 'RETURNED'),
  };
}

/** One unit from the donor to the patient: for the laboratory only. */
export async function getUnit(hospitalId, id) {
  const row = await findUnit(prisma, hospitalId, id, {
    ...unitSelect,
    createdAt: true, closedAt: true, closeReason: true, addedBy: by, clearedBy: by, closedBy: by,
    donation: { select: { donatedOn: true, donor: { select: { id: true, donorNo: true, name: true } } } },
    tests: { select: { id: true, testId: true, isReactive: true, bloodGroup: true, note: true, createdAt: true, doneBy: by, test: { select: { name: true } } }, orderBy: { id: 'desc' } },
    holds: { select: { id: true, reason: true, reactionId: true, createdAt: true, endedAt: true, endNote: true, setBy: by, endedBy: by }, orderBy: { id: 'desc' } },
    matches: {
      select: {
        id: true, result: true, warning: true, note: true, createdAt: true, issuedAt: true, issuedTo: true, endedAt: true, endReason: true, matchedBy: by, issuedBy: by, endedBy: by,
        request: { select: { id: true, patient: person } },
        transfusion: { select: { id: true, startedAt: true, endedAt: true, reaction: { select: { id: true, signs: true, done: true, createdAt: true, finding: true, lookedAtAt: true, reportedBy: by } } } },
      },
      orderBy: { id: 'desc' },
    },
  });
  const { tests, holds, matches, donation, addedBy, clearedBy, closedBy, ...unit } = row;
  const [progress, sisters] = await Promise.all([
    readProgress(prisma, hospitalId, id),
    prisma.bloodUnit.findMany({ where: { hospitalId, ...sameBlood(unit) }, select: unitSelect, orderBy: { id: 'asc' } }),
  ]);
  return {
    ...toUnit({ ...unit, holds: holds.filter((hold) => !hold.endedAt) }),
    progress,
    donation: donation && { ...donation, donatedOn: fromDateColumn(donation.donatedOn) },
    addedBy: addedBy.name,
    clearedBy: clearedBy?.name ?? null,
    closedBy: closedBy?.name ?? null,
    tests: tests.map(({ test, doneBy, ...result }) => ({ ...result, name: test?.name ?? null, doneBy: doneBy.name })),
    allHolds: holds.map(({ setBy, endedBy, ...hold }) => ({ ...hold, setBy: setBy.name, endedBy: endedBy?.name ?? null })),
    matches: matches.map(({ matchedBy, issuedBy, endedBy, request, transfusion, ...match }) => ({
      ...match,
      matchedBy: matchedBy.name,
      issuedBy: issuedBy?.name ?? null,
      endedBy: endedBy?.name ?? null,
      requestId: request.id,
      patient: request.patient,
      transfusion: transfusion && { ...transfusion, reaction: transfusion.reaction && { ...transfusion.reaction, reportedBy: transfusion.reaction.reportedBy.name } },
    })),
    sisters: sisters.map(toUnit),
  };
}
