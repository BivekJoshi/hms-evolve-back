import { BabyNoteKind, BabyPosition, BirthWay, Gender, PregnancyEnd, Waters } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import { dueFrom, startOf } from '../../utils/pregnancy.js';
import { readChoice, readComingDay, readFlag, readMoment, readPastDay, readDay, readText, readWholeNumber, saidAnyway } from '../../utils/readBody.js';
import { toPhone } from '../../utils/search.js';
import { assertSameAgain, isSame } from '../../utils/sentTwice.js';
import { writePatient } from './patient.service.js';
import { findRecord, NEWBORN_DAYS, newbornSince } from './patientAccess.service.js';
import { writeInPlace } from './patientPlace.service.js';
import { isBlank, readDecimal, readReadings } from './vitals.service.js';

/**
 * Following a pregnancy: its dates, check-ups, labour, the birth, and how the babies do
 * afterwards. Nothing is changed once it is written. Facts are written anew, a wrong
 * check-up or labour reading is crossed out, and a wrong birth is cancelled with the
 * right one in its place.
 */

/** Limits that catch a slip of the finger, not unusual mothers and babies. */
const LONGEST = 330; // days a pregnancy that is still going on can have begun ago
const HEARTBEAT = { min: 40, max: 250 };
const LIMITS = {
  dilatation: ['The opening (cm)', { min: 0, max: 10 }],
  contractions: ['Contractions in 10 minutes', { min: 0, max: 10 }],
  contractionSeconds: ['How long a contraction lasts', { min: 1, max: 600 }],
  heartbeat: ['The baby’s heartbeat', HEARTBEAT],
  heartbeat2: ['The second baby’s heartbeat', HEARTBEAT],
  weight: ['The baby’s weight (g)', { min: 200, max: 8000 }],
  apgar1: ['Apgar after 1 minute', { min: 0, max: 10 }],
  apgar5: ['Apgar after 5 minutes', { min: 0, max: 10 }],
  apgar10: ['Apgar after 10 minutes', { min: 0, max: 10 }],
  pregnanciesBefore: ['Pregnancies before', { min: 0, max: 30 }],
  birthsBefore: ['Births before', { min: 0, max: 30 }],
  livingChildren: ['Living children', { min: 0, max: 30 }],
};
const MOST_BABIES = 6;

const readNumber = (body, field) => (isBlank(body[field]) ? null : readWholeNumber(body[field], ...LIMITS[field]));
const readNumbers = (body, fields) => Object.fromEntries(fields.map((field) => [field, readNumber(body, field)]));
const readSize = (body, field, label, limits) => (isBlank(body[field]) ? null : readDecimal(body[field], label, limits));
const readKey = (body) => readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
const readReason = (body) => readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
const asColumn = (day) => day && toDateColumn(day);
const isEmpty = (values) => Object.values(values).every((value) => value === null);

const crossOut = (user, cancelReason) => ({ cancelledAt: new Date(), cancelledById: user.id, cancelReason });
const live = { cancelledAt: null };

/** Bring the dates that lists are made from in line with what is written now. */
async function settle(tx, id) {
  const [facts, check, birth, ending] = await Promise.all([
    tx.pregnancyFacts.findFirst({ where: { pregnancyId: id }, orderBy: { id: 'desc' } }),
    tx.pregnancyCheck.findFirst({ where: { pregnancyId: id, ...live }, orderBy: { id: 'desc' } }),
    tx.birth.findFirst({ where: { pregnancyId: id, ...live } }),
    tx.pregnancyEnding.findFirst({ where: { pregnancyId: id, ...live } }),
  ]);
  const ended = birth ? { endedOn: toDateColumn(localDay(birth.bornAt)), endedAs: 'BIRTH' } : ending && { endedOn: ending.day, endedAs: ending.endedAs };
  const dueOn = dueFrom({ lastPeriodOn: fromDateColumn(facts.lastPeriodOn), scanDueOn: fromDateColumn(facts.scanDueOn) });
  await tx.pregnancy.update({ where: { id }, data: { dueOn: asColumn(dueOn), ...(ended ? { ...ended, nextCheckOn: null } : { endedOn: null, endedAs: null, nextCheckOn: check?.nextOn ?? null }) } });
}

