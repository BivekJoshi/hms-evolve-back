import { Gender } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { patientDetailSelect, patientSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readDay, readEmail, readPhone, readText, saidAnyway } from '../../utils/readBody.js';
import { searchWords, toPhone, toPlainDigits } from '../../utils/search.js';

/** A hospital's patients. Every query names the hospital: a patient elsewhere is "not found" here. */

export const toPatient = (patient) => ({ ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) });

const FEW_DIGITS = 3; // beside a name, too few to be a piece of a phone number

/** Patients by name, phone or number: the words of a name in any order, and a number however it is written. */
export function searchPatients(query) {
  const search = toPlainDigits(query.search?.toString().trim() ?? '');
  if (!search) return {};
  const inPhone = (text, atLeast = 1) => {
    const number = toPhone(text) ?? '';
    return number.length >= atLeast ? [{ phone: { contains: number } }] : [];
  };
  const patientNo = Number(search.replace(/^(?:#|no\.?)\s*/i, ''));
  return {
    OR: [
      { AND: searchWords(search).map((word) => ({ OR: [{ name: { contains: word, mode: 'insensitive' } }, ...inPhone(word, FEW_DIGITS + 1)] })) },
      ...inPhone(search),
      ...(isId(patientNo) ? [{ patientNo }] : []),
    ],
  };
}

/** Newest first. */
export async function listPatients(hospitalId, query) {
  const where = { hospitalId, ...searchPatients(query) };
  const page = await paginate(query, {
    count: () => prisma.patient.count({ where }),
    find: (range) => prisma.patient.findMany({ where, ...range, select: patientSelect, orderBy: { id: 'desc' } }),
  });
  return { ...page, rows: page.rows.map(toPatient) };
}

export async function getPatient(hospitalId, patientId) {
  const patient = await prisma.patient.findFirst({ where: { id: patientId, hospitalId }, select: patientDetailSelect });
  if (!patient) throw ApiError.notFound('Patient not found');
  return toPatient(patient);
}

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

function readBirthday({ dateOfBirth }) {
  if (!dateOfBirth) return null;
  const day = readDay(dateOfBirth, 'Date of birth');
  if (day > localDay() || day < '1900-01-01') throw ApiError.badRequest('Check the date of birth');
  return toDateColumn(day);
}

const FIELDS = {
  name: (body) => readText(body, 'name', 'Full name', { maxLength: 255, required: true }).replace(/\s+/g, ' '),
  gender: (body) => readChoice(body.gender, Object.values(Gender), 'Choose a gender'),
  phone: (body) => readPhone(body),
  email: (body) => readText(body, 'email', 'Email', { maxLength: 255 }) && readEmail(body),
  dateOfBirth: readBirthday,
  address: (body) => readText(body, 'address', 'Address', { maxLength: 255 }),
  nationalId: (body) => readText(body, 'nationalId', 'The ID card number', { maxLength: 40 }),
  bloodGroup: (body) => (body.bloodGroup ? readChoice(body.bloodGroup, BLOOD_GROUPS, 'Choose a blood group') : null),
};
const readFields = (body, names) => Object.fromEntries(names.map((name) => [name, FIELDS[name](body)]));

const exists = (known, how, code = 'PATIENT_EXISTS') =>
  ApiError.conflict(`${known.name} is already registered with this ${how}, as patient ${known.patientNo}.`, { code, patient: toPatient(known) });

/**
 * Refuse a second record for one person. An ID card, or a name and phone, belong to one
 * patient; a name and birthday most likely do, so somebody may go on all the same.
 * `patientId` is whoever is being changed. Call it while the hospital's row is locked, or two
 * desks at once would both find nobody.
 */
async function assertNotRegistered(tx, hospitalId, { name, phone, dateOfBirth, nationalId }, body, patientId) {
  const find = (same) => tx.patient.findFirst({ where: { hospitalId, ...same, ...(patientId && { id: { not: patientId } }) }, select: patientSelect });
  const sameName = { name: { equals: name, mode: 'insensitive' } };
  const byCard = nationalId && (await find({ nationalId }));
  if (byCard) throw exists(byCard, 'ID card number');
  const byPhone = phone && (await find({ ...sameName, phone }));
  if (byPhone) throw exists(byPhone, 'phone number');
  const byBirthday = dateOfBirth && !saidAnyway(body, 'SAME_BIRTHDAY') && (await find({ ...sameName, dateOfBirth }));
  if (byBirthday) throw exists(byBirthday, 'name and date of birth', 'SAME_BIRTHDAY');
}

/** Register a patient under the hospital's next number. */
export async function createPatient(hospitalId, body) {
  const data = readFields(body, Object.keys(FIELDS));
  return prisma.$transaction(async (tx) => {
    const { lastPatientNo } = await tx.hospital.update({
      where: { id: hospitalId },
      data: { lastPatientNo: { increment: 1 } },
      select: { lastPatientNo: true },
    });
    await assertNotRegistered(tx, hospitalId, data, body);
    return toPatient(await tx.patient.create({ data: { ...data, hospitalId, patientNo: lastPatientNo }, select: patientDetailSelect }));
  });
}

/** Fields left out stay as they are, so that two people changing different things don't undo each other. */
export async function updatePatient(hospitalId, patientId, body) {
  await getPatient(hospitalId, patientId);
  const data = readFields(body, Object.keys(FIELDS).filter((name) => body[name] !== undefined));
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;
    const before = await tx.patient.findUnique({ where: { id: patientId }, select: { name: true, phone: true, dateOfBirth: true, nationalId: true } });
    // Only what makes it the same person as another: a new address is nobody else's business.
    if (Object.keys(before).some((name) => data[name] !== undefined && String(data[name]) !== String(before[name]))) {
      await assertNotRegistered(tx, hospitalId, { ...before, ...data }, body, patientId);
    }
    return toPatient(await tx.patient.update({ where: { id: patientId }, data, select: patientDetailSelect }));
  });
}
