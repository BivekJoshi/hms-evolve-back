import { ConsentKind, DeathPlace, ProblemEnd, ResuscitationChoice, WarningKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { localDay, toDateColumn } from '../../utils/localTime.js';
import { readChoice, readComingDay, readFlag, readMoment, readPastDay, readText, readWholeNumber } from '../../utils/readBody.js';
import { tellOfRefund } from './appointment.service.js';
import { endBloodOf, tellBloodEnded } from './bloodRequest.service.js';
import { notify } from './notice.service.js';
import { findRecord } from './patientAccess.service.js';
import { cancelPlanned, tellCancelled } from './surgery.service.js';
import { dropAllergy, noteAllergy } from './vitals.service.js';

/**
 * The medical part of a patient's record. Nothing is edited: what was wrong is
 * closed, with who did it, and written again.
 */

/** Columns every new entry has. */
const entry = (user, patientId) => ({ hospitalId: user.hospitalId, patientId });
const asColumn = (day) => day && toDateColumn(day);

/** Close an entry that is still open, or say it is not there. */
async function close(table, where, data, message) {
  const { count } = await table.updateMany({ where, data });
  if (!count) throw ApiError.notFound(message);
}

/** Two people writing down the same thing take turns, so that the second sees the first. */
const inTurn = (patientId, write) =>
  prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
    await write(tx);
  });

// Allergies, outside a visit

export async function addAllergy(user, patientId, body) {
  await findRecord(user, patientId);
  await noteAllergy(user, patientId, body);
}

export async function removeAllergy(user, patientId, id) {
  await findRecord(user, patientId);
  await dropAllergy(user, patientId, id);
}

// Long-term problems: doctors

export async function addProblem(user, patientId, body) {
  await findRecord(user, patientId);
  const name = readText(body, 'name', 'The problem', { maxLength: 200, required: true });
  const code = readText(body, 'code', 'The ICD-10 code', { maxLength: 12 })?.toUpperCase() ?? null;
  if (code && !/^[A-Z]\d[0-9A-Z](\.[0-9A-Z]{1,4})?$/.test(code)) throw ApiError.badRequest('The ICD-10 code looks like E11 or E11.9');
  const since = asColumn(readPastDay(body, 'since', 'When it began'));
  const note = readText(body, 'note', 'Note', { maxLength: 500 });
  await inTurn(patientId, async (tx) => {
    if (await tx.problem.count({ where: { patientId, closedAt: null, name: { equals: name, mode: 'insensitive' } } })) {
      throw ApiError.conflict(`${name} is already on the list`);
    }
    await tx.problem.create({ data: { ...entry(user, patientId), name, code, since, note, addedById: user.id } });
  });
}

export async function closeProblem(user, patientId, id, body) {
  await findRecord(user, patientId);
  const closedAs = readChoice(body.closedAs, Object.values(ProblemEnd), 'Choose whether it is over or was a mistake');
  const closedNote = readText(body, 'note', 'Note', { maxLength: 255 });
  await close(prisma.problem, { id, patientId, closedAt: null }, { closedAt: new Date(), closedById: user.id, closedAs, closedNote }, 'This problem is not open any more');
}

// Vaccinations

export async function addVaccination(user, patientId, body) {
  const patient = await findRecord(user, patientId);
  const givenOn = readPastDay(body, 'givenOn', 'The day it was given');
  if (!givenOn) throw ApiError.badRequest('Enter the day it was given');
  if (patient.dateOfBirth && givenOn < patient.dateOfBirth) throw ApiError.badRequest('The day it was given is before the patient was born');
  const nextDueOn = readComingDay(body, 'nextDueOn', 'The next dose');
  const vaccination = {
    vaccine: readText(body, 'vaccine', 'Vaccine', { maxLength: 120, required: true }),
    doseNo: body.doseNo ? readWholeNumber(body.doseNo, 'Dose', { min: 1, max: 20 }) : null,
    givenOn: toDateColumn(givenOn),
    givenHere: readFlag(body.givenHere, 'Given here'),
    batchNo: readText(body, 'batchNo', 'Batch number', { maxLength: 60 }),
    site: readText(body, 'site', 'Where it went in', { maxLength: 60 }),
    nextDueOn: asColumn(nextDueOn),
    note: readText(body, 'note', 'Note', { maxLength: 255 }),
  };
  // The same dose twice is a second click or a second person writing it down.
  await inTurn(patientId, async (tx) => {
    const known = await tx.vaccination.count({
      where: { patientId, removedAt: null, givenOn: vaccination.givenOn, vaccine: { equals: vaccination.vaccine, mode: 'insensitive' } },
    });
    if (known) throw ApiError.conflict(`${vaccination.vaccine} is already written down for that day`);
    await tx.vaccination.create({ data: { ...vaccination, ...entry(user, patientId), addedById: user.id } });
  });
}