const hasEnded = () => ApiError.conflict('This pregnancy has ended.', { code: 'PREGNANCY_ENDED' });

/** A pregnancy of this patient. Whoever changes it holds the patient's row, so that two people take turns. */
async function findPregnancy(tx, user, patientId, id) {
  const pregnancy = await tx.pregnancy.findFirst({
    where: { id, patientId, hospitalId: user.hospitalId },
    select: { id: true, dueOn: true, endedOn: true, endedAs: true, births: { where: live, select: { id: true, babies: true } } },
  });
  if (!pregnancy) throw ApiError.notFound('Pregnancy not found');
  return { ...pregnancy, dueOn: fromDateColumn(pregnancy.dueOn), birth: pregnancy.births[0] ?? null };
}

const lockPatient = (tx, patientId) => tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;

/**
 * `change(tx, pregnancy)`, also for a mother who has died: her baby's birth is still
 * written down. `mustBeOpen` refuses one that has ended.
 */
async function withPregnancy(user, patientId, id, change, { mustBeOpen = true } = {}) {
  await findRecord(user, patientId);
  await prisma.$transaction(async (tx) => {
    await lockPatient(tx, patientId);
    const pregnancy = await findPregnancy(tx, user, patientId, id);
    if (mustBeOpen && pregnancy.endedOn) throw hasEnded();
    await change(tx, pregnancy);
    await settle(tx, id);
  });
}

// The pregnancy and its dates

function readFacts(body) {
  const today = localDay();
  const facts = {
    lastPeriodOn: readPastDay(body, 'lastPeriodOn', 'The last period'),
    scanDueOn: body.scanDueOn ? readDay(body.scanDueOn, 'The day the baby is due by the scan') : null,
    scanOn: readPastDay(body, 'scanOn', 'The day of the scan'),
  };
  if (facts.scanOn && !facts.scanDueOn) throw ApiError.badRequest('Enter the day the baby is due by the scan');
  const dueOn = dueFrom(facts);
  if (!dueOn && body.datesUnknown !== true) throw ApiError.badRequest('Enter the last period or the day from a scan, or say that nobody knows');
  if (facts.lastPeriodOn && facts.lastPeriodOn < moveDay(today, -LONGEST)) throw ApiError.badRequest('Check the last period: it is too long ago');
  if (dueOn && startOf(dueOn) < moveDay(today, -LONGEST)) throw ApiError.badRequest('Check the day from the scan: it is too long ago');
  if (dueOn && startOf(dueOn) > today) throw ApiError.badRequest('Check the day from the scan: the pregnancy would not have begun yet');
  return {
    ...Object.fromEntries(Object.entries(facts).map(([field, day]) => [field, asColumn(day)])),
    babies: isBlank(body.babies) ? 1 : readWholeNumber(body.babies, 'How many babies', { min: 1, max: MOST_BABIES }),
    ...readNumbers(body, ['pregnanciesBefore', 'birthsBefore', 'livingChildren']),
    history: readText(body, 'history', 'Earlier pregnancies', { maxLength: 1000 }),
    risks: readText(body, 'risks', 'Risks', { maxLength: 1000 }),
  };
}

export async function startPregnancy(user, patientId, body) {
  const patient = await findRecord(user, patientId);
  if (patient.gender === 'MALE') throw ApiError.conflict('This patient is registered as a man. If that is wrong, the front desk can change it.', { code: 'NOT_A_WOMAN' });
  const facts = readFacts(body);
  const requestKey = readKey(body);
  const { hospitalId } = user;
  await writeInPlace(user, patientId, async (tx) => {
    const sent = await tx.pregnancy.findFirst({ where: { patientId, requestKey }, select: { facts: { orderBy: { id: 'asc' }, take: 1 } } });
    if (sent) return assertSameAgain(sent.facts[0], facts);
    if (await tx.pregnancy.count({ where: { patientId, endedOn: null } })) throw ApiError.conflict('A pregnancy is already being followed.', { code: 'ALREADY_PREGNANT' });
    const { id } = await tx.pregnancy.create({ data: { hospitalId, patientId, requestKey, startedById: user.id }, select: { id: true } });
    await tx.pregnancyFacts.create({ data: { ...facts, hospitalId, pregnancyId: id, writtenById: user.id } });
    await settle(tx, id);
  });
}

