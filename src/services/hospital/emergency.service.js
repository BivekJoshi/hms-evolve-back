import { EmergencyArrival, EmergencyOutcome, Gender } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { newBookingCode } from '../../utils/bookingCode.js';
import { readChoice, readFlag, readId, readMoment, readText, readWholeNumber } from '../../utils/readBody.js';
import { cancelLocked, requestAdmission } from './admission.service.js';
import { tellOfRefund } from './appointment.service.js';
import { endBloodOf, tellBloodEnded } from './bloodRequest.service.js';
import { findDoctor } from './doctor.service.js';
import { gotNoBed, isStillThere } from './emergencyAccess.service.js';
import { PRIORITIES, readSetup } from './emergencySetup.service.js';
import { arrivingSelect, findEmergency } from './emergencyView.service.js';
import { notify } from './notice.service.js';
import { getPatient, updatePatient, writePatient } from './patient.service.js';
import { assertAlive } from './patientBooking.service.js';
import { joinPatients } from './patientJoin.service.js';
import { lockStay } from './stayAccount.service.js';
import { tellCancelled } from './surgery.service.js';
import { readReadings } from './vitals.service.js';

/**
 * The emergency department: arriving, triage, a doctor, and how it ended. Until a doctor
 * takes the patient there is only the arrival and its triage. From then on it has an
 * appointment like any other visit, so notes, prescriptions, tests and asking for a bed
 * are the ones that are there already (visit.service.js and its neighbours).
 */

const HOUR = 60 * 60 * 1000;
const NAMES = { MALE: 'Unknown man', FEMALE: 'Unknown woman', OTHER: 'Unknown person' };
const CHILDREN = { MALE: 'Unknown boy', FEMALE: 'Unknown girl', OTHER: 'Unknown child' };

const ended = () => ApiError.conflict('This emergency visit has ended.', { code: 'ENDED' });

/** `{ gender, roughAge }` of somebody nobody can name. */
function readUnknown(body) {
  const gender = readChoice(body.gender, Object.values(Gender), 'Choose a gender');
  const roughAge = body.roughAge === undefined || body.roughAge === null || body.roughAge === '' ? null : readWholeNumber(body.roughAge, 'The age', { min: 0, max: 120 });
  const who = (roughAge !== null && roughAge < 16 ? CHILDREN : NAMES)[gender];
  return { roughAge, person: { gender, name: roughAge === null ? who : `${who}, about ${roughAge}` } };
}

const readPolice = (body) => {
  const isPoliceCase = body.isPoliceCase === true;
  return { isPoliceCase, policeNo: isPoliceCase ? readText(body, 'policeNo', 'The police case number', { maxLength: 80 }) : null };
};

/** "Already registered" names a patient. Here it says no more of them than the search for who arrives. */
async function withFewDetails(write) {
  try {
    return await write();
  } catch (error) {
    if (error.details?.patient) error.details.patient = Object.fromEntries(Object.keys(arrivingSelect).map((field) => [field, error.details.patient[field]]));
    throw error;
  }
}

function readArrivedAt({ arrivedAt }) {
  if (!arrivedAt) return new Date();
  const moment = readMoment(arrivedAt, 'The time of arrival');
  const now = Date.now();
  if (moment.getTime() > now + 60 * 1000) throw ApiError.badRequest("The time of arrival can't be in the future");
  if (moment.getTime() < now - 24 * HOUR) throw ApiError.badRequest('The time of arrival is more than a day ago');
  return moment.getTime() > now ? new Date(now) : moment;
}

/** The trip that brought them: one of ours that has gone out. */
async function findTrip(hospitalId, tripId) {
  if (!tripId) return null;
  const trip = await prisma.ambulanceTrip.findFirst({ where: { id: readId(tripId, 'Choose the ambulance trip again'), hospitalId }, select: { id: true, leftAt: true, cancelledAt: true } });
  if (!trip) throw ApiError.notFound('Ambulance trip not found');
  if (!trip.leftAt || trip.cancelledAt) throw ApiError.conflict('This ambulance did not go out.', { code: 'NOT_GONE' });
  return trip;
}

