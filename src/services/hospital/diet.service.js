import { Diet } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { isId, readChoice, readText } from '../../utils/readBody.js';
import { findRecord } from './patientAccess.service.js';
import { assertAdmitted, currentStaySelect, lockStay, whereNow } from './stayAccount.service.js';
import { readAllergies } from './visit.service.js';

/**
 * What an admitted patient may eat, as the nurses and doctors say. A change is a new
 * entry; the earlier ones stay. The kitchen reads the latest (meal.service.js).
 */

const LATEST = 100;
const name = { select: { name: true } };

/** The latest diet of a stay first. */
export const latestDiet = { select: { diet: true, other: true, note: true, createdAt: true }, orderBy: { id: 'desc' }, take: 1 };

/** The diet now, everything it was before, and how the last meals went. */
export async function readDiets(user, patientId) {
  await findRecord(user, patientId);
  const ofPatient = { hospitalId: user.hospitalId, admission: { patientId } };
  const [patient, { allergies, allergiesChecked }, sorted, diets, meals] = await Promise.all([
    prisma.patient.findUnique({ where: { id: patientId }, select: { admissions: currentStaySelect } }),
    readAllergies(patientId),
    prisma.allergy.findMany({ where: { patientId, removedAt: null }, select: { id: true, isFood: true } }),
    prisma.stayDiet.findMany({ where: ofPatient, select: { id: true, admissionId: true, diet: true, other: true, note: true, createdAt: true, setBy: name }, orderBy: { id: 'desc' }, take: LATEST }),
    prisma.mealServing.findMany({
      where: { ...ofPatient, cancelledAt: null },
      select: { id: true, day: true, mealName: true, isTaken: true, diet: true, dietWords: true, note: true, createdAt: true, markedBy: name },
      orderBy: [{ day: 'desc' }, { id: 'desc' }],
      take: LATEST,
    }),
  ]);
  const stay = whereNow(patient.admissions);
  const isFood = new Map(sorted.map((allergy) => [allergy.id, allergy.isFood]));
  const rows = diets.map(({ setBy, ...diet }) => ({ ...diet, setBy: setBy.name }));
  return {
    stay,
    current: rows.find((diet) => diet.admissionId === stay?.id) ?? null,
    rows,
    allergies: allergies.map((allergy) => ({ ...allergy, isFood: isFood.get(allergy.id) ?? null })),
    allergiesChecked,
    meals: meals.map(({ markedBy, day, ...meal }) => ({ ...meal, day: fromDateColumn(day), markedBy: markedBy.name })),
  };
}

/**
 * Set the diet: `{ diet, other, note, foodAllergyIds }`. With `foodAllergyIds` every allergy
 * of the patient is sorted: those are to food, and the kitchen is no longer told of the others.
 */
export async function setDiet(user, patientId, body) {
  await findRecord(user, patientId);
  const diet = readChoice(body.diet, Object.values(Diet), 'Choose a diet');
  const data = {
    diet,
    other: diet === 'OTHER' ? readText(body, 'other', 'The diet in words', { maxLength: 120, required: true }) : null,
    note: readText(body, 'note', 'The note for the kitchen', { maxLength: 255 }),
  };
  const toFood = body.foodAllergyIds === undefined ? null : body.foodAllergyIds;
  if (toFood !== null && !(Array.isArray(toFood) && toFood.every(isId))) throw ApiError.badRequest('Say which allergies are to food');

  const stay = await prisma.admission.findFirst({ where: { patientId, hospitalId: user.hospitalId, status: 'ADMITTED' }, select: { id: true } });
  if (!stay) throw ApiError.conflict('This patient is not admitted.', { code: 'NOT_ADMITTED' });
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, stay.id));
    if (toFood) {
      const known = { patientId, hospitalId: user.hospitalId, removedAt: null };
      await tx.allergy.updateMany({ where: { ...known, id: { in: toFood } }, data: { isFood: true } });
      await tx.allergy.updateMany({ where: { ...known, id: { notIn: toFood } }, data: { isFood: false } });
    }
    await tx.stayDiet.create({ data: { ...data, hospitalId: user.hospitalId, admissionId: stay.id, setById: user.id } });
  });
}
