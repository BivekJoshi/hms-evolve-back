import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';
import { findAdmission, openAdmission } from './admissionView.service.js';
import { assertListed, readMedicines, readNotes } from './consultation.service.js';
import { cancelLabOrder, createLabOrder } from './labOrder.service.js';
import { assertAdmitted, lockStay } from './stayAccount.service.js';
import { dropAllergy, noteAllergy, readReadings } from './vitals.service.js';

/**
 * What nurses and doctors do for an admitted patient. A round is written once and
 * stays as it is; something to add or put right is the next note. Medicines on it
 * go to the pharmacy like any prescription, and onto the stay's account.
 */

async function findHere(user, id) {
  const admission = await findAdmission(user, id);
  assertAdmitted(admission);
  return admission;
}

export async function recordStayVitals(user, id, body) {
  const { patientId } = await findHere(user, id);
  await prisma.vitalSigns.create({
    data: { ...readReadings(body), hospitalId: user.hospitalId, patientId, admissionId: id, recordedById: user.id },
  });
  return openAdmission(user, id);
}

export async function addStayAllergy(user, id, body) {
  const { patientId } = await findHere(user, id);
  await noteAllergy(user, patientId, body);
  return openAdmission(user, id);
}

export async function removeStayAllergy(user, id, allergyId) {
  const { patientId } = await findHere(user, id);
  await dropAllergy(user, patientId, allergyId);
  return openAdmission(user, id);
}

/**
 * Write a round, or with kind DISCHARGE the summary the patient goes home with;
 * from then on the front desk can make the final bill. `editor` names the form, so
 * one whose answer got lost can be sent again without being written twice.
 */
async function writeNote(user, id, kind, body) {
  await findHere(user, id);
  const notes = readNotes(body);
  const medicines = readMedicines(body.medicines);
  await assertListed(user.hospitalId, medicines);
  const editor = readText(body, 'editor', 'The editor', { maxLength: 64, required: true });
  if (kind === 'DISCHARGE' && !notes.diagnosis) throw ApiError.badRequest('Write the diagnosis first');
  if (!medicines.length && !Object.values(notes).some(Boolean)) throw ApiError.badRequest('Write a note first');

  await prisma.$transaction(async (tx) => {
    const stay = await lockStay(tx, user, id);
    if (await tx.consultation.count({ where: { admissionId: id, editor } })) return;
    assertAdmitted(stay);
    const { id: consultationId } = await tx.consultation.create({
      data: { ...notes, kind, editor, hospitalId: user.hospitalId, patientId: stay.patientId, admissionId: id, doctorId: user.id },
      select: { id: true },
    });
    await tx.prescribedMedicine.createMany({ data: medicines.map((medicine) => ({ ...medicine, consultationId })) });
    await tx.consultation.update({ where: { id: consultationId }, data: { finishedAt: new Date() } }); // last: it locks both
    if (kind === 'DISCHARGE') await tx.admission.update({ where: { id }, data: { readyAt: new Date() } });
  });
  return openAdmission(user, id);
}

export const writeRound = (user, id, body) => writeNote(user, id, 'ROUND', body);
export const writeSummary = (user, id, body) => writeNote(user, id, 'DISCHARGE', body);

/** The patient isn't going home after all. The summary stays on record; a new one is needed later. */
export async function keepInHospital(user, id) {
  await findAdmission(user, id);
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, id));
    await tx.admission.update({ where: { id }, data: { readyAt: null } });
  });
  return openAdmission(user, id);
}

/** Tests for an admitted patient go straight to the lab, and onto the account. */
export async function orderStayTests(user, id, body) {
  const { patientId } = await findHere(user, id);
  await createLabOrder(user, { patientId, admissionId: id }, body);
  return openAdmission(user, id);
}

export async function cancelStayTests(user, id, orderId, body) {
  await findAdmission(user, id);
  await cancelLabOrder(user, orderId, body);
  return openAdmission(user, id);
}