/**
 * Somebody arrives: `patientId` for a patient who has a record, `patient` for the details
 * of a new one, or `unknown` with a gender and a rough age. Sent twice, it counts once.
 */
export async function arriveAt(user, body) {
  const { hospitalId } = user;
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const findRepeated = () => prisma.emergencyVisit.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { id: true } });
  const repeated = await findRepeated();
  if (repeated) return repeated.id;

  const trip = await findTrip(hospitalId, body.tripId);
  const columns = {
    hospitalId,
    requestKey,
    createdById: user.id,
    arrivedAt: readArrivedAt(body),
    cameBy: trip ? 'AMBULANCE' : readChoice(body.cameBy, Object.values(EmergencyArrival), 'Choose how they came'),
    tripId: trip?.id ?? null,
    broughtBy: readText(body, 'broughtBy', 'Who brought or sent them', { maxLength: 160 }),
    complaint: readText(body, 'complaint', 'What is wrong', { maxLength: 255, required: true }),
    place: readText(body, 'place', 'Where they are', { maxLength: 80 }),
    ...readPolice(body),
  };
  const unknown = body.unknown ? readUnknown(body.unknown) : null;
  if (!unknown && !body.patient) readId(body.patientId, 'Choose a patient, or write down a new one');
  const known = unknown || body.patient ? null : await getPatient(hospitalId, body.patientId);

  try {
    return await withFewDetails(() => prisma.$transaction(async (tx) => {
      const patient = known ?? (await writePatient(tx, hospitalId, unknown?.person ?? { ...body.patient, anyway: body.anyway }, { isUnknown: Boolean(unknown) }));
      await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patient.id} FOR NO KEY UPDATE`; // two desks take turns
      await assertAlive(tx, patient.id);
      const open = await tx.emergencyVisit.findFirst({ where: { patientId: patient.id, endedAt: null }, select: { id: true } });
      if (open) throw ApiError.conflict(`${patient.name} is in the emergency department already.`, { code: 'ALREADY_HERE', emergencyId: open.id });
      const { lastEmergencyNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastEmergencyNo: { increment: 1 } }, select: { lastEmergencyNo: true } });
      const { id } = await tx.emergencyVisit.create({ data: { ...columns, patientId: patient.id, roughAge: unknown?.roughAge ?? null, emergencyNo: lastEmergencyNo }, select: { id: true } });
      if (trip) await tx.ambulanceTrip.updateMany({ where: { id: trip.id, patientId: null }, data: { patientId: patient.id } });
      return id;
    }));
  } catch (error) {
    const winner = error.code === 'P2002' || error instanceof ApiError ? await findRepeated() : null;
    if (winner) return winner.id;
    throw error;
  }
}

/** What assertEnds() has to know. */
const endingSelect = {
  patientId: true, appointmentId: true, seenAt: true, endedAt: true,
  patient: { select: { name: true, diedAt: true } },
  appointment: { select: { status: true, doctorId: true, doctor: { select: { name: true } }, paidBill: { select: { id: true, billNo: true } }, consultation: { select: { finishedAt: true } }, _count: { select: { labOrders: { where: { status: { not: 'CANCELLED' } } }, imagingOrders: { where: { status: { not: 'CANCELLED' } } } } } } },
};
const isOngoing = ({ endedAt }) => !endedAt;

/**
 * Lock a visit this person may see: the patient first, like everything about a patient.
 * Those who wait for a bed still lie here, so by default somebody goes on looking after them.
 */
async function lockVisit(tx, user, id, { isOpen = isStillThere } = {}) {
  await tx.$queryRaw`SELECT p.id FROM patients p JOIN emergency_visits e ON e.patient_id = p.id WHERE e.id = ${id} FOR NO KEY UPDATE OF p`;
  await tx.$queryRaw`SELECT id FROM emergency_visits WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
  const visit = await tx.emergencyVisit.findUnique({
    where: { id },
    select: {
      ...endingSelect,
      id: true, complaint: true, arrivedAt: true, fee: true, outcome: true, admissionId: true, isPoliceCase: true, policeNo: true, broughtBy: true,
      admission: { select: { status: true, admittedAt: true } },
    },
  });
  if (!isOpen(visit)) throw ended();
  return visit;
}

/**
 * Where they lie, who brought them and the police number are often known later. What was
 * told at the door stays, and what stood there about the police or who came with them is kept.
 */
export async function changeArrival(user, id, body) {
  await findEmergency(user, id);
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const data = {
    ...(body.place !== undefined && { place: readText(body, 'place', 'Where they are', { maxLength: 80 }) }),
    ...(body.broughtBy !== undefined && { broughtBy: readText(body, 'broughtBy', 'Who brought or sent them', { maxLength: 160 }) }),
    ...(body.isPoliceCase !== undefined && readPolice({ ...body, isPoliceCase: readFlag(body.isPoliceCase, 'Whether it is a police case') })),
  };
  await prisma.$transaction(async (tx) => {
    // The police number may come days later; a place means nothing once they have left.
    const { isPoliceCase, policeNo, broughtBy } = await lockVisit(tx, user, id, data.place === undefined ? { isOpen: () => true } : {});
    const before = { isPoliceCase, policeNo, broughtBy };
    // Nothing was said about the number: it is still the same case.
    if (data.isPoliceCase && body.policeNo === undefined) data.policeNo = policeNo;
    const isChanged = Object.keys(before).some((field) => data[field] !== undefined && data[field] !== before[field]);
    if (isChanged && (isPoliceCase || policeNo || broughtBy)) await tx.emergencyChange.create({ data: { ...before, visitId: id, reason, changedById: user.id } });
    await tx.emergencyVisit.update({ where: { id }, data });
  });
}

const READINGS = ['systolic', 'diastolic', 'pulse', 'temperature', 'oxygen', 'respiration', 'pain', 'weight', 'height'];

/** How urgent it is, with readings if they were taken: `{ priority, note, readings }`. Again later on; the earlier one stays. */
export async function triage(user, id, body) {
  await findEmergency(user, id);
  const priority = readChoice(body.priority, PRIORITIES, 'Choose a priority from 1 to 5');
  const note = readText(body, 'note', 'The note', { maxLength: 500 });
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const typed = body.readings && typeof body.readings === 'object' ? body.readings : {};
  const hasReadings = READINGS.some((field) => ![undefined, null, ''].includes(typed[field]));
  const readings = hasReadings ? readReadings(typed) : null;

  const visit = await prisma.$transaction(async (tx) => {
    const now = await lockVisit(tx, user, id);
    if (await tx.emergencyTriage.count({ where: { visitId: id, requestKey } })) return null;
    const vitals = readings && (await tx.vitalSigns.create({
      data: { ...readings, hospitalId: user.hospitalId, patientId: now.patientId, appointmentId: now.appointmentId, recordedById: user.id },
      select: { id: true },
    }));
    await tx.emergencyTriage.create({ data: { visitId: id, priority, note, requestKey, vitalSignsId: vitals?.id ?? null, createdById: user.id } });
    await tx.emergencyVisit.update({ where: { id }, data: { priority } });
    return now;
  });
  // Nobody should have to be looking at the board for this one.
  if (visit && priority === 1 && !visit.seenAt) {
    await notify(user, { roles: ['DOCTOR'], text: `Emergency: ${visit.patient.name} needs a doctor at once`, page: 'EMERGENCY', targetId: id, isUrgent: true });
  }
}

/**
 * The doctor who sends this has the patient now. `fromDoctorId` is who had them on the
 * screen (null: nobody), so that of two doctors at once the second is told and decides.
 */
export async function takePatient(user, id, body) {
  await findEmergency(user, id);
  const doctor = await findDoctor(user.hospitalId, user.id);
  const fromDoctorId = body.fromDoctorId ?? null;
  const setup = await readSetup(user.hospitalId);

  const { before, patient } = await prisma.$transaction(async (tx) => {
    const visit = await lockVisit(tx, user, id);
    const { appointment } = visit;
    if (appointment?.doctorId === user.id) return { patient: visit.patient };
    if (visit.patient.diedAt) throw ApiError.conflict("This patient's death is on record.", { code: 'PATIENT_DIED' });
    if ((appointment?.doctorId ?? null) !== fromDoctorId) {
      throw ApiError.conflict(appointment ? `${appointment.doctor.name} has this patient now.` : 'Nobody has this patient any more. Look again.', { code: 'TAKEN', doctorId: appointment?.doctorId ?? null });
    }
    const now = new Date();
    if (appointment) {
      await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${visit.appointmentId} FOR UPDATE`;
      await tx.appointment.update({ where: { id: visit.appointmentId }, data: { doctorId: user.id, departmentId: doctor.department?.id ?? null } });
      // Notes that aren't finished are finished, and signed, by whoever has the patient.
      await tx.consultation.updateMany({ where: { appointmentId: visit.appointmentId, finishedAt: null }, data: { doctorId: user.id } });
      // And the bed that was asked for is for a patient of theirs.
      await tx.admission.updateMany({ where: { appointmentId: visit.appointmentId, status: 'REQUESTED' }, data: { doctorId: user.id } });
    } else {
      const { id: appointmentId } = await tx.appointment.create({
        data: {
          hospitalId: user.hospitalId,
          patientId: visit.patientId,
          doctorId: user.id,
          departmentId: doctor.department?.id ?? null,
          startsAt: now,
          endsAt: new Date(now.getTime() + doctor.slotMinutes * 60 * 1000),
          // No token: they don't wait at the doctor's door.
          isWalkIn: true,
          status: 'CHECKED_IN',
          checkedInAt: visit.arrivedAt,
          checkedInById: user.id,
          calledAt: now,
          reason: visit.complaint,
          bookingCode: newBookingCode(),
          bookedById: user.id,
        },
        select: { id: true },
      });
      await tx.emergencyVisit.update({ where: { id }, data: { appointmentId, seenAt: visit.seenAt ?? now, fee: setup.fee ?? doctor.consultationFee } });
    }
    await tx.emergencyDoctor.create({ data: { visitId: id, doctorId: user.id } });
    return { before: appointment && { id: appointment.doctorId, name: appointment.doctor.name }, patient: visit.patient };
  });
  if (!before) return undefined;
  await notify(user, { to: [before.id], text: `${user.name} has taken over ${patient.name} in the emergency department`, page: 'EMERGENCY', targetId: id });
  return { message: `You have taken over ${patient.name} from ${before.name}` };
}

/**
 * Who the unknown patient is: `patientId` with a record of their own, which gets everything
 * written here (`reason`: how it is known), or their details if they were never here before.
 * The record may turn up after they were given a name.
 */
export async function identify(user, id, body) {
  const { patient, roughAge } = await findEmergency(user, id, { roughAge: true, patient: { select: { id: true, isUnknown: true, beganUnknown: true } } });
  if (body.patientId ? !patient.beganUnknown : !patient.isUnknown) throw ApiError.conflict('This patient is no longer unknown.', { code: 'NOT_UNKNOWN' });
  if (body.patientId) {
    const toId = readId(body.patientId, 'Choose a patient');
    const reason = readText(body, 'reason', 'How you know who it is', { maxLength: 255, required: true });
    const { from, to } = await joinPatients(user, patient.id, toId, { reason, roughAge, anyway: body.anyway });
    return { message: `Patient ${from.patientNo} was joined to patient ${to.patientNo}, ${to.name}` };
  }
  const { name, gender, phone, dateOfBirth, address, nationalId } = body.patient ?? {};
  const known = await withFewDetails(() => updatePatient(user.hospitalId, patient.id, { name: name ?? '', gender, phone, dateOfBirth, address, nationalId, anyway: body.anyway }));
  await prisma.patient.updateMany({ where: { id: patient.id, hospitalId: user.hospitalId }, data: { isUnknown: false } });
  return { message: `The unknown patient is ${known.name}` };
}

const LEAVES = ['HOME', 'REFERRED', 'AGAINST_ADVICE'];
const NEEDS_NOTE = { REFERRED: 'Where they go', AGAINST_ADVICE: 'The reason' };

/** Whether a doctor who had the patient wrote anything about them, or asked for a bed. Pressing "take" alone is not seeing them. */
async function wasTreated(db, { id, patientId, appointmentId, seenAt }) {
  if (!appointmentId) return false;
  const doctors = (await db.emergencyDoctor.findMany({ where: { visitId: id }, select: { doctorId: true } })).map((row) => row.doctorId);
  const written = { patientId, createdAt: { gte: seenAt } };
  const counts = await Promise.all([
    db.vitalSigns.count({ where: { ...written, recordedById: { in: doctors } } }),
    db.allergy.count({ where: { ...written, addedById: { in: doctors } } }),
    db.patientNote.count({ where: { ...written, writtenById: { in: doctors } } }),
    db.admission.count({ where: { appointmentId, status: { in: ['REQUESTED', 'ADMITTED'] } } }),
  ]);
  return counts.some(Boolean);
}

/** Refuse an outcome that doesn't fit what is on record. */
async function assertEnds(db, user, outcome, visit) {
  const { appointment, patient } = visit;
  if (outcome === 'LEFT_UNSEEN') {
    if (patient.diedAt) throw ApiError.conflict("This patient's death is on record.", { code: 'PATIENT_DIED' });
    if (appointment && (appointment.consultation || appointment.status !== 'CHECKED_IN' || appointment._count.labOrders || appointment._count.imagingOrders || (await wasTreated(db, visit)))) {
      throw ApiError.conflict(`${appointment.doctor.name} has begun to treat this patient, so they were seen.`, { code: 'WAS_SEEN' });
    }
    return;
  }
  if (!permissionsOf(user.role).includes('consultation:write')) throw ApiError.forbidden('Only a doctor can say how this ended', { code: 'NOT_ALLOWED' });
  if (outcome === 'DIED') {
    if (!patient.diedAt) throw ApiError.conflict("Write the death in the patient's record first", { code: 'NO_DEATH' });
    return;
  }
  if (patient.diedAt) throw ApiError.conflict("This patient's death is on record.", { code: 'PATIENT_DIED' });
  if (appointment?.doctorId !== user.id) throw ApiError.conflict('Take the patient first.', { code: 'NOT_YOURS' });
  // A bed can't wait for paperwork. Everyone else leaves with what the doctor wrote.
  if (outcome !== 'ADMITTED' && appointment.status !== 'COMPLETED') throw ApiError.conflict('Finish the notes of the visit first.', { code: 'NOT_FINISHED' });
}

/** How it ended: `{ outcome, note }`; with ADMITTED also what requestAdmission() takes, if no bed was asked for yet. */
export async function endEmergency(user, id, body) {
  const outcome = readChoice(body.outcome, Object.values(EmergencyOutcome), 'Choose how it ended');
  const note = readText(body, 'note', NEEDS_NOTE[outcome] ?? 'The note', { maxLength: 255, required: Boolean(NEEDS_NOTE[outcome]) });
  const found = await findEmergency(user, id, { ...endingSelect, id: true });
  if (found.endedAt) throw ended();
  await assertEnds(prisma, user, outcome, found);

  const findBed = (db, patientId) => db.admission.findFirst({ where: { patientId, status: { in: ['REQUESTED', 'ADMITTED'] } }, select: { id: true, appointmentId: true } });
  if (outcome === 'ADMITTED' && !(await findBed(prisma, found.patientId))) {
    await requestAdmission(user, found, { note: body.bedNote, urgency: body.urgency ?? 'EMERGENCY', expectedDays: body.expectedDays });
  }

  const { refund, surgeries, blood } = await prisma.$transaction(async (tx) => {
    const visit = await lockVisit(tx, user, id, { isOpen: isOngoing });
    await assertEnds(tx, user, outcome, visit);
    // The desk may give the bed or cancel it at this very moment.
    const asked = await findBed(tx, visit.patientId);
    const bed = asked && { ...asked, ...(await lockStay(tx, user, asked.id)) };
    let surgeries = [];
    if (outcome === 'ADMITTED' && !['REQUESTED', 'ADMITTED'].includes(bed?.status)) throw ApiError.conflict('The bed was cancelled just now. Ask for one again.', { code: 'NO_BED' });
    if (LEAVES.includes(outcome) && bed) {
      if (bed.status === 'ADMITTED') throw ApiError.conflict('This patient has been given a bed already. Say that they stay in the hospital.', { code: 'HAS_BED' });
      // Nobody should go on looking for one.
      if (bed.status === 'REQUESTED' && bed.appointmentId === visit.appointmentId) surgeries = await cancelLocked(tx, user, bed, 'Left the emergency department instead');
    }
    const leaves = outcome === 'LEFT_UNSEEN' && visit.appointmentId;
    if (leaves) {
      const { count } = await tx.appointment.updateMany({ where: { id: visit.appointmentId, status: 'CHECKED_IN', consultation: null }, data: { status: 'CANCELLED', cancelReason: 'Left without being seen' } });
      if (!count) throw ApiError.conflict('The doctor has just begun to treat this patient.', { code: 'WAS_SEEN' });
    }
    await tx.emergencyEnd.create({ data: { visitId: id, outcome, note: outcome === 'ADMITTED' || outcome === 'DIED' ? null : note, endedById: user.id } });
    await tx.emergencyVisit.update({
      where: { id },
      data: { outcome, endedAt: new Date(), ...(outcome === 'ADMITTED' ? { admissionId: bed.id } : { place: null, admissionId: null }), ...(leaves && { appointmentId: null, seenAt: null, fee: null }) },
    });
    // Recording a death has ended it already. Somebody with a bed still gets what was asked for.
    const goesHome = !['ADMITTED', 'DIED'].includes(outcome) && !(await tx.admission.count({ where: { patientId: visit.patientId, status: 'ADMITTED' } }));
    return { refund: leaves ? visit.appointment.paidBill : null, surgeries, blood: goesHome ? await endBloodOf(tx, user, visit.patientId, 'has left the hospital') : null };
  });
  await tellCancelled(user, surgeries);
  if (blood) await tellBloodEnded(user, blood);
  if (refund) await tellOfRefund(user, found.patient.name, refund);
}

const TAKE_BACK_HOURS = 24;

/**
 * It was written by mistake, or the patient came back through the door: they are here
 * again. Not after a day: then it is another visit, and the record is not opened to everybody again.
 * But when the bed they were to get was cancelled they never left, however long they had waited for it.
 */
export async function takeBackEnd(user, id, body) {
  await findEmergency(user, id);
  const undoReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await prisma.$transaction(async (tx) => {
    const visit = await lockVisit(tx, user, id, { isOpen: () => true });
    if (!visit.endedAt) throw ApiError.conflict('This emergency visit has not ended.', { code: 'NOT_ENDED' });
    if (visit.outcome !== 'LEFT_UNSEEN' && !permissionsOf(user.role).includes('consultation:write')) throw ApiError.forbidden('Only a doctor can take this back', { code: 'NOT_ALLOWED' });
    if (!isStillThere(visit) && !gotNoBed(visit) && visit.endedAt.getTime() < Date.now() - TAKE_BACK_HOURS * HOUR) throw ApiError.conflict('This ended more than a day ago. Write down a new arrival if the patient is here.', { code: 'TOO_LATE' });
    if (await tx.emergencyVisit.count({ where: { patientId: visit.patientId, endedAt: null } })) throw ApiError.conflict('This patient has come back since, and is here with a new visit.', { code: 'ALREADY_HERE' });
    await tx.emergencyEnd.updateMany({ where: { visitId: id, undoneAt: null }, data: { undoneAt: new Date(), undoneById: user.id, undoReason } });
    await tx.emergencyVisit.update({ where: { id }, data: { outcome: null, endedAt: null, admissionId: null } });
  });
}