/** All of the facts again, with why. What was there before stays to be seen. `factsId`: the ones on the screen, so that nobody writes over newer ones unseen. */
export async function rewriteFacts(user, patientId, id, body) {
  const facts = readFacts(body);
  const reason = readReason(body);
  await withPregnancy(user, patientId, id, async (tx) => {
    const last = await tx.pregnancyFacts.findFirst({ where: { pregnancyId: id }, orderBy: { id: 'desc' } });
    if (body.factsId && Number(body.factsId) !== last.id) {
      if (last.writtenById === user.id && isSame(last, { ...facts, reason })) return; // sent twice
      throw ApiError.conflict('Someone has already changed these dates and history. Look at them again.', { code: 'FACTS_CHANGED' });
    }
    await tx.pregnancyFacts.create({ data: { ...facts, reason, hospitalId: user.hospitalId, pregnancyId: id, writtenById: user.id } });
  });
}

// Check-ups

const READINGS = ['weight', 'systolic', 'diastolic', 'pulse'];

/** Weight, blood pressure and pulse are written with the patient's other readings, once. */
export async function addCheck(user, patientId, id, body) {
  await findRecord(user, patientId);
  const requestKey = readKey(body);
  const readings = READINGS.some((field) => !isBlank(body[field])) ? readReadings(Object.fromEntries(READINGS.map((field) => [field, body[field]]))) : null;
  const found = {
    fundalHeight: readSize(body, 'fundalHeight', 'Height of the womb (cm)', { min: 5, max: 60 }),
    ...readNumbers(body, ['heartbeat', 'heartbeat2']),
    position: body.position ? readChoice(body.position, Object.values(BabyPosition), 'Choose how the baby lies') : null,
    note: readText(body, 'note', 'Note', { maxLength: 1000 }),
  };
  if (!readings && isEmpty(found)) throw ApiError.badRequest('Enter what you found');
  const nextDay = readComingDay(body, 'nextOn', 'The next check-up');
  if (nextDay > moveDay(localDay(), LONGEST)) throw ApiError.badRequest('Check the day of the next check-up: it is too far away');
  const nextOn = asColumn(nextDay);
  const { hospitalId } = user;
  await writeInPlace(user, patientId, async (tx, place) => {
    const pregnancy = await findPregnancy(tx, user, patientId, id);
    const sent = await tx.pregnancyCheck.findFirst({ where: { pregnancyId: id, requestKey }, include: { vitals: true } });
    if (sent) return assertSameAgain({ ...sent, ...sent.vitals, note: sent.note }, { ...found, nextOn, ...Object.fromEntries(READINGS.map((field) => [field, readings?.[field]])) });
    if (pregnancy.endedOn) throw hasEnded();
    const vitals = readings && (await tx.vitalSigns.create({ data: { ...readings, ...place, hospitalId, patientId, recordedById: user.id }, select: { id: true } }));
    await tx.pregnancyCheck.create({ data: { ...found, nextOn, requestKey, hospitalId, pregnancyId: id, vitalsId: vitals?.id ?? null, checkedById: user.id } });
    await settle(tx, id);
  });
}

/** Cross out one line of a pregnancy. The readings of a check-up then no longer count either (readingsThatCount). */
const crossOutLine = (table, missing) => async (user, patientId, id, lineId, body) => {
  const reason = readReason(body);
  await withPregnancy(
    user, patientId, id,
    async (tx) => {
      const { count } = await tx[table].updateMany({ where: { id: lineId, pregnancyId: id, ...live }, data: crossOut(user, reason) });
      if (!count) throw ApiError.notFound(missing);
    },
    { mustBeOpen: false },
  );
};
export const cancelCheck = crossOutLine('pregnancyCheck', 'Check-up not found');
export const cancelLabour = crossOutLine('labourReading', 'Reading not found');

