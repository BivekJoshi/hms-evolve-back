import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { consultationSelect, latestReadingFirst, readingsThatCount, vitalsSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { findAppointment } from './appointment.service.js';
import { readForDoctor as readImaging } from './imagingOrder.service.js';
import { readLetterhead } from './letterhead.service.js';
import { orderSelect, toOrder } from './labOrder.service.js';
import { readOpenPregnancy } from './maternityView.service.js';
import { readAlerts } from './patientAlerts.service.js';
import { whereNow } from './stayAccount.service.js';

/**
 * A visit: one appointment and the medical records around it, read together so
 * the screen needs one request. Everything medical is reached through an
 * appointment the person may see, which is what keeps a doctor to their own
 * patients. Nurses get readings and allergies; only doctors get the rest.
 */

const HISTORY_LENGTH = 10;
const LAB_LENGTH = 20;

export const toVitals = ({ recordedBy, temperature, weight, height, ...reading }) => ({
  ...reading,
  temperature: temperature && Number(temperature),
  weight: weight && Number(weight),
  height: height && Number(height),
  recordedBy: recordedBy.name,
});

export const toConsultation = ({ notes, doctor: { doctorProfile, ...doctor }, ...consultation }) => ({
  ...consultation,
  doctor: { ...doctor, ...doctorProfile }, // for the signature on paper
  followUpOn: fromDateColumn(consultation.followUpOn),
  notes: notes.map(({ writtenBy, ...note }) => ({ ...note, writtenBy: writtenBy.name })),
});

/** The appointment behind a visit. A cancelled or missed one opens nobody's records. */
export async function findVisit(user, appointmentId) {
  const appointment = await findAppointment(user, { id: appointmentId });
  if (appointment.status === 'CANCELLED' || appointment.status === 'NO_SHOW') {
    throw ApiError.conflict('This appointment did not take place, so there is no visit to open.', { code: 'NO_VISIT' });
  }
  return appointment;
}

/** The patient has to be here before anything is written about the visit. */
export function assertArrived(appointment) {
  if (appointment.status === 'BOOKED') {
    throw ApiError.conflict('The patient has not been checked in yet.', { code: 'NOT_CHECKED_IN' });
  }
}

export async function readAllergies(patientId) {
  const [allergies, patient] = await Promise.all([
    prisma.allergy.findMany({ where: { patientId, removedAt: null }, select: { id: true, substance: true, reaction: true, isSevere: true }, orderBy: { id: 'asc' } }),
    prisma.patient.findUnique({ where: { id: patientId }, select: { allergiesCheckedAt: true } }),
  ]);
  // Not asked yet is not the same as none.
  return { allergies, allergiesChecked: allergies.length > 0 || Boolean(patient.allergiesCheckedAt) };
}

/** Earlier visits, and what patients went home with after a hospital stay. `except` names the visit or stay being looked at. */
export async function readHistory(hospitalId, patientId, { appointmentId = null, admissionId = null }) {
  const where = {
    hospitalId,
    patientId,
    finishedAt: { not: null },
    OR: [
      { kind: 'VISIT', ...(appointmentId ? { appointmentId: { not: appointmentId } } : {}) },
      { kind: 'DISCHARGE', ...(admissionId ? { admissionId: { not: admissionId } } : {}) },
    ],
  };
  const [history, historyTotal] = await Promise.all([
    prisma.consultation.findMany({ where, select: consultationSelect, orderBy: { finishedAt: 'desc' }, take: HISTORY_LENGTH }),
    prisma.consultation.count({ where }),
  ]);
  return { history: history.map(toConsultation), historyTotal };
}

/** The doctor's part: their notes on this visit, what happened on earlier ones, and the patient's lab tests and scans. */
async function readNotes(hospitalId, { id, patient }) {
  const [consultation, history, labOrders, imagingOrders] = await Promise.all([
    prisma.consultation.findUnique({ where: { appointmentId: id }, select: consultationSelect }),
    readHistory(hospitalId, patient.id, { appointmentId: id }),
    // This visit's orders wherever they stand, and finished ones from any other time.
    prisma.labOrder.findMany({
      where: { hospitalId, patientId: patient.id, status: { not: 'CANCELLED' }, OR: [{ appointmentId: id }, { status: 'DONE' }] },
      select: orderSelect,
      orderBy: { id: 'desc' },
      take: LAB_LENGTH,
    }),
    readImaging(hospitalId, patient.id, { appointmentId: id }),
  ]);
  return { consultation: consultation && toConsultation(consultation), ...history, labOrders: labOrders.map((order) => toOrder(order, 'lab')), imagingOrders };
}

/** Its readings, with those of the triage before a doctor took an emergency patient. */
function ofVisit(appointmentId) {
  const triaged = { emergencyTriage: { visit: { appointmentId } } };
  return { OR: [{ appointmentId }, triaged, { corrects: triaged }] };
}

export async function openVisit(user, appointmentId) {
  const { hospitalId } = user;
  const appointment = await findVisit(user, appointmentId);
  const writesNotes = permissionsOf(user.role).includes('consultation:write');

  const [vitals, allergies, alerts, admission, doctor, hospital, notes, pregnancy] = await Promise.all([
    prisma.vitalSigns.findMany({ where: { hospitalId, ...ofVisit(appointmentId), ...readingsThatCount }, select: vitalsSelect, orderBy: latestReadingFirst }),
    readAllergies(appointment.patient.id),
    readAlerts(user, appointment.patient.id),
    prisma.admission.findFirst({
      where: { patientId: appointment.patient.id, status: { in: ['REQUESTED', 'ADMITTED'] } },
      select: { id: true, status: true, admissionNo: true, stays: { where: { endedAt: null }, select: { wardName: true, bedName: true } } },
    }),
    prisma.doctorProfile.findUnique({ where: { userId: appointment.doctor.id }, select: { qualification: true, registrationNo: true } }),
    readLetterhead(hospitalId),
    writesNotes ? readNotes(hospitalId, appointment) : null,
    readOpenPregnancy(appointment.patient.id),
  ]);

  return {
    appointment: { ...appointment, doctor: { ...appointment.doctor, ...doctor } },
    hospital,
    vitals: vitals.map(toVitals),
    ...allergies,
    alerts,
    pregnancy,
    // The patient's stay, or that a bed has been asked for.
    admission: admission && whereNow([admission]),
    ...notes,
  };
}
