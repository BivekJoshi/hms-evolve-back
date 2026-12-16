import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { localDay, toDateColumn } from '../../utils/localTime.js';
import { isId, readDay, readText, readWholeNumber } from '../../utils/readBody.js';
import { answerWarnings, checkMedicines } from './prescribing.service.js';
import { assertArrived, findVisit, openVisit } from './visit.service.js';

/**
 * What the doctor writes: notes and a prescription, saved together. A draft can
 * be saved as often as needed. Finishing completes the visit and locks it; from
 * then on there are only added notes. The database refuses anything else.
 */

const NOTE_LENGTH = 5000;
const MAX_MEDICINES = 30;

const finished = () =>
  ApiError.conflict('This visit is finished and can no longer be changed. Add a note instead.', { code: 'VISIT_FINISHED' });

export function readMedicines(raw = []) {
  if (!Array.isArray(raw) || raw.length > MAX_MEDICINES) throw ApiError.badRequest(`Prescribe at most ${MAX_MEDICINES} medicines`);
  return raw.map((item, index) => {
    const medicine = item && typeof item === 'object' ? item : {};
    const part = (field, label, maxLength) => readText(medicine, field, `${label} of medicine ${index + 1}`, { maxLength });
    const { medicineId, quantity } = medicine;
    if (medicineId && !isId(medicineId)) throw ApiError.badRequest(`Choose medicine ${index + 1} from the list again`);
    return {
      position: index + 1,
      medicineId: medicineId || null,
      name: readText(medicine, 'name', `The name of medicine ${index + 1}`, { maxLength: 200, required: true }),
      dose: part('dose', 'The dose', 100),
      frequency: part('frequency', 'How often to take', 100),
      duration: part('duration', 'The duration', 100),
      instructions: part('instructions', 'The instructions', 255),
      quantity: quantity ? readWholeNumber(quantity, `The quantity of medicine ${index + 1}`, { min: 1, max: 10_000 }) : null,
    };
  });
}

/** Medicines picked from the list must be on this hospital's list. */
export async function assertListed(hospitalId, medicines) {
  const ids = [...new Set(medicines.map((medicine) => medicine.medicineId).filter(Boolean))];
  if (ids.length && (await prisma.medicine.count({ where: { hospitalId, id: { in: ids } } })) !== ids.length) {
    throw ApiError.badRequest('A medicine on this prescription is no longer on the list. Choose it again.');
  }
}

export function readNotes(body) {
  const note = (field, label) => readText(body, field, label, { maxLength: NOTE_LENGTH });
  let followUpOn = null;
  if (body.followUpOn) {
    const day = readDay(body.followUpOn, 'The follow-up date');
    if (day < localDay()) throw ApiError.badRequest('The follow-up date has already passed');
    followUpOn = toDateColumn(day);
  }
  return {
    complaint: note('complaint', 'The complaint'),
    findings: note('findings', 'The findings'),
    diagnosis: note('diagnosis', 'The diagnosis'),
    advice: note('advice', 'The advice'),
    followUpOn,
  };
}

/** Whether a saved consultation says exactly what is being sent. */
function sameContent(saved, notes, medicines) {
  const pick = (row, like) => Object.fromEntries(Object.keys(like).map((key) => [key, row[key]]));
  return (
    JSON.stringify(pick(saved, notes)) === JSON.stringify(notes) &&
    saved.medicines.length === medicines.length &&
    medicines.every((medicine, i) => JSON.stringify(pick(saved.medicines[i], medicine)) === JSON.stringify(medicine))
  );
}

/** The warnings about a prescription that is still being written: `{ medicines }`. */
export async function checkVisitMedicines(user, appointmentId, body) {
  const { patient } = await findVisit(user, appointmentId);
  return checkMedicines(user.hospitalId, patient.id, readMedicines(body.medicines));
}

/**
 * Save the notes and the prescription; with `finish: true`, also end the visit.
 * `version` is the one the screen started from (0 for a new consultation): if the
 * saved one has moved on, another window has written since, and this one must not
 * overwrite it. `editor` names the window, so one that never heard that its own
 * save worked can simply save again.
 */
export async function saveConsultation(user, appointmentId, body) {
  const appointment = await findVisit(user, appointmentId);
  assertArrived(appointment);

  const notes = readNotes(body);
  const medicines = readMedicines(body.medicines);
  await assertListed(user.hospitalId, medicines);
  const version = readWholeNumber(body.version ?? 0, 'The version', { min: 0, max: 1_000_000 });
  const editor = readText(body, 'editor', 'The editor', { maxLength: 64 });
  const finish = body.finish === true;
  if (finish && !notes.diagnosis) throw ApiError.badRequest('Write a diagnosis before finishing, even a provisional one');
  const answered = finish ? answerWarnings(await checkMedicines(user.hospitalId, appointment.patient.id, medicines), body) : {};

  await prisma.$transaction(async (tx) => {
    const [{ status }] = await tx.$queryRaw`SELECT status FROM appointments WHERE id = ${appointmentId} FOR UPDATE`;
    if (status !== 'CHECKED_IN' && status !== 'COMPLETED') throw ApiError.conflict('This appointment was just cancelled.', { code: 'NO_VISIT' });

    const saved = await tx.consultation.findUnique({ where: { appointmentId }, include: { medicines: { orderBy: { position: 'asc' } } } });
    const isOwnSave = Boolean(editor) && saved?.editor === editor;
    if (saved?.finishedAt) {
      if (isOwnSave && finish && sameContent(saved, notes, medicines)) return; // it had worked the first time
      throw finished();
    }
    if ((saved?.version ?? 0) !== version && !isOwnSave) {
      throw ApiError.conflict('This visit was changed in another window. Reload the page to see the latest notes.', { code: 'CHANGED_ELSEWHERE' });
    }

    const { id } = await tx.consultation.upsert({
      where: { appointmentId },
      create: { ...notes, editor, hospitalId: user.hospitalId, patientId: appointment.patient.id, appointmentId, doctorId: user.id },
      update: { ...notes, editor, version: { increment: 1 } },
      select: { id: true },
    });
    await tx.prescribedMedicine.deleteMany({ where: { consultationId: id } });
    await tx.prescribedMedicine.createMany({ data: medicines.map((medicine) => ({ ...medicine, consultationId: id })) });

    if (finish) {
      await tx.consultation.update({ where: { id }, data: { ...answered, finishedAt: new Date() } }); // last: it locks everything above
      await tx.appointment.updateMany({ where: { id: appointmentId, status: 'CHECKED_IN' }, data: { status: 'COMPLETED' } });
    }
  });
  return openVisit(user, appointmentId);
}

/** Something to add or put right after finishing. It stands beside the original, dated and signed. */
export async function addNote(user, appointmentId, body) {
  await findVisit(user, appointmentId);
  const text = readText(body, 'text', 'The note', { maxLength: NOTE_LENGTH, required: true });
  const consultation = await prisma.consultation.findUnique({ where: { appointmentId }, select: { id: true, finishedAt: true } });
  if (!consultation?.finishedAt) throw ApiError.conflict('Finish the visit first. Until then, edit the notes themselves.', { code: 'NOT_FINISHED' });
  await prisma.consultationNote.create({ data: { consultationId: consultation.id, text, writtenById: user.id } });
  return openVisit(user, appointmentId);
}