// Labour

const LABOUR_DAYS = 7;

/** What was seen at `takenAt`, or now. Can be written up after the birth, for a time before it. */
export async function addLabour(user, patientId, id, body) {
  const requestKey = readKey(body);
  const now = new Date();
  const takenAt = body.takenAt ? readMoment(body.takenAt, 'When') : now;
  if (takenAt > now) throw ApiError.badRequest("The time can't be in the future");
  if (localDay(takenAt) < moveDay(localDay(), -LABOUR_DAYS)) throw ApiError.badRequest(`Check the time: it is more than ${LABOUR_DAYS} days ago`);
  const vitals = ['systolic', 'diastolic', 'pulse'].some((field) => !isBlank(body[field])) ? readReadings({ systolic: body.systolic, diastolic: body.diastolic, pulse: body.pulse }) : {};
  const seen = {
    ...readNumbers(body, ['dilatation', 'contractions', 'contractionSeconds', 'heartbeat', 'heartbeat2']),
    waters: body.waters ? readChoice(body.waters, Object.values(Waters), 'Choose how the waters are') : null,
    note: readText(body, 'note', 'Note', { maxLength: 500 }),
  };
  if (isEmpty(seen) && !Object.keys(vitals).length) throw ApiError.badRequest('Enter what you saw');
  await withPregnancy(
    user, patientId, id,
    async (tx, pregnancy) => {
      const sent = await tx.labourReading.findFirst({ where: { pregnancyId: id, requestKey } });
      if (sent) return assertSameAgain(sent, { ...seen, ...vitals, ...(body.takenAt && { takenAt }) });
      if (pregnancy.endedOn && !pregnancy.birth) throw hasEnded();
      const lastBorn = Math.max(...(pregnancy.birth?.babies ?? []).map((baby) => baby.bornAt.getTime()));
      if (pregnancy.birth && takenAt.getTime() > lastBorn) throw ApiError.badRequest('This is after the birth. Labour readings are from before it.');
      await tx.labourReading.create({ data: { ...seen, ...vitals, takenAt, requestKey, hospitalId: user.hospitalId, pregnancyId: id, recordedById: user.id } });
    },
    { mustBeOpen: false },
  );
}

// The birth

function readBaby(raw, index, bornAt) {
  const body = raw ?? {};
  const isAlive = readFlag(body.isAlive, `Baby ${index + 1}: alive`);
  return {
    babyNo: index + 1,
    bornAt: body.bornAt ? readMoment(body.bornAt, `When baby ${index + 1} was born`) : bornAt,
    sex: readChoice(body.sex, Object.values(Gender), `Choose the sex of baby ${index + 1}`),
    isAlive,
    ...readNumbers(body, ['weight', 'apgar1', 'apgar5', 'apgar10']),
    length: readSize(body, 'length', 'The baby’s length (cm)', { min: 15, max: 75 }),
    headSize: readSize(body, 'headSize', 'Size of the head (cm)', { min: 10, max: 60 }),
    condition: readText(body, 'condition', 'How the baby is', { maxLength: 500 }),
  };
}

function readBirth(body) {
  const typed = readMoment(body.bornAt, 'The time of birth');
  if (!Array.isArray(body.babies) || !body.babies.length || body.babies.length > MOST_BABIES) throw ApiError.badRequest(`Enter 1 to ${MOST_BABIES} babies`);
  const babies = body.babies.map((baby, index) => readBaby(baby, index, typed));
  const times = babies.map((baby) => baby.bornAt.getTime());
  if (Math.max(...times) > Date.now()) throw ApiError.badRequest("The time of birth can't be in the future");
  return {
    birth: {
      bornAt: new Date(Math.min(...times)),
      way: readChoice(body.way, Object.values(BirthWay), 'Choose how the baby was born'),
      deliveredBy: readText(body, 'deliveredBy', 'Who delivered', { maxLength: 160, required: true }),
      bloodLossMl: isBlank(body.bloodLossMl) ? null : readWholeNumber(body.bloodLossMl, 'Blood lost (ml)', { min: 0, max: 20_000 }),
      complications: readText(body, 'complications', 'Complications', { maxLength: 1000 }),
    },
    babies,
  };
}

