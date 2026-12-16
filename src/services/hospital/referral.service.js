import { patientSelect } from '../../lib/selects.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readId, readText } from '../../utils/readBody.js';
import { findDoctor } from './doctor.service.js';
import { notify } from './notice.service.js';
import { toPatient } from './patient.service.js';
import { findRecord, worksWith } from './patientAccess.service.js';
import { stillToBook } from './patientBooking.service.js';

/**
 * One doctor asking another to see a patient. To a doctor of this hospital it is
 * answered here, and opens the patient's record for them. To anywhere else it is
 * a printed letter, and the answer is written down when it comes back.
 */

const doctor = { select: { id: true, name: true, doctorProfile: { select: { specialty: true, qualification: true, registrationNo: true } } } };
const toDoctor = (row) => row && { id: row.id, name: row.name, ...row.doctorProfile };

export const referralSelect = {
  id: true, referralNo: true, toPlace: true, reason: true, summary: true, isUrgent: true, status: true, reply: true, answeredAt: true, createdAt: true,
  fromDoctor: doctor, toDoctor: doctor, appointment: { select: { startsAt: true, status: true } },
};

export const toReferral = (user, { fromDoctor, toDoctor: to, appointment, ...referral }) => ({
  ...referral,
  from: toDoctor(fromDoctor),
  to: toDoctor(to),
  isFromMe: fromDoctor.id === user.id,
  isToMe: to?.id === user.id,
  visitAt: appointment && !['CANCELLED', 'NO_SHOW'].includes(appointment.status) ? appointment.startsAt : null,
});

/** The lists a person works through. `open` ones still need something from someone. */
const LISTS = {
  IN: (user) => ({ toDoctorId: user.id, status: { in: ['SENT', 'ACCEPTED'] } }),
  OUT: (user) => ({ fromDoctorId: user.id }),
  BOOK: () => stillToBook,
};

/** Referrals to me, from me, or for the front desk those that need a booking. */
export async function listReferrals(user, query) {
  const { isDoctor, isDesk } = worksWith(user);
  const allowed = [...(isDoctor ? ['IN', 'OUT'] : []), ...(isDesk ? ['BOOK'] : [])];
  if (!allowed.length) return { rows: [], total: 0, page: 1, pageSize: 0, counts: {} };
  const list = allowed.includes(query.list) ? query.list : allowed[0];
  const whereOf = (name) => ({ hospitalId: user.hospitalId, ...LISTS[name](user) });
  const where = whereOf(list);

  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.referral.count({ where }),
      find: (range) =>
        prisma.referral.findMany({
          where,
          ...range,
          select: { ...referralSelect, patient: { select: patientSelect } },
          // Waiting work has the urgent and oldest first; what I sent, the newest.
          orderBy: list === 'OUT' ? { id: 'desc' } : [{ isUrgent: 'desc' }, { id: 'asc' }],
        }),
    }),
    ...allowed.map((name) => prisma.referral.count({ where: whereOf(name) })),
  ]);
  const rows = page.rows.map(({ patient, ...row }) => {
    const referral = { ...toReferral(user, row), patient: toPatient(patient) };
    // The desk books the visit, and doesn't read why.
    return isDoctor ? referral : { id: referral.id, referralNo: referral.referralNo, isUrgent: referral.isUrgent, createdAt: referral.createdAt, to: referral.to, patient: referral.patient };
  });
  return { ...page, rows, list, counts: Object.fromEntries(allowed.map((name, i) => [name, counts[i]])) };
}

/** The other doctors of the hospital. */
export async function listColleagues(user) {
  const doctors = await prisma.user.findMany({
    where: { hospitalId: user.hospitalId, role: 'DOCTOR', isActive: true, id: { not: user.id } },
    select: { id: true, name: true, doctorProfile: { select: { specialty: true } } },
    orderBy: { name: 'asc' },
  });
  return doctors.map(toDoctor);
}

