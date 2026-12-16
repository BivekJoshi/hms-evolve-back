import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText, readWholeNumber } from '../../utils/readBody.js';
import { assertArrived, findVisit, openVisit } from './visit.service.js';

/** What a nurse or doctor takes down while the patient waits: readings, and allergies. */

/** Limits that catch a slip of the finger (a pulse of 800), not unusual patients. */
const WHOLE = {
  systolic: ['Upper blood pressure', { min: 40, max: 300 }],
  diastolic: ['Lower blood pressure', { min: 20, max: 200 }],
  pulse: ['Pulse', { min: 20, max: 300 }],
  oxygen: ['Oxygen', { min: 30, max: 100 }],
  respiration: ['Breaths a minute', { min: 4, max: 80 }],
  pain: ['Pain', { min: 0, max: 10 }],
};
const DECIMAL = {
  temperature: ['Temperature (°F)', { min: 80, max: 115 }],
  weight: ['Weight (kg)', { min: 0.3, max: 500 }],
  height: ['Height (cm)', { min: 20, max: 260 }],
};

const isBlank = (value) => value === undefined || value === null || value === '';

function readDecimal(raw, label, { min, max }) {
  const value = Math.round(Number(raw) * 10) / 10;
  if (typeof raw === 'boolean' || !Number.isFinite(value)) throw ApiError.badRequest(`${label} must be a number`);
  if (value < min || value > max) throw ApiError.badRequest(`${label} must be from ${min} to ${max}`);
  return value;
}

/** One set of readings, checked. */
export function readReadings(body) {
  const readings = {};
  for (const [field, [label, limits]] of Object.entries(WHOLE)) {
    if (!isBlank(body[field])) readings[field] = readWholeNumber(body[field], label, limits);
  }
  for (const [field, [label, limits]] of Object.entries(DECIMAL)) {
    if (!isBlank(body[field])) readings[field] = readDecimal(body[field], label, limits);
  }
  if (!Object.keys(readings).length) throw ApiError.badRequest('Enter at least one reading');
  if (Boolean(readings.systolic) !== Boolean(readings.diastolic)) throw ApiError.badRequest('Enter both blood pressure numbers');
  if (readings.systolic && readings.diastolic >= readings.systolic) {
    throw ApiError.badRequest('The upper blood pressure must be higher than the lower one');
  }
  return readings;
}

/** Take a set of readings. A wrong one is put right on the patient's page; both stay on record (patientReadings.service.js). */
export async function recordVitals(user, appointmentId, body) {
  const appointment = await findVisit(user, appointmentId);
  if (appointment.status !== 'CHECKED_IN') {
    assertArrived(appointment);
    throw ApiError.conflict('This visit is finished.', { code: 'VISIT_FINISHED' });
  }
  const readings = readReadings(body);
  await prisma.vitalSigns.create({
    data: { ...readings, hospitalId: user.hospitalId, patientId: appointment.patient.id, appointmentId, recordedById: user.id },
  });
  return openVisit(user, appointmentId);
}

/** Note an allergy, or with `{ none: true }` that the patient was asked and has none. */
export async function noteAllergy(user, patientId, body) {
  const known = await prisma.allergy.findMany({
    where: { patientId, removedAt: null },
    select: { substance: true },
  });

  if (body.none === true) {
    if (known.length) throw ApiError.conflict('This patient has allergies on record. Remove them first if they are wrong.', { code: 'HAS_ALLERGIES' });
  } else {
    const substance = readText(body, 'substance', 'Allergy', { maxLength: 120, required: true });
    const reaction = readText(body, 'reaction', 'Reaction', { maxLength: 255 });
    if (known.some((allergy) => allergy.substance.toLowerCase() === substance.toLowerCase())) {
      throw ApiError.conflict(`${substance} is already on record`);
    }
    await prisma.allergy.create({ data: { hospitalId: user.hospitalId, patientId, substance, reaction, isSevere: body.isSevere === true, addedById: user.id } });
  }
  await prisma.patient.update({ where: { id: patientId }, data: { allergiesCheckedAt: new Date() } });
}

/**
 * Take a wrong allergy off the list. The row stays, with who removed it. If it was
 * the last one, allergies count as not asked: removing a mistake doesn't prove
 * there are none.
 */
export async function dropAllergy(user, patientId, allergyId) {
  const { count } = await prisma.allergy.updateMany({
    where: { id: allergyId, patientId, removedAt: null },
    data: { removedAt: new Date(), removedById: user.id },
  });
  if (!count) throw ApiError.notFound('Allergy not found');
  if (!(await prisma.allergy.count({ where: { patientId, removedAt: null } }))) {
    await prisma.patient.update({ where: { id: patientId }, data: { allergiesCheckedAt: null } });
  }
}

/** The same two during a visit. */
async function duringVisit(user, appointmentId, change) {
  const { patient, ...appointment } = await findVisit(user, appointmentId);
  assertArrived(appointment);
  await change(patient.id);
  return openVisit(user, appointmentId);
}

export const addAllergy = (user, appointmentId, body) => duringVisit(user, appointmentId, (patientId) => noteAllergy(user, patientId, body));

export const removeAllergy = (user, appointmentId, allergyId) =>
  duringVisit(user, appointmentId, (patientId) => dropAllergy(user, patientId, allergyId));
