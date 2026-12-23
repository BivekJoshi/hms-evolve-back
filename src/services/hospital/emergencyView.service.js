import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { patientSelect, vitalsSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { isDay, localDay, onDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { emergenciesOf, gotNoBed, hasLeft, isStillThere, isThere } from './emergencyAccess.service.js';
import { readAccount } from './emergencyBill.service.js';
import { readSetup } from './emergencySetup.service.js';
import { searchPatients, toPatient } from './patient.service.js';
import { patientsOf } from './patientAccess.service.js';
import { readAllergies, toVitals } from './visit.service.js';

/**
 * The emergency department as each person may see it. The front desk and the admin see
 * who came, how, where they are and with which doctor. How urgent it is, the readings
 * and the notes of the triage are for nurses and doctors.
 */

const MINUTE = 60 * 1000;
const by = { select: { name: true } };
const vitalsWithCorrection = { select: { ...vitalsSelect, correction: { select: vitalsSelect } } };

const visitSelect = {
  id: true,
  emergencyNo: true,
  arrivedAt: true,
  cameBy: true,
  broughtBy: true,
  complaint: true,
  isPoliceCase: true,
  policeNo: true,
  roughAge: true,
  place: true,
  priority: true,
  appointmentId: true,
  seenAt: true,
  outcome: true,
  endedAt: true,
  patient: { select: { ...patientSelect, beganUnknown: true } },
  appointment: { select: { status: true, doctor: { select: { id: true, name: true } }, consultation: { select: { finishedAt: true } } } },
  admission: { select: { id: true, status: true, admittedAt: true, stays: { where: { endedAt: null }, select: { wardName: true, bedName: true } } } },
  ends: { where: { undoneAt: null }, select: { note: true, endedBy: by } },
};

export const isMedical = (user) => permissionsOf(user.role).includes('vitals:record');

/** `dueAt`: when a doctor should be there at the latest, if the hospital set a target. */
function toVisit(user, { patient, appointment, admission, ends: [end], priority, ...visit }, { minutes }) {
  const target = priority ? minutes[priority] : null;
  const base = {
    ...visit,
    isStillThere: isStillThere({ ...visit, admission }),
    gotNoBed: gotNoBed({ ...visit, admission }),
    place: isStillThere({ ...visit, admission }) ? visit.place : null,
    patient: toPatient(patient),
    doctor: appointment?.doctor ?? null,
    notesFinished: appointment ? appointment.status === 'COMPLETED' : false,
    admission: admission && { id: admission.id, status: admission.status, wardName: admission.stays[0]?.wardName ?? null, bedName: admission.stays[0]?.bedName ?? null },
    endedBy: end?.endedBy.name ?? null,
  };
  if (!isMedical(user)) return base;
  return {
    ...base,
    priority,
    endNote: end?.note ?? null,
    dueAt: target === null || target === undefined || visit.seenAt ? null : new Date(visit.arrivedAt.getTime() + target * MINUTE),
  };
}

/** Who can't wait comes first; then who nobody has looked at yet, because that may be anybody. */
const rank = ({ priority }) => priority ?? 1.5;

/** Everyone who is there now, those who wait for a bed on a ward, and who is on the way in an ambulance. */
export async function readBoard(user) {
  const { hospitalId } = user;
  const [setup, open, waitingForBed, coming] = await Promise.all([
    readSetup(hospitalId),
    prisma.emergencyVisit.findMany({ where: { hospitalId, endedAt: null }, select: visitSelect, orderBy: [{ arrivedAt: 'asc' }, { id: 'asc' }] }),
    prisma.emergencyVisit.findMany({ where: { hospitalId, endedAt: { not: null }, ...isThere }, select: visitSelect, orderBy: [{ arrivedAt: 'asc' }, { id: 'asc' }] }),
    prisma.ambulanceTrip.findMany({
      where: { hospitalId, comesHere: true, leftAt: { not: null }, backAt: null, cancelledAt: null, emergencyVisits: { none: {} } },
      select: { id: true, patientName: true, pickUp: true, note: true, leftAt: true, reachedAt: true, patient: { select: { id: true, patientNo: true, name: true } }, ambulance: { select: { plateNo: true, driverPhone: true } } },
      orderBy: { leftAt: 'asc' },
    }),
  ]);
  const show = (rows) => rows.map((row) => toVisit(user, row, setup));
  const visits = show(open);
  return {
    // The desk is not told what decides the order, so theirs is by arrival.
    visits: isMedical(user) ? visits.sort((a, b) => rank(a) - rank(b)) : visits,
    waitingForBed: show(waitingForBed),
    coming,
    setup,
  };
}

/** Those who came on one day, or by name on any, and have left again. */
export async function listEnded(user, query) {
  const search = query.search?.toString().trim();
  const day = isDay(query.day) ? query.day : search ? null : localDay();
  const where = { AND: [emergenciesOf(user), hasLeft, day ? { arrivedAt: onDay(day) } : {}, { patient: searchPatients(query) }] };
  const [setup, page] = await Promise.all([
    readSetup(user.hospitalId),
    paginate(query, {
      count: () => prisma.emergencyVisit.count({ where }),
      find: (range) => prisma.emergencyVisit.findMany({ where, ...range, select: visitSelect, orderBy: [{ arrivedAt: 'desc' }, { id: 'desc' }] }),
    }),
  ]);
  return { ...page, day, rows: page.rows.map((row) => toVisit(user, row, setup)) };
}

export async function findEmergency(user, id, select = { id: true }) {
  const visit = await prisma.emergencyVisit.findFirst({ where: { AND: [emergenciesOf(user), { id }] }, select });
  if (!visit) throw ApiError.notFound('Emergency visit not found');
  return visit;
}

const triageSelect = { id: true, priority: true, note: true, createdAt: true, createdBy: by, vitalSigns: vitalsWithCorrection };

const toTriage = ({ createdBy, vitalSigns, ...triage }) => {
  const readings = vitalSigns?.correction ?? vitalSigns;
  if (!readings) return { ...triage, createdBy: createdBy.name, vitals: null };
  const { correction: _correction, ...row } = readings;
  return { ...triage, createdBy: createdBy.name, vitals: toVitals(row) };
};

/** One visit with everything this person may see of it. */
export async function openEmergency(user, id) {
  const visit = await findEmergency(user, id, {
    ...visitSelect,
    createdAt: true,
    createdBy: by,
    trip: { select: { id: true, ambulance: { select: { plateNo: true } }, driverName: true, pickUp: true, leftAt: true, reachedAt: true } },
    doctors: { select: { id: true, startedAt: true, doctor: { select: { id: true, name: true } } }, orderBy: { id: 'asc' } },
    changes: { select: { id: true, isPoliceCase: true, policeNo: true, broughtBy: true, reason: true, createdAt: true, changedBy: by }, orderBy: { id: 'desc' } },
    patientId: true,
  });
  const { changes, trip, doctors, createdAt, createdBy, patientId, ...row } = visit;
  const [setup, triages, allergies, ends, account, openRecord] = await Promise.all([
    readSetup(user.hospitalId),
    isMedical(user) ? prisma.emergencyTriage.findMany({ where: { visitId: id }, select: triageSelect, orderBy: { id: 'desc' } }) : null,
    isMedical(user) ? readAllergies(patientId) : {},
    prisma.emergencyEnd.findMany({ where: { visitId: id, undoneAt: { not: null } }, select: { id: true, outcome: true, createdAt: true, endedBy: by, undoneAt: true, undoReason: true, undoneBy: by }, orderBy: { id: 'desc' } }),
    readAccount(user, id),
    prisma.patient.count({ where: { AND: [patientsOf(user), { id: patientId }] } }),
  ]);
  return {
    ...toVisit(user, row, setup),
    writtenAt: createdAt,
    writtenBy: createdBy.name,
    trip,
    doctors: doctors.map(({ doctor, ...item }) => ({ ...item, doctorId: doctor.id, name: doctor.name })),
    ...(triages && { triages: triages.map(toTriage), ...allergies }),
    // A doctor's reason may be medical, such as "the pulse came back".
    takenBack: ends.map(({ endedBy, undoneBy, undoReason, ...end }) => ({ ...end, undoReason: isMedical(user) || end.outcome === 'LEFT_UNSEEN' ? undoReason : null, endedBy: endedBy.name, undoneBy: undoneBy.name })),
    changes: changes.map(({ changedBy, ...change }) => ({ ...change, changedBy: changedBy.name })),
    canOpenRecord: openRecord > 0,
    account,
    places: setup.places,
  };
}

const FOUND = 10;
/** Only what tells two people apart. */
export const arrivingSelect = { id: true, patientNo: true, name: true, gender: true, dateOfBirth: true, address: true, phone: true, isUnknown: true, diedAt: true };

/**
 * To find who has just arrived, for nurses and doctors too: at night there may be no desk.
 * With nothing typed, those who were here last.
 */
export async function findArriving(user, query) {
  const search = query.search?.toString().trim();
  const where = { hospitalId: user.hospitalId, joinedToId: null, ...(search ? searchPatients(query) : { emergencyVisits: { some: {} } }) };
  const patients = await prisma.patient.findMany({ where, select: arrivingSelect, orderBy: { id: 'desc' }, take: FOUND });
  return patients.map(toPatient);
}