export async function removeVaccination(user, patientId, id, body) {
  await findRecord(user, patientId);
  const removeReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await close(prisma.vaccination, { id, patientId, removedAt: null }, { removedAt: new Date(), removedById: user.id, removeReason }, 'Vaccination not found');
}

// Warnings

export async function addWarning(user, patientId, body) {
  await findRecord(user, patientId);
  const kind = readChoice(body.kind, Object.values(WarningKind), 'Choose what the warning is about');
  const detail = readText(body, 'detail', 'What to do', { maxLength: 255, required: true });
  const untilDay = asColumn(readComingDay(body, 'untilDay', 'The last day'));
  await prisma.patientWarning.create({ data: { ...entry(user, patientId), kind, detail, untilDay, addedById: user.id } });
}

export async function endWarning(user, patientId, id) {
  await findRecord(user, patientId);
  await close(prisma.patientWarning, { id, patientId, endedAt: null }, { endedAt: new Date(), endedById: user.id }, 'This warning has already ended');
}

// What to do if the heart or breathing stops: doctors

export async function decideResuscitation(user, patientId, body) {
  await findRecord(user, patientId);
  const choice = readChoice(body.choice, Object.values(ResuscitationChoice), 'Choose what to do');
  const discussedWith = readText(body, 'discussedWith', 'Who it was talked over with', { maxLength: 255, required: true });
  const reason = readText(body, 'reason', 'Reason', { maxLength: 500, required: true });
  await prisma.resuscitation.create({ data: { ...entry(user, patientId), choice, discussedWith, reason, decidedById: user.id } });
}

// Consents

export async function takeConsent(user, patientId, body) {
  const patient = await findRecord(user, patientId);
  const isGiven = readFlag(body.isGiven, 'The answer');
  const byPatient = body.byPatient === true;
  const consent = {
    kind: readChoice(body.kind, Object.values(ConsentKind), 'Choose what it is for'),
    detail: readText(body, 'detail', 'What was explained', { maxLength: 500, required: true }),
    isGiven,
    givenBy: byPatient ? patient.name : readText(body, 'givenBy', 'Who decided', { maxLength: 160, required: true }),
    relation: byPatient ? null : readText(body, 'relation', 'Relation', { maxLength: 60, required: true }),
    untilDay: isGiven ? asColumn(readComingDay(body, 'untilDay', 'The last day')) : null,
  };
  await prisma.consent.create({ data: { ...consent, ...entry(user, patientId), takenById: user.id } });
}

export async function withdrawConsent(user, patientId, id, body) {
  await findRecord(user, patientId);
  const withdrawReason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  await close(
    prisma.consent,
    { id, patientId, isGiven: true, withdrawnAt: null },
    { withdrawnAt: new Date(), withdrawnById: user.id, withdrawReason },
    'There is no consent here to take back',
  );
}

// A death: doctors

/**
 * Nothing new can be booked from then on. Bookings, a bed asked for and planned
 * operations are cancelled with it; a patient in a bed is still discharged by the
 * front desk, which makes the final bill.
 */
