import { randomUUID } from 'node:crypto';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { atMinute, fromDateColumn, isDay, localDay, OFFSET_MINUTES, toDateColumn, toMinutes, toTime } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import { isId, readDay, readFlag, readId, readText, saidAnyway } from '../../utils/readBody.js';
import { latestDiet } from './diet.service.js';
import { addCharges, assertAccountOpen, assertAdmitted, cancelCharges, lockStay } from './stayAccount.service.js';

/**
 * The meals of admitted patients: when they are, what the kitchen has to cook for whom,
 * and who got one. The list has names, beds, diets and what patients can't have, and
 * nothing else about them. A meal with a price goes onto the stay's account when it is served.
 */

const MAX_TIMES = 10;
const MAX_MARKS = 500;

// -----------------------------------------------------------------------------
// The times
// -----------------------------------------------------------------------------

const timeSelect = { id: true, name: true, startsAt: true, isActive: true, service: { select: { id: true, name: true, price: true, isActive: true } } };
const inOrder = [{ isActive: 'desc' }, { startsAt: 'asc' }, { id: 'asc' }];

/** `price` is null for a meal that is free. */
const toTimeRow = ({ service, startsAt, ...meal }) => ({ ...meal, startsAt: toTime(startsAt), serviceId: service?.id ?? null, serviceName: service?.name ?? null, price: service?.isActive ? Number(service.price) : null });

export async function listTimes(hospitalId) {
  return (await prisma.mealTime.findMany({ where: { hospitalId }, select: timeSelect, orderBy: inOrder })).map(toTimeRow);
}

