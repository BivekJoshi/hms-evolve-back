import { Gender } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { patientDetailSelect, patientSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { BLOOD_GROUPS } from '../../utils/bloodMatch.js';
import { inPortions } from '../../utils/inPortions.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readDay, readEmail, readFields, readPhone, readText, saidAnyway } from '../../utils/readBody.js';
import { isMarkedNo, searchWords, toPatientNo, toPhone, toPlainDigits } from '../../utils/search.js';

/** A hospital's patients. Every query names the hospital: a patient elsewhere is "not found" here. */

export const toPatient = (patient) => ({ ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) });

const FEW_DIGITS = 3; // beside a name, too few to be a piece of a phone number

/** Also under the number of a record that was joined to theirs: the wristband may still have it. */
const byNumber = (patientNo) => ({ OR: [{ patientNo }, { joined: { some: { patientNo } } }] });

/**
 * Patients by name, phone, number or the number they had before: the words of a name in any
 * order, and a number however it is written. "#123", as on a wristband, is that patient and nobody else.
 */
export function searchPatients(query) {
  const search = toPlainDigits(query.search?.toString().trim() ?? '');
  if (!search) return {};
  const patientNo = toPatientNo(search);
  if (isMarkedNo(search)) return byNumber(patientNo);
  const inPhone = (text, atLeast = 1) => {
    const number = toPhone(text) ?? '';
    return number.length >= atLeast ? [{ phone: { contains: number } }] : [];
  };
  return {
    OR: [
      { AND: searchWords(search).map((word) => ({ OR: [{ name: { contains: word, mode: 'insensitive' } }, ...inPhone(word, FEW_DIGITS + 1)] })) },
      ...inPhone(search),
      ...(patientNo ? [byNumber(patientNo)] : []),
      { oldNumber: { equals: search.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' } },
    ],
  };
}

/** Newest first. */
export async function listPatients(hospitalId, query) {
  const where = { hospitalId, joinedToId: null, ...searchPatients(query) };
  const page = await paginate(query, {
    count: () => prisma.patient.count({ where }),
    find: (range) => prisma.patient.findMany({ where, ...range, select: patientSelect, orderBy: { id: 'desc' } }),
  });
  return { ...page, rows: page.rows.map(toPatient) };
}

export async function getPatient(hospitalId, patientId) {
  const patient = await prisma.patient.findFirst({ where: { id: patientId, hospitalId, joinedToId: null }, select: patientDetailSelect });
  if (!patient) throw await patientNotFound(hospitalId, patientId);
  return toPatient(patient);
}

/** "Not found", or where to look: an unknown patient's record was joined to the right one (patientJoin.service.js). */
export async function patientNotFound(hospitalId, patientId) {
  const old = await prisma.patient.findFirst({ where: { id: patientId, hospitalId, joinedToId: { not: null } }, select: { joinedTo: { select: { id: true, patientNo: true } } } });
  if (!old) return ApiError.notFound('Patient not found');
  return ApiError.notFound(`This patient turned out to be patient ${old.joinedTo.patientNo}. Everything is in that record now.`, { code: 'JOINED', patientId: old.joinedTo.id });
}

function readBirthday({ dateOfBirth }) {
  if (!dateOfBirth) return null;
  const day = readDay(dateOfBirth, 'Date of birth');
  if (day > localDay() || day < '1900-01-01') throw ApiError.badRequest('Check the date of birth');
  return toDateColumn(day);
}

export const PATIENT_FIELDS = {
  name: (body) => readText(body, 'name', 'Full name', { maxLength: 255, required: true }).replace(/\s+/g, ' '),
  gender: (body) => readChoice(body.gender, Object.values(Gender), 'Choose a gender'),
  phone: (body) => readPhone(body),
  email: (body) => readText(body, 'email', 'Email', { maxLength: 255 }) && readEmail(body),
  dateOfBirth: readBirthday,
  address: (body) => readText(body, 'address', 'Address', { maxLength: 255 }),
  nationalId: (body) => readText(body, 'nationalId', 'The ID card number', { maxLength: 40 }),
  bloodGroup: (body) => (body.bloodGroup ? readChoice(body.bloodGroup, BLOOD_GROUPS, 'Choose a blood group') : null),
  oldNumber: (body) => toPlainDigits(readText(body, 'oldNumber', 'The old number', { maxLength: 40 }) ?? '') || null,
};

const exists = (known, how, code = 'PATIENT_EXISTS') =>
  ApiError.conflict(`${known.name} is already registered with this ${how}, as patient ${known.patientNo}.`, { code, patient: toPatient(known) });

/**
 * What makes two records one person. An ID card, or a name and phone, belong to one patient.
 * With a `code` it is only most likely so, and somebody may go on all the same.
 */
const SAME_PERSON = [
  { fields: ['nationalId'], how: 'ID card number' },
  { fields: ['name', 'phone'], how: 'phone number' },
  { fields: ['name', 'dateOfBirth'], how: 'name and date of birth', code: 'SAME_BIRTHDAY' },
  { fields: ['name', 'oldNumber'], how: 'name and old number', code: 'SAME_OLD_NUMBER' },
];

/**
 * Refuse a second record for one person (SAME_PERSON).
 * `patientId` is whoever is being changed. Call it while the hospital's row is locked, or two
 * desks at once would both find nobody.
 */
async function assertNotRegistered(tx, hospitalId, data, body, patientId) {
  // Who was asked about one likeness has looked at the two, and isn't asked about the other.
  const isSure = SAME_PERSON.some(({ code }) => code && saidAnyway(body, code));
  for (const { fields, how, code } of SAME_PERSON) {
    if (fields.some((field) => !data[field]) || (code && isSure)) continue;
    const same = Object.fromEntries(fields.map((field) => [field, field === 'name' ? { equals: data.name, mode: 'insensitive' } : data[field]]));
    const known = await tx.patient.findFirst({ where: { hospitalId, joinedToId: null, ...same, ...(patientId && { id: { not: patientId } }) }, select: patientSelect });
    if (known) throw exists(known, how, code);
  }
}

/** Register a patient under the hospital's next number. */
export const createPatient = (hospitalId, body) => prisma.$transaction((tx) => writePatient(tx, hospitalId, body));

/** The same inside a larger transaction. `isUnknown` for somebody nobody can name. */
export async function writePatient(tx, hospitalId, body, { isUnknown = false } = {}) {
  const data = readFields(PATIENT_FIELDS, body);
  const { lastPatientNo } = await tx.hospital.update({
    where: { id: hospitalId },
    data: { lastPatientNo: { increment: 1 } },
    select: { lastPatientNo: true },
  });
  await assertNotRegistered(tx, hospitalId, data, body);
  return toPatient(await tx.patient.create({ data: { ...data, hospitalId, patientNo: lastPatientNo, isUnknown, beganUnknown: isUnknown }, select: patientDetailSelect }));
}

/** A group the blood bank has measured is not changed from hearsay (bloodGroup.service.js). */
async function assertGroupStays(tx, patientId, { bloodGroup }) {
  if (bloodGroup === undefined) return;
  const [patient, samples] = await Promise.all([
    tx.patient.findUnique({ where: { id: patientId }, select: { bloodGroup: true } }),
    tx.bloodSample.count({ where: { patientId, cancelledAt: null } }),
  ]);
  if (samples && patient.bloodGroup !== bloodGroup) throw ApiError.conflict('The blood group comes from the laboratory and can only be changed there.', { code: 'GROUP_MEASURED' });
}

/** Fields left out stay as they are, so that two people changing different things don't undo each other. */
export async function updatePatient(hospitalId, patientId, body) {
  await getPatient(hospitalId, patientId);
  const data = Object.fromEntries(Object.entries(PATIENT_FIELDS).filter(([name]) => body[name] !== undefined).map(([name, read]) => [name, read(body)]));
  return prisma.$transaction(async (tx) => {
    // The patient before the hospital, as where money is taken, or the two could wait on each other.
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
    await tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;
    await assertGroupStays(tx, patientId, data);
    const before = await tx.patient.findUnique({ where: { id: patientId }, select: { name: true, phone: true, dateOfBirth: true, nationalId: true, oldNumber: true } });
    // Only what makes it the same person as another: a new address is nobody else's business.
    if (Object.keys(before).some((name) => data[name] !== undefined && String(data[name]) !== String(before[name]))) {
      await assertNotRegistered(tx, hospitalId, { ...before, ...data }, body, patientId);
    }
    if (data.name && data.name !== before.name) data.isUnknown = false; // somebody has said who it is
    return toPatient(await tx.patient.update({ where: { id: patientId }, data, select: patientDetailSelect }));
  });
}

// -----------------------------------------------------------------------------
// Many at once, from a file (listImport.service.js)
// -----------------------------------------------------------------------------

const plain = (value) => (value instanceof Date ? fromDateColumn(value) : value);
/** Two lines that differ in nothing can't be told apart, even where there is only a name. */
const IN_EVERYTHING = { fields: Object.keys(PATIENT_FIELDS), how: 'details, all of them' };
const keyOf = (fields, person) => JSON.stringify(fields.map((field) => (field === 'name' ? person.name.toLowerCase() : (plain(person[field]) ?? null))));

/**
 * Who among many is registered already, by the same rules as assertNotRegistered(). Looks
 * the hospital's patients up once, and gives `find(person)` → `{ how, patient }` or null, and
 * `add(person)` for one that is going to be there. `isRoughBirthday`: it was worked out from an age,
 * and says nothing about who it is.
 */
export async function findRegistered(db, hospitalId, people) {
  const names = [...new Set(people.map((person) => person.name))];
  const cards = [...new Set(people.map((person) => person.nationalId).filter(Boolean))];
  const known = await db.$queryRaw`
    SELECT patient_no AS "patientNo", name, gender::text AS gender, phone, email, date_of_birth AS "dateOfBirth", address,
           national_id AS "nationalId", blood_group AS "bloodGroup", old_number AS "oldNumber"
    FROM patients WHERE hospital_id = ${hospitalId} AND joined_to_id IS NULL
      AND (lower(name) IN (SELECT lower(unnest(${names}::text[]))) OR national_id = ANY(${cards}::text[]))`;
  const rules = [...SAME_PERSON, IN_EVERYTHING];
  const maps = rules.map(() => new Map());
  const applies = (rule, person) => rule === IN_EVERYTHING || (rule.fields.every((field) => person[field]) && !(person.isRoughBirthday && rule.fields.includes('dateOfBirth')));
  const add = (person) => rules.forEach((rule, i) => {
    if (!applies(rule, person)) return;
    const key = keyOf(rule.fields, person);
    if (!maps[i].has(key)) maps[i].set(key, person);
  });
  known.forEach(add);
  const find = (person) => {
    for (const [i, rule] of rules.entries()) {
      const patient = applies(rule, person) && maps[i].get(keyOf(rule.fields, person));
      if (patient) return { how: rule.how, patient };
    }
    return null;
  };
  return { find, add };
}

/** Nobody is registered in this hospital until the transaction ends: for whoever looks first and writes then. */
export const lockRegistration = (tx, hospitalId) => tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;

/** Register people under the hospital's next numbers. Whoever is there already was taken out before. */
export async function writePatients(tx, hospitalId, people) {
  const { lastPatientNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastPatientNo: { increment: people.length } }, select: { lastPatientNo: true } });
  const first = lastPatientNo - people.length + 1;
  await inPortions(people.map((person, i) => ({ ...person, hospitalId, patientNo: first + i })), (data) => tx.patient.createMany({ data }));
}