export async function recordDeath(user, patientId, body) {
  const patient = await findRecord(user, patientId);
  const diedAt = readMoment(body.diedAt, 'The time of death');
  if (diedAt > new Date()) throw ApiError.badRequest("The time of death can't be in the future");
  if (patient.dateOfBirth && diedAt < toDateColumn(patient.dateOfBirth)) throw ApiError.badRequest('The time of death is before the patient was born');
  const death = {
    diedAt,
    place: readChoice(body.place, Object.values(DeathPlace), 'Choose where the patient died'),
    cause: readText(body, 'cause', 'Cause of death', { maxLength: 500, required: true }),
    isPoliceCase: body.isPoliceCase === true,
    toldTo: readText(body, 'toldTo', 'Who was told', { maxLength: 255 }),
    note: readText(body, 'note', 'Note', { maxLength: 500 }),
  };
  const reason = 'The patient has died';

  const { paid, waiting, surgeries, blood } = await prisma.$transaction(async (tx) => {
    // Waits for a booking being made now, and makes the next one wait (patientBooking.service.js).
    const [{ died_at: known }] = await tx.$queryRaw`SELECT died_at FROM patients WHERE id = ${patientId} FOR UPDATE`;
    if (known) throw ApiError.conflict("This patient's death is already on record.", { code: 'PATIENT_DIED' });
    await tx.death.create({ data: { ...death, ...entry(user, patientId), recordedById: user.id } });
    await tx.patient.update({ where: { id: patientId }, data: { diedAt } });
    const open = await tx.appointment.findMany({
      where: { patientId, OR: [{ status: 'BOOKED' }, { status: 'CHECKED_IN', tokenDay: toDateColumn(localDay()) }] },
      select: { id: true, status: true, tokenNo: true, doctorId: true, doctor: { select: { name: true } }, paidBill: { select: { id: true, billNo: true } } },
    });
    await tx.appointment.updateMany({ where: { patientId, status: 'BOOKED' }, data: { status: 'CANCELLED', cancelReason: reason } });
    await tx.admission.updateMany({ where: { patientId, status: 'REQUESTED' }, data: { status: 'CANCELLED', cancelReason: reason } });
    const surgeries = await cancelPlanned(tx, user, { admission: { patientId } }, reason);
    // A summary written before said how they would leave.
    await tx.admission.updateMany({ where: { patientId, status: 'ADMITTED', readyAt: { not: null } }, data: { outcome: 'DIED', outcomeNote: null } });
    await tx.referral.updateMany({ where: { patientId, status: { in: ['SENT', 'ACCEPTED'] }, toDoctorId: { not: null } }, data: { status: 'CANCELLED' } });
    const blood = await endBloodOf(tx, user, patientId, 'has died', { mayRun: true });
    return { surgeries, blood, paid: open.filter(({ status, paidBill }) => status === 'BOOKED' && paidBill), waiting: open.filter(({ status }) => status === 'CHECKED_IN') };
  });

  await tellCancelled(user, surgeries);
  await tellBloodEnded(user, blood);
  for (const { paidBill } of paid) await tellOfRefund(user, patient.name, paidBill);
  // Not while the family waits: the number isn't called any more, and the desk ends the visit.
  for (const { id, tokenNo, doctor, doctorId } of waiting) {
    const text = `${patient.name} has died while waiting for ${doctor.name} with token ${tokenNo}. The number won't be called.`;
    await notify(user, { roles: ['RECEPTIONIST'], to: [doctorId], text, page: 'APPOINTMENT', targetId: id });
  }
}

/** Written by mistake, such as in the wrong record. What was cancelled with it has to be booked again. */
export async function cancelDeath(user, patientId, body) {
  await findRecord(user, patientId);
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR UPDATE`;
    await close(tx.death, { patientId, cancelledAt: null }, { cancelledAt: new Date(), cancelledById: user.id, cancelReason }, 'There is no death on record');
    await tx.patient.update({ where: { id: patientId }, data: { diedAt: null } });
    // The doctor says again how they leave, with a new summary.
    await tx.admission.updateMany({ where: { patientId, status: 'ADMITTED', outcome: 'DIED' }, data: { readyAt: null, outcome: null, outcomeNote: null } });
  });
}