function assertPossible({ dueOn }, { bornAt }) {
  const day = localDay(bornAt);
  if (day < moveDay(localDay(), -LONGEST) || (dueOn && day < startOf(dueOn))) throw ApiError.badRequest('Check the time of birth: it is before the pregnancy began');
}

/** The page of a registered baby took its sex and birthday from the birth. Where it still has them, it follows. */
async function correctPage(tx, known, baby) {
  if (await tx.patient.count({ where: { id: baby.patientId, diedAt: { lt: baby.bornAt } } })) {
    throw ApiError.conflict(`Check the time of birth: a death before it is on baby ${baby.babyNo}’s own page.`, { code: 'DIED_BEFORE' });
  }
  const [before, after] = [known, baby].map(({ bornAt }) => toDateColumn(localDay(bornAt)));
  if (known.sex !== baby.sex) await tx.patient.updateMany({ where: { id: baby.patientId, gender: known.sex }, data: { gender: baby.sex } });
  if (before.getTime() !== after.getTime()) await tx.patient.updateMany({ where: { id: baby.patientId, dateOfBirth: before }, data: { dateOfBirth: after } });
}

/** Whether this form was already saved. Refuses one that comes again with other values. */
async function wasSent(tx, pregnancyId, requestKey, { birth, babies }) {
  const sent = await tx.birth.findFirst({ where: { pregnancyId, requestKey }, include: { babies: { orderBy: { babyNo: 'asc' } } } });
  if (!sent) return false;
  assertSameAgain({ ...sent, count: sent.babies.length }, { ...birth, count: babies.length });
  babies.forEach((baby, index) => assertSameAgain(sent.babies[index], baby));
  return true;
}

const createBirth = (tx, user, pregnancyId, requestKey, { birth, babies }) =>
  tx.birth.create({
    data: { ...birth, requestKey, hospitalId: user.hospitalId, pregnancyId, recordedById: user.id, babies: { create: babies.map((baby) => ({ ...baby, hospitalId: user.hospitalId })) } },
  });

/** Write down a birth, which ends the pregnancy. */
export async function recordBirth(user, patientId, id, body) {
  const values = readBirth(body);
  const requestKey = readKey(body);
  await withPregnancy(
    user, patientId, id,
    async (tx, pregnancy) => {
      if (await wasSent(tx, id, requestKey, values)) return;
      if (pregnancy.birth) throw ApiError.conflict('This birth is already written down.', { code: 'ALREADY_BORN' });
      if (pregnancy.endedOn) throw hasEnded();
      assertPossible(pregnancy, values.birth);
      await createBirth(tx, user, id, requestKey, values);
    },
    { mustBeOpen: false },
  );
}

const wasChanged = () => ApiError.conflict('Someone has already changed this birth. Look at it again.', { code: 'BIRTH_CHANGED' });

