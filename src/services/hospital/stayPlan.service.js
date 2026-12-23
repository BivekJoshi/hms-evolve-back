import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import { readDay, readId } from '../../utils/readBody.js';
import { findDoctor } from './doctor.service.js';
import { notify } from './notice.service.js';
import { assertAdmitted, lockStay } from './stayAccount.service.js';

/**
 * Who looks after a patient on the ward, and when they will probably go home.
 * Whether this person may open the stay is asked first, in the controller.
 */

const LONGEST_DAYS = 365;

/** The day a patient should go home, from what the doctor expected when asking for the bed. */
export const homeDay = (expectedDays) => (expectedDays ? toDateColumn(moveDay(localDay(), expectedDays)) : null);

export const toNurse = ([turn]) => turn?.nurse ?? null;
/** The nurse who looks after a patient now, for `toNurse`. */
export const nurseSelect = { where: { endedAt: null }, select: { nurse: { select: { id: true, name: true } } }, take: 1 };

/** Give the patient of a locked stay to a nurse, or to nobody. The turn before it ends and is kept. */
export async function changeNurse(tx, user, admissionId, nurseId) {
  const current = await tx.patientNurse.findFirst({ where: { admissionId, endedAt: null }, select: { id: true, nurseId: true } });
  if ((current?.nurseId ?? null) === nurseId) return;
  if (current) await tx.patientNurse.update({ where: { id: current.id }, data: { endedAt: new Date() } });
  if (nurseId) await tx.patientNurse.create({ data: { admissionId, nurseId, givenById: user.id } });
}

/** `{ nurseId }`, or null when nobody in particular does. */
export async function setNurse(user, id, body) {
  const nurseId = body.nurseId === null ? null : readId(body.nurseId, 'Choose a nurse');
  if (nurseId && !(await prisma.user.count({ where: { id: nurseId, hospitalId: user.hospitalId, role: 'NURSE', isActive: true } }))) {
    throw ApiError.badRequest('Choose a nurse who works here');
  }
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, id));
    await changeNurse(tx, user, id, nurseId);
  });
}

/**
 * `{ doctorId }`: whom the ward calls, and who hears of results that come later. Every
 * doctor may treat the patient all the same (staysOf). Answers with the sentence the
 * audit log keeps, so that it can be told whose patient this was, and when.
 */
export async function setDoctor(user, id, body) {
  const doctor = await findDoctor(user.hospitalId, readId(body.doctorId, 'Choose a doctor'));
  const { doctor: before, patient } = await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, id));
    const stay = await tx.admission.findUnique({ where: { id }, select: { doctor: { select: { id: true, name: true } }, patient: { select: { name: true } } } });
    if (stay.doctor.id !== doctor.id) await tx.admission.update({ where: { id }, data: { doctorId: doctor.id } });
    return stay;
  });
  if (before.id === doctor.id) return 'Saved';
  await notify(user, { to: [before.id, doctor.id], text: `${doctor.name} is responsible for ${patient.name} now`, page: 'STAY', targetId: id });
  return `${doctor.name} is responsible now, instead of ${before.name}`;
}

/** `{ homeOn }`: a day from today on, or null when it can't be told yet. */
export async function setHomeDay(user, id, body) {
  const day = body.homeOn ? readDay(body.homeOn, 'The day') : null;
  if (day && (day < localDay() || day > moveDay(localDay(), LONGEST_DAYS))) throw ApiError.badRequest('Choose a day from today on, within a year');
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, id));
    await tx.admission.update({ where: { id }, data: { homeOn: day && toDateColumn(day) } });
  });
}

/** Every nurse, for giving patients to one. */
export const listNurses = (hospitalId) =>
  prisma.user.findMany({ where: { hospitalId, role: 'NURSE', isActive: true }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });

export const toHomeDay = fromDateColumn;