async function readTime(hospitalId, body, exceptId) {
  const data = { name: readText(body, 'name', 'The name', { maxLength: 60, required: true }), startsAt: toMinutes(body.startsAt), serviceId: null };
  if (data.startsAt === null || data.startsAt >= 24 * 60) throw ApiError.badRequest('Enter the time as 08:00');
  if (body.serviceId) {
    data.serviceId = readId(body.serviceId, 'Choose something from the price list');
    if (!(await prisma.service.count({ where: { id: data.serviceId, hospitalId, isActive: true } }))) throw ApiError.badRequest('Choose something from the price list');
  }
  const taken = await prisma.mealTime.findFirst({ where: { hospitalId, name: { equals: data.name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  if (taken) throw ApiError.conflict('There is already a meal with this name');
  return data;
}

export async function addTime(hospitalId, body) {
  if ((await prisma.mealTime.count({ where: { hospitalId } })) >= MAX_TIMES) throw ApiError.badRequest(`There can be at most ${MAX_TIMES} meals`);
  await prisma.mealTime.create({ data: { ...(await readTime(hospitalId, body)), hospitalId } });
}

/** Change a meal, or only `isActive`. What was served keeps the name it had. */
export async function changeTime(hospitalId, id, body) {
  if (!(await prisma.mealTime.count({ where: { id, hospitalId } }))) throw ApiError.notFound('Meal not found');
  const data = body.name === undefined ? { isActive: readFlag(body.isActive, 'isActive') } : await readTime(hospitalId, body, id);
  await prisma.mealTime.update({ where: { id }, data });
}

// -----------------------------------------------------------------------------
// The kitchen's list
// -----------------------------------------------------------------------------

/** The meal people work on now: the last one that began, or begins within two hours. */
function mealNow(meals) {
  const minutes = Math.floor(Date.now() / 60_000 + OFFSET_MINUTES) % (24 * 60);
  return meals.findLast((meal) => meal.startsAt <= minutes + 120) ?? meals[0];
}

/**
 * Whose bed and which diet count for a meal, as filters: today's go by how it is now, an
 * earlier day's by how it was when the meal began.
 */
function asOf(day, meal) {
  if (day === localDay()) return { here: { endedAt: null }, beds: {}, diets: {} };
  const moment = atMinute(day, meal.startsAt);
  return { here: { startedAt: { lte: moment }, OR: [{ endedAt: null }, { endedAt: { gt: moment } }] }, beds: { startedAt: { lte: moment } }, diets: { createdAt: { lte: moment } } };
}

const latestBed = { select: { wardName: true, bedName: true }, orderBy: { id: 'desc' }, take: 1 };

const servingSelect = { id: true, admissionId: true, isTaken: true, note: true, createdAt: true, wardName: true, bedName: true, diet: true, dietWords: true, markedBy: { select: { name: true } } };

const byName = new Intl.Collator('en', { numeric: true }); // bed 2 before bed 10

/**
 * One meal of one day: `{ day, meal, meals, wards }`. Today everyone who is here now; on an
 * earlier day whoever was here then. Someone who has gone home stays on it if they got the meal.
 */
export async function kitchenList(hospitalId, query) {
  const today = localDay();
  const day = isDay(query.day) && query.day <= today ? query.day : today;
  const times = await prisma.mealTime.findMany({ where: { hospitalId, isActive: true }, select: { id: true, name: true, startsAt: true, service: { select: { isActive: true } } }, orderBy: inOrder });
  const asked = Number(query.mealId);
  // One that was turned off can still be looked up.
  const meal = times.find((time) => time.id === asked) ?? (isId(asked) ? await prisma.mealTime.findFirst({ where: { id: asked, hospitalId }, select: { id: true, name: true, startsAt: true, service: { select: { isActive: true } } } }) : null) ?? mealNow(times);
  const brief = ({ service, startsAt, ...time }) => ({ ...time, startsAt: toTime(startsAt), hasPrice: Boolean(service?.isActive) });
  const meals = times.map(brief);
  if (!meal) return { day, meal: null, meals, wards: [] };

  const { here, beds, diets: until } = asOf(day, meal);
  const servings = await prisma.mealServing.findMany({ where: { hospitalId, mealId: meal.id, day: toDateColumn(day), cancelledAt: null }, select: servingSelect });
  const servingOf = new Map(servings.map(({ admissionId, markedBy, ...serving }) => [admissionId, { ...serving, markedBy: markedBy.name }]));
  const stays = await prisma.admission.findMany({
    where: {
      hospitalId,
      OR: [{ id: { in: [...servingOf.keys()] } }, { stays: { some: here }, status: { not: 'CANCELLED' } }],
    },
    select: {
      id: true,
      patient: { select: { id: true, name: true, allergiesCheckedAt: true, allergies: { where: { removedAt: null, OR: [{ isFood: null }, { isFood: true }] }, select: { substance: true, isSevere: true }, orderBy: { id: 'asc' } }, _count: { select: { allergies: { where: { removedAt: null } } } } } },
      stays: { ...latestBed, where: beds },
      diets: { ...latestDiet, where: until },
    },
  });
  const rows = stays.map(({ id, patient, stays: [place], diets: [diet] }) => {
    const serving = servingOf.get(id) ?? null;
    return {
      admissionId: id,
      patientId: patient.id, // for the nurse's way to the diet
      name: patient.name,
      // As it was when the meal was marked, or else as it is.
      wardName: serving?.wardName ?? place.wardName,
      bedName: serving?.bedName ?? place.bedName,
      diet: serving ? serving.diet : (diet?.diet ?? null),
      dietWords: serving ? serving.dietWords : (diet?.other ?? null),
      note: diet?.note ?? null,
      foodWarnings: patient.allergies,
      allergiesAsked: patient._count.allergies > 0 || Boolean(patient.allergiesCheckedAt),
      serving: serving && { id: serving.id, isTaken: serving.isTaken, note: serving.note, markedBy: serving.markedBy, createdAt: serving.createdAt },
    };
  });
  rows.sort((a, b) => byName.compare(a.wardName, b.wardName) || byName.compare(a.bedName, b.bedName));
  const wards = [...Map.groupBy(rows, (row) => row.wardName)].map(([name, patients]) => ({ name, patients }));
  return { day, meal: brief(meal), meals, wards, canMark: day >= moveDay(today, -1) };
}

/** Mark one patient's meal, with its charge if it has a price. The same again changes nothing. */
async function markOne(user, meal, day, { admissionId, isTaken, note }, body) {
  await prisma.$transaction(async (tx) => {
    const stay = await lockStay(tx, user, admissionId);
    assertAdmitted(stay);
    const marked = await tx.mealServing.findFirst({ where: { admissionId, mealId: meal.id, day: toDateColumn(day), cancelledAt: null }, select: { isTaken: true } });
    if (marked) {
      if (marked.isTaken === isTaken) return;
      throw ApiError.conflict(`This meal is already marked as ${marked.isTaken ? 'served' : 'not taken'}. Take that back first.`, { code: 'ALREADY_MARKED' });
    }
    const { beds, diets: until } = asOf(day, meal);
    const { patient, stays: [place], diets: [diet] } = await tx.admission.findUnique({
      where: { id: admissionId },
      select: { patient: { select: { name: true } }, stays: { ...latestBed, where: beds }, diets: { ...latestDiet, where: until } },
    });
    if (!place) throw ApiError.badRequest(`${patient.name} was not here for that meal`);
    if (isTaken && diet?.diet === 'NOTHING') throw ApiError.conflict(`${patient.name} may have nothing by mouth. Ask the ward.`, { code: 'NOTHING_BY_MOUTH' });
    if (isTaken && !diet && !saidAnyway(body, 'NO_DIET')) throw ApiError.conflict(`No diet has been set for ${patient.name} yet. Ask the ward what they may eat.`, { code: 'NO_DIET' });
    const chargeKey = isTaken && meal.service?.isActive ? `meal-${randomUUID()}` : null;
    await tx.mealServing.create({
      data: { hospitalId: user.hospitalId, admissionId, mealId: meal.id, day: toDateColumn(day), isTaken, note, mealName: meal.name, ...place, diet: diet?.diet ?? null, dietWords: diet?.other ?? null, chargeKey, markedById: user.id },
    });
    if (chargeKey) {
      const { id: serviceId, name, price } = meal.service;
      await addCharges(tx, user, admissionId, [{ kind: 'SERVICE', serviceId, description: name, quantity: 1, unitPrice: price }], { requestKey: chargeKey });
    }
  });
}

/**
 * `{ mealId, day, marks: [{ admissionId, isTaken, note }] }`: one patient, or a whole ward at
 * once. Each counts by itself: somebody who has just gone home doesn't stop the others.
 * Gives `{ done, refused: [message] }`; if none went through, the first refusal.
 */
export async function markMeals(user, body) {
  const { hospitalId } = user;
  const day = body.day ? readDay(body.day, 'The day') : localDay();
  if (day > localDay()) throw ApiError.badRequest("This meal hasn't been yet");
  if (day < moveDay(localDay(), -1)) throw ApiError.badRequest('Only the meals of today and yesterday can be marked');
  const mealId = readId(body.mealId, 'Choose a meal');
  const meal = await prisma.mealTime.findFirst({ where: { id: mealId, hospitalId }, select: { id: true, name: true, startsAt: true, service: { select: { id: true, name: true, price: true, isActive: true } } } });
  if (!meal) throw ApiError.badRequest('Choose a meal');
  if (!Array.isArray(body.marks) || !body.marks.length || body.marks.length > MAX_MARKS) throw ApiError.badRequest('Choose the patients');
  const marks = body.marks.map((mark) => ({
    admissionId: readId(mark?.admissionId, 'Choose the patients'),
    isTaken: readFlag(mark.isTaken, 'Whether it was served'),
    note: readText(mark, 'note', 'Note', { maxLength: 255 }),
  }));

  const refusals = [];
  for (const mark of marks) {
    try {
      await markOne(user, meal, day, mark, body);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      refusals.push(error);
    }
  }
  if (refusals.length === marks.length) throw refusals[0];
  return { done: marks.length - refusals.length, mealName: meal.name, refused: refusals.map((error) => error.message), mealId, day };
}

/** Marked by mistake: it stays to be seen, and its charge comes off the account. */
export async function takeBackMeal(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const serving = await prisma.mealServing.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { admissionId: true, chargeKey: true, mealId: true, day: true } });
  if (!serving) throw ApiError.notFound('Meal not found');
  const { admissionId, chargeKey } = serving;
  if (fromDateColumn(serving.day) < moveDay(localDay(), -1)) throw ApiError.conflict('Only the meals of today and yesterday can be changed', { code: 'TOO_LATE' });
  await prisma.$transaction(async (tx) => {
    const stay = await lockStay(tx, user, admissionId);
    if (chargeKey) assertAccountOpen(stay);
    const { count } = await tx.mealServing.updateMany({ where: { id, cancelledAt: null }, data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason } });
    if (count && chargeKey) await cancelCharges(tx, user, { admissionId, requestKey: chargeKey }, cancelReason ?? 'Meal marked by mistake');
  });
  return { mealId: serving.mealId, day: fromDateColumn(serving.day) };
}
