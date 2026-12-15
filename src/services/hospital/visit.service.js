import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { consultationSelect, vitalsSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { findAppointment } from './appointment.service.js';
import { orderSelect, toOrder } from './labOrder.service.js';

/**
 * A visit: one appointment and the medical records around it, read together so
 * the screen needs one request. Everything medical is reached through an
 * appointment the person may see, which is what keeps a doctor to their own
 * patients. Nurses get readings and allergies; only doctors get the rest.
 */

const HISTORY_LENGTH = 10;
const LAB_LENGTH = 20;

const toVitals = ({ recordedBy, temperature, weight, ...reading }) => ({
  ...reading,
  temperature: temperature && Number(temperature),
  weight: weight && Number(weight),
  recordedBy: recordedBy.name,
});

const toConsultation = ({ notes, ...consultation }) => ({
  ...consultation,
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

/** The doctor's part: their notes on this visit, what happened on earlier ones, and the patient's lab tests. */
async function readNotes(hospitalId, { id, patient }) {
  const earlier = { hospitalId, patientId: patient.id, finishedAt: { not: null }, appointmentId: { not: id } };
  const [consultation, history, historyTotal, labOrders] = await Promise.all([
    prisma.consultation.findUnique({ where: { appointmentId: id }, select: consultationSelect }),
    prisma.consultation.findMany({ where: earlier, select: consultationSelect, orderBy: { finishedAt: 'desc' }, take: HISTORY_LENGTH }),
    prisma.consultation.count({ where: earlier }),
    // This visit's orders wherever they stand, and finished ones from any other time.
    prisma.labOrder.findMany({
      where: { hospitalId, patientId: patient.id, status: { not: 'CANCELLED' }, OR: [{ appointmentId: id }, { status: 'DONE' }] },
      select: orderSelect,
      orderBy: { id: 'desc' },
      take: LAB_LENGTH,
    }),
  ]);
  return { consultation: consultation && toConsultation(consultation), history: history.map(toConsultation), historyTotal, labOrders: labOrders.map((order) => toOrder(order, 'lab')) };
}

export async function openVisit(user, appointmentId) {
  const { hospitalId } = user;
  const appointment = await findVisit(user, appointmentId);
  const writesNotes = permissionsOf(user.role).includes('consultation:write');

  const [vitals, allergies, patient, doctor, hospital, notes] = await Promise.all([
    prisma.vitalSigns.findMany({ where: { hospitalId, appointmentId }, select: vitalsSelect, orderBy: { id: 'desc' } }),
    prisma.allergy.findMany({
      where: { hospitalId, patientId: appointment.patient.id, removedAt: null },
      select: { id: true, substance: true, reaction: true },
      orderBy: { id: 'asc' },
    }),
    prisma.patient.findUnique({ where: { id: appointment.patient.id }, select: { allergiesCheckedAt: true } }),
    prisma.doctorProfile.findUnique({ where: { userId: appointment.doctor.id }, select: { qualification: true, registrationNo: true } }),
    prisma.hospital.findUnique({
      where: { id: hospitalId },
      select: { name: true, phone: true, kyb: { select: { street: true, city: true } } },
    }),
    writesNotes ? readNotes(hospitalId, appointment) : null,
  ]);

  return {
    appointment: { ...appointment, doctor: { ...appointment.doctor, ...doctor } },
    hospital: {
      name: hospital.name,
      phone: hospital.phone,
      address: [hospital.kyb?.street, hospital.kyb?.city].filter(Boolean).join(', ') || null,
    },
    vitals: vitals.map(toVitals),
    allergies,
    // Not asked yet is not the same as none.
    allergiesChecked: allergies.length > 0 || Boolean(patient.allergiesCheckedAt),
    ...notes,
  };
}