/** The birth as it should have been written, all of it, and why. Babies keep their number, page and notes. */
export async function correctBirth(user, patientId, id, birthId, body) {
  const values = readBirth(body);
  const reason = readReason(body);
  const requestKey = readKey(body);
  await withPregnancy(
    user, patientId, id,
    async (tx, pregnancy) => {
      const known = await tx.birth.findFirst({ where: { id: birthId, pregnancyId: id }, select: { id: true } });
      if (!known) throw ApiError.notFound('Birth not found');
      if (await wasSent(tx, id, requestKey, values)) return;
      if (pregnancy.birth?.id !== birthId) throw wasChanged();
      assertPossible(pregnancy, values.birth);
      const before = await tx.birth.findFirst({ where: { pregnancyId: id, cancelledAt: { not: null }, correction: null }, select: { cancelledAt: true }, orderBy: { id: 'desc' } });
      const noted = await tx.babyNote.findMany({ where: { pregnancyId: id, ...(before && { createdAt: { gt: before.cancelledAt } }) }, select: { babyNo: true } });
      const babies = values.babies.map((baby) => {
        const { patientId: registered, registeredAt, registeredById } = pregnancy.birth.babies.find((known) => known.babyNo === baby.babyNo) ?? {};
        if (registered && !baby.isAlive) throw ApiError.conflict(`Baby ${baby.babyNo} has a page as a patient, so it was born alive. A death afterwards is written there.`, { code: 'BABY_REGISTERED' });
        return registered ? { ...baby, patientId: registered, registeredAt, registeredById } : baby;
      });
      const left = pregnancy.birth.babies.filter((known) => !babies.some((baby) => baby.babyNo === known.babyNo));
      if (left.some((baby) => baby.patientId || noted.some((note) => note.babyNo === baby.babyNo))) {
        throw ApiError.conflict('A baby with a page of its own or notes can’t be left out.', { code: 'BABY_REGISTERED' });
      }
      await tx.birth.update({ where: { id: birthId }, data: crossOut(user, reason) });
      for (const baby of babies) if (baby.patientId) await correctPage(tx, pregnancy.birth.babies.find((known) => known.babyNo === baby.babyNo), baby);
      await createBirth(tx, user, id, requestKey, { birth: { ...values.birth, correctsId: birthId }, babies });
    },
    { mustBeOpen: false },
  );
}

/**
 * For a birth that never was, such as in the wrong record. The pregnancy goes on. A baby
 * that was registered stays a patient, without this mother (registerBaby ties it to the right one).
 */
export async function cancelBirth(user, patientId, id, birthId, body) {
  const reason = readReason(body);
  await withPregnancy(
    user, patientId, id,
    async (tx, pregnancy) => {
      if (!(await tx.birth.count({ where: { id: birthId, pregnancyId: id } }))) throw ApiError.notFound('Birth not found');
      if (pregnancy.birth?.id !== birthId) throw wasChanged();
      const children = pregnancy.birth.babies.map((baby) => baby.patientId).filter(Boolean);
      if (children.length && !saidAnyway(body, 'BABY_REGISTERED')) {
        throw ApiError.conflict('A baby of this birth has a page as a patient. If only something in it is wrong, correct the birth instead.', { code: 'BABY_REGISTERED' });
      }
      await assertNoOther(tx, patientId, id);
      if (children.length) {
        const { name } = await tx.patient.findUnique({ where: { id: patientId }, select: { name: true } });
        await tx.patientContact.updateMany({ where: { patientId: { in: children }, ...motherAsContact(name), removedAt: null }, data: { removedAt: new Date(), removedById: user.id } });
      }
      await tx.birth.update({ where: { id: birthId }, data: crossOut(user, reason) });
    },
    { mustBeOpen: false },
  );
}

async function assertNoOther(tx, patientId, id) {
  if (await tx.pregnancy.count({ where: { patientId, endedOn: null, id: { not: id } } })) throw ApiError.conflict('Another pregnancy is being followed now, so this one can’t go on.', { code: 'ALREADY_PREGNANT' });
}

// An end without a birth here

export async function endPregnancy(user, patientId, id, body) {
  const endedAs = readChoice(body.endedAs, Object.values(PregnancyEnd), 'Choose how it ended');
  const day = readPastDay(body, 'day', 'The day') ?? localDay();
  const note = readText(body, 'note', 'Note', { maxLength: 1000, required: endedAs === 'MISTAKE' });
  await withPregnancy(user, patientId, id, async (tx, { dueOn }) => {
    if (dueOn && endedAs !== 'MISTAKE' && day < startOf(dueOn)) throw ApiError.badRequest('Check the day: it is before the pregnancy began');
    await tx.pregnancyEnding.create({ data: { endedAs, day: toDateColumn(day), note, hospitalId: user.hospitalId, pregnancyId: id, endedById: user.id } });
  });
}

