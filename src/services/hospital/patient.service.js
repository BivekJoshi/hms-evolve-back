import { Gender } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { patientDetailSelect, patientSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readDay, readEmail, readText } from '../../utils/readBody.js';

/** A hospital's patients. Every query names the hospital: a patient elsewhere is "not found" here. */

export const toPatient = (patient) => ({ ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) });

/** Patients by name, phone or number. */
export function searchPatients(query) {
  const search = query.search?.toString().trim();
  if (!search) return {};
  return {
    OR: [
      { name: { contains: search, mode: 'insensitive' } },
      { phone: { contains: search } },
      ...(isId(Number(search)) ? [{ patientNo: Number(search) }] : []),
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

function readPatientBody(body) {
  let dateOfBirth = null;
  if (body.dateOfBirth) {
    const day = readDay(body.dateOfBirth, 'Date of birth');
    if (day > localDay() || day < '1900-01-01') throw ApiError.badRequest('Check the date of birth');
    dateOfBirth = toDateColumn(day);
  }
  return {
    name: readText(body, 'name', 'Full name', { maxLength: 255, required: true }),
    gender: readChoice(body.gender, Object.values(Gender), 'Choose a gender'),
    phone: readText(body, 'phone', 'Phone number', { maxLength: 50 }),
    email: readText(body, 'email', 'Email', { maxLength: 255 }) && readEmail(body),
    dateOfBirth,
    address: readText(body, 'address', 'Address', { maxLength: 255 }),
    nationalId: readText(body, 'nationalId', 'The ID card number', { maxLength: 40 }),
    bloodGroup: body.bloodGroup ? readChoice(body.bloodGroup, BLOOD_GROUPS, 'Choose a blood group') : null,
  };
}

const exists = (known, how) =>
  ApiError.conflict(`${known.name} is already registered with this ${how}, as patient ${known.patientNo}.`, { code: 'PATIENT_EXISTS', patient: toPatient(known) });

/** One ID card is one person. `patientId` is whoever it is being written down for. */
async function assertOwnCard(hospitalId, nationalId, patientId) {
  const known = nationalId && (await prisma.patient.findFirst({ where: { hospitalId, nationalId, id: { not: patientId } }, select: patientSelect }));
  if (known) throw exists(known, 'ID card number');
}

/** Register a patient under the hospital's next number. The same name and phone again is most likely the same person. */
export async function createPatient(hospitalId, body) {
  const data = readPatientBody(body);
  await assertOwnCard(hospitalId, data.nationalId);

  if (data.phone) {
    const known = await prisma.patient.findFirst({
      where: { hospitalId, phone: data.phone, name: { equals: data.name, mode: 'insensitive' } },
      select: patientSelect,
    });
    if (known) throw exists(known, 'phone number');
  }

  return prisma.$transaction(async (tx) => {
    const { lastPatientNo } = await tx.hospital.update({
      where: { id: hospitalId },
      data: { lastPatientNo: { increment: 1 } },
      select: { lastPatientNo: true },
    });
    return toPatient(await tx.patient.create({ data: { ...data, hospitalId, patientNo: lastPatientNo }, select: patientDetailSelect }));
  });
}

export async function updatePatient(hospitalId, patientId, body) {
  await getPatient(hospitalId, patientId);
  const data = readPatientBody(body);
  await assertOwnCard(hospitalId, data.nationalId, patientId);
  return toPatient(await prisma.patient.update({ where: { id: patientId }, data, select: patientDetailSelect }));
}