/** Send one. The same `requestKey` again sends it once. */
export async function refer(user, patientId, body) {
  const patient = await findRecord(user, patientId);
  if (patient.diedAt) throw ApiError.conflict("This patient's death is on record.", { code: 'PATIENT_DIED' });
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const toDoctorId = body.toDoctorId ? readId(body.toDoctorId, 'Choose a doctor') : null;
  const referral = {
    toDoctorId,
    toPlace: toDoctorId ? null : readText(body, 'toPlace', 'The hospital or doctor', { maxLength: 255, required: true }),
    reason: readText(body, 'reason', 'What you ask for', { maxLength: 500, required: true }),
    summary: readText(body, 'summary', 'The story so far', { maxLength: 5000, required: true }),
    isUrgent: body.isUrgent === true,
  };
  if (toDoctorId === user.id) throw ApiError.badRequest('Choose another doctor than yourself');
  if (toDoctorId) await findDoctor(user.hospitalId, toDoctorId);

  const isNew = await prisma.$transaction(async (tx) => {
    // Raised first: it holds the hospital's row, so a second click waits here and then finds the first.
    const { lastReferralNo } = await tx.hospital.update({
      where: { id: user.hospitalId },
      data: { lastReferralNo: { increment: 1 } },
      select: { lastReferralNo: true },
    });
    if (await tx.referral.count({ where: { hospitalId: user.hospitalId, requestKey } })) {
      await tx.hospital.update({ where: { id: user.hospitalId }, data: { lastReferralNo: { decrement: 1 } } });
      return false;
    }
    await tx.referral.create({ data: { ...referral, requestKey, referralNo: lastReferralNo, hospitalId: user.hospitalId, patientId, fromDoctorId: user.id } });
    return true;
  });
  if (isNew) await notify(user, { to: [toDoctorId], text: `${user.name} asks you to see ${patient.name}`, page: 'PATIENT', targetId: patientId, isUrgent: referral.isUrgent });
}

async function findReferral(user, patientId, id) {
  const patient = await findRecord(user, patientId);
  const referral = await prisma.referral.findFirst({ where: { id, patientId }, select: { fromDoctorId: true, toDoctorId: true, status: true, isUrgent: true } });
  if (!referral) throw ApiError.notFound('Referral not found');
  return { ...referral, patient };
}

const ANSWERS = {
  ACCEPT: { from: ['SENT'], status: 'ACCEPTED', done: 'This referral has already been answered.' },
  DECLINE: { from: ['SENT', 'ACCEPTED'], status: 'DECLINED', done: 'This referral is already closed.', needs: 'Why not' },
  REPLY: { from: ['SENT', 'ACCEPTED'], status: 'SEEN', done: 'This referral is already closed.', needs: 'Your answer' },
};

/**
 * Accept it (the desk then books a visit), decline it, or write back what was
 * found. For a letter to another hospital, whoever sent it writes down the answer.
 */
export async function answerReferral(user, patientId, id, body) {
  const { fromDoctorId, toDoctorId, isUrgent, patient } = await findReferral(user, patientId, id);
  if (user.id !== (toDoctorId ?? fromDoctorId)) throw ApiError.forbidden('Only the doctor this was sent to can answer it.', { code: 'NOT_YOURS' });
  const { from, status, done, needs } = ANSWERS[readChoice(body.answer, toDoctorId ? Object.keys(ANSWERS) : ['REPLY'], 'Choose an answer')];
  const reply = needs ? readText(body, 'reply', needs, { maxLength: 1000, required: true }) : null;
  const { count } = await prisma.referral.updateMany({ where: { id, status: { in: from } }, data: { status, reply, answeredAt: new Date() } });
  if (!count) throw ApiError.conflict(done, { code: 'ALREADY_ANSWERED' });
  if (status === 'ACCEPTED') await notify(user, { roles: ['RECEPTIONIST'], text: `${patient.name} needs a visit with ${user.name}`, page: 'REFERRALS', isUrgent });
  else await notify(user, { to: [fromDoctorId], text: status === 'SEEN' ? `${user.name} wrote back about ${patient.name}` : `${user.name} can't see ${patient.name}`, page: 'PATIENT', targetId: patientId });
}

export async function cancelReferral(user, patientId, id) {
  const { fromDoctorId } = await findReferral(user, patientId, id);
  if (user.id !== fromDoctorId) throw ApiError.forbidden('Only the doctor who sent this can cancel it.', { code: 'NOT_YOURS' });
  const { count } = await prisma.referral.updateMany({ where: { id, status: { in: ['SENT', 'ACCEPTED'] } }, data: { status: 'CANCELLED' } });
  if (!count) throw ApiError.conflict('This referral is already closed.', { code: 'ALREADY_ANSWERED' });
}