/** It was ended by mistake, or she came back. `endingId`: the end on the screen, not one written since. */
export async function reopenPregnancy(user, patientId, id, body) {
  const reason = readReason(body);
  await withPregnancy(
    user, patientId, id,
    async (tx, pregnancy) => {
      if (pregnancy.birth) throw ApiError.conflict('The birth is written down. If that is wrong, cancel the birth.', { code: 'ALREADY_BORN' });
      if (!pregnancy.endedOn) throw ApiError.conflict('This pregnancy is still being followed.', { code: 'NOT_ENDED' });
      await assertNoOther(tx, patientId, id);
      if (body.endingId && !(await tx.pregnancyEnding.count({ where: { id: Number(body.endingId) || 0, pregnancyId: id, ...live } }))) {
        throw ApiError.conflict('Someone has written another end since. Look at it again.', { code: 'END_CHANGED' });
      }
      await tx.pregnancyEnding.updateMany({ where: { pregnancyId: id, ...live }, data: crossOut(user, reason) });
    },
    { mustBeOpen: false },
  );
}

// The babies. From the mother's page or, once it has one, the baby's own.

async function findBaby(client, user, patientId, babyId) {
  const baby = await client.baby.findFirst({
    where: { id: babyId, hospitalId: user.hospitalId, OR: [{ patientId }, { birth: { pregnancy: { patientId } } }] },
    select: { id: true, babyNo: true, bornAt: true, sex: true, isAlive: true, patientId: true, birth: { select: { cancelledAt: true, pregnancy: { select: { id: true, patient: { select: { id: true, name: true, phone: true, address: true } } } } } } },
  });
  if (!baby) throw ApiError.notFound('Baby not found');
  if (baby.birth.cancelledAt) throw wasChanged();
  return { ...baby, pregnancyId: baby.birth.pregnancy.id, mother: baby.birth.pregnancy.patient };
}

const motherAsContact = (name) => ({ name: name.slice(0, 160), relation: 'Mother' });

/** The mother as whom to call, unless she is there already. First, unless the family chose somebody. */
async function addMother(tx, user, patientId, mother) {
  if (!mother.phone) return;
  const contacts = await tx.patientContact.findMany({ where: { patientId, removedAt: null }, select: { name: true, relation: true, callFirst: true } });
  const contact = motherAsContact(mother.name);
  if (contacts.some(({ name, relation }) => name === contact.name && relation === contact.relation)) return;
  const { phone, address } = mother;
  await tx.patientContact.create({ data: { ...contact, hospitalId: user.hospitalId, patientId, phone, address, callFirst: !contacts.some((known) => known.callFirst), addedById: user.id } });
}

/** A number typed before numbers were checked, such as "98… (husband)", can't be the baby's own; it stays readable as the mother's. */
const phonesIn = (text) => (text ?? '').split(/[,;/]/).filter((part) => part.trim()).map((part) => toPhone(part) ?? '');
const isPhone = (number) => /^\+?\d{7,15}$/.test(number);

/** The front desk was faster, or the birth stood in the wrong record: the page the baby has already. */
async function findRegistered(tx, user, baby, patientNo, body) {
  const known = await tx.patient.findFirst({
    where: { patientNo, hospitalId: user.hospitalId, joinedToId: null },
    select: { id: true, name: true, patientNo: true, gender: true, dateOfBirth: true, phone: true },
  });
  if (!known) throw ApiError.badRequest(`There is no patient ${patientNo}`);
  await lockPatient(tx, known.id);
  // Without its name: whoever types a number may not know this patient.
  if (fromDateColumn(known.dateOfBirth) !== localDay(baby.bornAt) || known.gender !== baby.sex) {
    throw ApiError.conflict(`Patient ${patientNo} has another birthday or sex than this baby. Check the number. If it is right, the front desk can correct the page.`, { code: 'NOT_THIS_BABY' });
  }
  if (await tx.baby.count({ where: { patientId: known.id, birth: live } })) throw ApiError.conflict(`Patient ${patientNo} belongs to another birth.`, { code: 'BORN_ALREADY' });
  if (!phonesIn(known.phone).some((phone) => isPhone(phone) && phonesIn(baby.mother.phone).includes(phone)) && !saidAnyway(body, 'OTHER_PHONE')) {
    throw ApiError.conflict(`Patient ${patientNo} doesn’t have the mother’s phone number. Check that it is this baby.`, { code: 'OTHER_PHONE' });
  }
  return known;
}

