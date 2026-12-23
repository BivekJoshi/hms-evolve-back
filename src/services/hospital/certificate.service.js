import { CertificateKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { cleanBookingCode, newBookingCode } from '../../utils/bookingCode.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, onDay, toDateColumn } from '../../utils/localTime.js';
import { countDays, moveDay } from '../../utils/payMath.js';
import { paginate } from '../../utils/pagination.js';
import { assertSameAgain } from '../../utils/sentTwice.js';
import { isId, readChoice, readDay, readId, readPastDay, readText } from '../../utils/readBody.js';
import { readLetterhead } from './letterhead.service.js';
import { searchPatients } from './patient.service.js';
import { findRecord, patientsOf, whichCanOpen, worksWith } from './patientAccess.service.js';

/**
 * Certificates: sick leave, fit for work, here today, a birth, a death, or in the
 * doctor's own words. A doctor writes them. Once written one is never changed, only
 * cancelled, and it keeps the names and facts of its day (`paper`). The front desk and
 * the nurses open and print those the doctor said they may, until one is cancelled; of
 * the others they see the number, the day and the doctor, and not what it is about.
 */

const LONGEST_LEAVE = 366;
const by = { select: { id: true, name: true } };
const select = {
  id: true, certificateNo: true, code: true, kind: true, title: true, fromDay: true, toDay: true, fitFor: true, text: true, paper: true, othersMayPrint: true,
  createdAt: true, cancelledAt: true, cancelReason: true, issuedBy: by, cancelledBy: by,
  patient: { select: { id: true, patientNo: true, name: true } },
  baby: { select: { birth: { select: { cancelledAt: true } } } },
  death: { select: { cancelledAt: true } },
};

/** What it was written from has been taken back or put right since. */
const isOutdated = ({ baby, death }) => Boolean(baby?.birth.cancelledAt || death?.cancelledAt);

/** `canOpen`: whether this person may open the patient's record. */
function toCertificate(user, { baby, death, issuedBy, cancelledBy, ...row }, canOpen) {
  // Cancelling closes it to the others: it may be what was wrong with it.
  const mayRead = issuedBy.id === user.id || (canOpen && (worksWith(user).isDoctor || (row.othersMayPrint && !row.cancelledAt)));
  const { id, certificateNo, createdAt, cancelledAt, patient } = row;
  const known = { id, certificateNo, createdAt, cancelledAt, patient: { ...patient, canOpen }, issuedBy: issuedBy.name, mayRead };
  if (!mayRead) return known;
  return {
    ...row,
    ...known,
    fromDay: fromDateColumn(row.fromDay),
    toDay: fromDateColumn(row.toDay),
    cancelledBy: cancelledBy?.name ?? null,
    isOutdated: isOutdated({ baby, death }),
    mayCancel: !cancelledAt && worksWith(user).isDoctor,
  };
}

/** In a list: what kind it is, not what it says. Opening one is written into the audit log. */
function toRow(certificate) {
  const { id, certificateNo, createdAt, cancelledAt, patient, issuedBy, mayRead, kind, title, isOutdated: outdated, mayCancel } = certificate;
  return { id, certificateNo, createdAt, cancelledAt, patient, issuedBy, mayRead, ...(mayRead && { kind, title, isOutdated: outdated, mayCancel }) };
}

/** Certificates this person may know of: of the patients they may open, and those they wrote. */
const within = (user) => ({ hospitalId: user.hospitalId, OR: [{ patient: patientsOf(user) }, { issuedById: user.id }] });

/** Newest first. */
export async function listCertificates(user, query) {
  const search = typeof query.search === 'string' ? query.search.trim() : '';
  const number = Number(search);
  const where = { AND: [within(user), search ? { OR: [{ patient: searchPatients({ search }) }, ...(isId(number) ? [{ certificateNo: number }] : [])] } : {}] };
  const page = await paginate(query, {
    count: () => prisma.certificate.count({ where }),
    find: (range) => prisma.certificate.findMany({ where, select, ...range, orderBy: { id: 'desc' } }),
  });
  const open = await whichCanOpen(user, page.rows.map((row) => row.patient.id));
  return { ...page, rows: page.rows.map((row) => toRow(toCertificate(user, row, open.has(row.patient.id)))) };
}

/** One, with the hospital's letterhead, to print it. */
export async function openCertificate(user, id) {
  const row = await prisma.certificate.findFirst({ where: { AND: [within(user), { id }] }, select });
  if (!row) throw ApiError.notFound('Certificate not found');
  const certificate = toCertificate(user, row, (await whichCanOpen(user, [row.patient.id])).size > 0);
  if (!certificate.mayRead) throw ApiError.forbidden(`Only a doctor can open this certificate. Ask ${certificate.issuedBy}.`, { code: 'DOCTORS_ONLY' });
  return { certificate, hospital: await readLetterhead(user.hospitalId) };
}

/** Whether a paper is genuine, by the code on it: whose it is, who wrote it and when, and whether it still counts. */
export async function checkCertificate(user, typed) {
  const code = cleanBookingCode(typed);
  const row = code && (await prisma.certificate.findUnique({ where: { hospitalId_code: { hospitalId: user.hospitalId, code } }, select }));
  if (!row) throw ApiError.notFound('No certificate of this hospital has this code');
  // Also to whoever may not read it: the paper in their hand no longer agrees with the record.
  return { ...toCertificate(user, row, (await whichCanOpen(user, [row.patient.id])).size > 0), isOutdated: isOutdated(row) };
}

/** Whether the patient was here that day: seen, checked in, in a bed or treated in the emergency department. */
async function wasHere(user, patientId, day) {
  const { gte, lt } = onDay(day);
  const ofPatient = { hospitalId: user.hospitalId, patientId };
  const [visits, stays, emergencies] = await Promise.all([
    prisma.appointment.count({ where: { ...ofPatient, status: { in: ['CHECKED_IN', 'COMPLETED'] }, startsAt: { gte, lt } } }),
    prisma.admission.count({ where: { ...ofPatient, status: { in: ['ADMITTED', 'DISCHARGED'] }, admittedAt: { lt }, OR: [{ dischargedAt: null }, { dischargedAt: { gte } }] } }),
    prisma.emergencyVisit.count({ where: { ...ofPatient, seenAt: { lt }, OR: [{ endedAt: null }, { endedAt: { gte } }] } }),
  ]);
  return visits + stays + emergencies > 0;
}

/** Living babies born here to this patient, and the patient's own birth. */
const babiesOf = (user, patientId) => ({ hospitalId: user.hospitalId, isAlive: true, birth: { cancelledAt: null }, OR: [{ patientId }, { birth: { pregnancy: { patientId } } }] });
const deathOf = (user, patientId) => ({ hospitalId: user.hospitalId, patientId, cancelledAt: null });

/** The section of a patient's page, with what a doctor can certify. The others open one to read it (openCertificate). */
export async function readCertificates(user, patientId) {
  await findRecord(user, patientId);
  const { isDoctor } = worksWith(user);
  const [rows, babies, deaths, isHereToday] = await Promise.all([
    prisma.certificate.findMany({ where: { hospitalId: user.hospitalId, patientId }, select, orderBy: { id: 'desc' } }),
    isDoctor ? prisma.baby.findMany({ where: babiesOf(user, patientId), select: { id: true, babyNo: true, bornAt: true, sex: true, patient: { select: { name: true } } }, orderBy: [{ birth: { bornAt: 'desc' } }, { babyNo: 'asc' }] }) : [],
    isDoctor ? prisma.death.count({ where: deathOf(user, patientId) }) : 0,
    isDoctor && wasHere(user, patientId, localDay()),
  ]);
  return {
    rows: rows.map((row) => toCertificate(user, row, true)).map((row) => (isDoctor ? row : toRow(row))),
    canCertify: isDoctor ? { babies: babies.map(({ patient, ...baby }) => ({ ...baby, name: patient?.name ?? null })), death: deaths > 0, isHereToday } : null,
  };
}

/** Catches a wrong year, such as a Nepali one, which would stand on the paper for good. */
function readNearDay(value, label) {
  const day = readDay(value, label);
  if (day < moveDay(localDay(), -LONGEST_LEAVE) || day > moveDay(localDay(), LONGEST_LEAVE)) throw ApiError.badRequest(`Check the date: ${label.toLowerCase()} is more than a year from today`);
  return day;
}

/** What each kind needs. `facts` go on the paper as they are today. */
const READ = {
  SICK_LEAVE: (user, patient, body) => {
    const fromDay = readNearDay(body.fromDay, 'The first day');
    const toDay = readDay(body.toDay, 'The last day');
    if (toDay < fromDay) throw ApiError.badRequest('The last day is before the first');
    if (countDays(fromDay, toDay) > LONGEST_LEAVE) throw ApiError.badRequest('Check the days: this is more than a year');
    return { fromDay, toDay };
  },
  FIT: (user, patient, body) => ({
    fitFor: readText(body, 'fitFor', 'What the patient is fit for', { maxLength: 120, required: true }),
    fromDay: body.fromDay ? readNearDay(body.fromDay, 'The first day') : localDay(),
  }),
  ATTENDED: async (user, patient, body) => {
    const fromDay = readPastDay(body, 'fromDay', 'The day') ?? localDay();
    if (!(await wasHere(user, patient.id, fromDay))) throw ApiError.conflict('There is no visit or stay of this patient on that day.', { code: 'NOT_HERE_THEN' });
    return { fromDay };
  },
  BIRTH: async (user, patient, body) => {
    const id = readId(Number(body.babyId), 'Choose the baby');
    const baby = await prisma.baby.findFirst({
      where: { ...babiesOf(user, patient.id), id },
      select: { bornAt: true, sex: true, weight: true, length: true, patient: { select: { name: true } }, birth: { select: { pregnancy: { select: { patient: { select: { name: true, address: true } } } } } } },
    });
    if (!baby) throw ApiError.notFound('No living baby with this number was born to this patient here');
    const { patient: child, birth, ...facts } = baby;
    const mother = birth.pregnancy.patient;
    return { babyId: id, facts: { birth: { ...facts, childName: child?.name ?? null, motherName: mother.name, motherAddress: mother.address } } };
  },
  DEATH: async (user, patient, body) => {
    const death = await prisma.death.findFirst({ where: deathOf(user, patient.id), select: { id: true, diedAt: true, place: true, cause: true } });
    if (!death) throw ApiError.conflict('There is no death on record for this patient.', { code: 'NO_DEATH' });
    const { id, cause, ...facts } = death;
    return { deathId: id, facts: { death: { ...facts, cause: body.withCause === true ? cause : null } } };
  },
  OTHER: () => ({}),
};

async function newCode(tx, hospitalId) {
  for (;;) {
    const code = newBookingCode();
    if (!(await tx.certificate.count({ where: { hospitalId, code } }))) return code;
  }
}

/** Write one under the hospital's next number. The same `requestKey` again writes it once. */
export async function issueCertificate(user, patientId, body) {
  const patient = await findRecord(user, patientId);
  const { hospitalId } = user;
  const kind = readChoice(body.kind, Object.values(CertificateKind), 'Choose the kind of certificate');
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const isOther = kind === 'OTHER';
  const title = isOther ? readText(body, 'title', 'What the paper is called', { maxLength: 160, required: true }) : null;
  const text = readText(body, 'text', isOther ? 'What it says' : 'What to add', { maxLength: 2000, required: isOther });
  const { facts, fromDay, toDay, ...rest } = await READ[kind](user, patient, body);
  const doctor = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true, doctorProfile: { select: { qualification: true, registrationNo: true } } } });
  const { name, patientNo, gender, dateOfBirth, address } = patient;
  const paper = { patient: { name, patientNo, gender, dateOfBirth, address }, doctor: { name: doctor.name, ...doctor.doctorProfile }, ...facts };

  await prisma.$transaction(async (tx) => {
    // Raised first: it holds the hospital's row, so a second click waits here and then finds the first.
    const { lastCertificateNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastCertificateNo: { increment: 1 } }, select: { lastCertificateNo: true } });
    const sent = await tx.certificate.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } } });
    if (sent) {
      const { babyId = null, deathId = null, fitFor = null } = rest;
      assertSameAgain(sent, { patientId, kind, title, text, babyId, deathId, fitFor, othersMayPrint: body.othersMayPrint === true, fromDay: fromDay && toDateColumn(fromDay), toDay: toDay && toDateColumn(toDay) });
      assertSameAgain(sent.paper.death, { cause: facts?.death?.cause });
      await tx.hospital.update({ where: { id: hospitalId }, data: { lastCertificateNo: { decrement: 1 } } });
      return;
    }
    await tx.certificate.create({
      data: {
        ...rest, kind, title, text, paper, requestKey, hospitalId, patientId, issuedById: user.id,
        fromDay: fromDay && toDateColumn(fromDay), toDay: toDay && toDateColumn(toDay),
        othersMayPrint: body.othersMayPrint === true, certificateNo: lastCertificateNo, code: await newCode(tx, hospitalId),
      },
    });
  });
}

/**
 * Any doctor of the patient can take one back, as whoever wrote it may have left. Whoever
 * wrote it always can, also when the patient has gone home and is no longer theirs. It
 * still prints, with CANCELLED across it. `patientId` if it is done on the patient's page.
 */
export async function cancelCertificate(user, patientId, id, body) {
  if (patientId) await findRecord(user, patientId);
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const row = await prisma.certificate.findFirst({ where: { AND: [within(user), { id, ...(patientId && { patientId }) }] }, select: { id: true } });
  if (!row) throw ApiError.notFound('Certificate not found');
  const { count } = await prisma.certificate.updateMany({ where: { id, cancelledAt: null }, data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason } });
  if (!count) throw ApiError.conflict('This certificate is already cancelled.', { code: 'CANCELLED' });
}