async function registerNew(tx, user, baby, name, body) {
  const { phone, address } = baby.mother;
  try {
    return await writePatient(tx, user.hospitalId, { name, gender: baby.sex, dateOfBirth: localDay(baby.bornAt), phone: phonesIn(phone).every(isPhone) ? phone : null, address, anyway: body.anyway });
  } catch (error) {
    if (!['PATIENT_EXISTS', 'SAME_BIRTHDAY'].includes(error.details?.code)) throw error;
    // Only the number: the other family's phone and address are not for whoever has this mother.
    throw ApiError.conflict(`${error.message} If that is this baby, enter that number. If it is another child, give this one another name.`, { code: error.details.code });
  }
}

/**
 * Make a living baby a patient, with the mother's address and phone, and her as the one to
 * call; or, with a `patientNo`, tie it to the page it has already. Answers what the audit
 * log says, under the baby's own name: `{ patientId, text }`.
 */
export async function registerBaby(user, patientId, babyId, body) {
  await findRecord(user, patientId);
  const { mother } = await findBaby(prisma, user, patientId, babyId);
  const patientNo = isBlank(body.patientNo) ? null : readWholeNumber(body.patientNo, 'The patient number', { min: 1, max: 2_147_483_647 });
  const name = patientNo ? null : readText(body, 'name', 'The baby’s name', { maxLength: 255, required: true });
  return prisma.$transaction(async (tx) => {
    // The mother before the hospital, in the order in which money is taken.
    await lockPatient(tx, mother.id);
    const baby = await findBaby(tx, user, patientId, babyId);
    if (!baby.isAlive) throw ApiError.conflict('Only a baby born alive is registered as a patient.', { code: 'STILLBORN' });
    if (baby.patientId) throw ApiError.conflict('This baby is already registered.', { code: 'BABY_REGISTERED' });
    const child = patientNo ? await findRegistered(tx, user, baby, patientNo, body) : await registerNew(tx, user, baby, name, body);
    await tx.baby.update({ where: { id: babyId }, data: { patientId: child.id, registeredAt: new Date(), registeredById: user.id } });
    await addMother(tx, user, child.id, baby.mother);
    return patientNo ? { patientId: child.id } : { patientId: child.id, text: `${child.name} registered as patient ${child.patientNo}` };
  });
}

/** Feeding, a check or anything else about a baby after the birth. Notes only grow. */
export async function addBabyNote(user, patientId, babyId, body) {
  await findRecord(user, patientId);
  const note = {
    kind: readChoice(body.kind, Object.values(BabyNoteKind), 'Choose what it is about'),
    weight: readNumber(body, 'weight'),
    text: readText(body, 'text', 'Note', { maxLength: 1000, required: true }),
    requestKey: readKey(body),
  };
  const { mother } = await findBaby(prisma, user, patientId, babyId);
  await prisma.$transaction(async (tx) => {
    await lockPatient(tx, mother.id);
    const { pregnancyId, babyNo, isAlive, bornAt } = await findBaby(tx, user, patientId, babyId);
    if (!isAlive) throw ApiError.conflict('This baby was stillborn.', { code: 'STILLBORN' });
    const sent = await tx.babyNote.findFirst({ where: { pregnancyId, requestKey: note.requestKey } });
    if (sent) return assertSameAgain(sent, { ...note, babyNo });
    // They are read on the mother's page as well, where an older child's notes don't belong.
    if (bornAt < newbornSince()) throw ApiError.conflict(`These notes are for the first ${NEWBORN_DAYS / 7} weeks. Write in the child’s own record.`, { code: 'NOT_NEWBORN' });
    await tx.babyNote.create({ data: { ...note, hospitalId: user.hospitalId, pregnancyId, babyNo, writtenById: user.id } });
  });
}
