import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { groupFrom, readGroup } from './bloodGroup.service.js';
import { saidAnyway } from '../../utils/readBody.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { getPatient } from './patient.service.js';
import { worksWith } from './patientAccess.service.js';

/**
 * An unknown patient turns out to be somebody who has a record. Everything written
 * about them moves there word for word, bills and readings too; the empty record stays
 * and says where it went. The database lets nothing but `patient_id` change, and only here.
 */

/** Who opened a record is true of the record it was, and the join itself names both. */
const STAYS_BEHIND = ['Patient', 'PatientJoin', 'AuditEntry'];

/** Every table that names a patient. Read from the schema, so that a new one is never forgotten. */
const TABLES = Prisma.dmmf.datamodel.models
  .filter((model) => !STAYS_BEHIND.includes(model.name))
  .flatMap((model) =>
    model.fields
      .filter((field) => field.type === 'Patient' && field.relationFromFields?.length)
      .map((field) => {
        const { dbName, name } = model.fields.find((item) => item.name === field.relationFromFields[0]);
        return { table: model.dbName ?? model.name, column: dbName ?? name };
      }),
  );

/** Move every row, and answer which: `{ bills: [12, 13] }`. */
async function moveRows(tx, fromId, toId) {
  await tx.$executeRaw`SELECT set_config('hms.joining_patients', 'on', true)`;
  const moved = {};
  for (const { table, column } of TABLES) {
    const rows = await tx.$queryRawUnsafe(`UPDATE "${table}" SET "${column}" = $1 WHERE "${column}" = $2 RETURNING id`, toId, fromId);
    if (rows.length) moved[table] = [...(moved[table] ?? []), ...rows.map((row) => row.id)];
  }
  await tx.$executeRaw`SELECT set_config('hms.joining_patients', '', true)`;
  return moved;
}

const refuse = (message, code) => {
  throw ApiError.conflict(message, { code });
};

async function assertCanJoin(tx, user, from, to, { roughAge, anyway }) {
  if (!from.beganUnknown || from.joinedToId) refuse('This patient is no longer unknown.', 'NOT_UNKNOWN');
  if (to.isUnknown) refuse('That patient is unknown as well. Choose the record of the person it is.', 'STILL_UNKNOWN');
  if (to.joinedToId) refuse('That record has just been joined to another. Search again.', 'JOINED');
  if (from.diedAt && to.diedAt) refuse('A death is on both records. Take back the wrong one first.', 'BOTH_DIED');
  const here = { patientId: to.id };
  if (await tx.emergencyVisit.count({ where: { ...here, endedAt: null } }) && (await tx.emergencyVisit.count({ where: { patientId: from.id, endedAt: null } }))) {
    refuse(`${to.name} is in the emergency department already, so this is somebody else.`, 'ALREADY_HERE');
  }
  const staying = { status: { in: ['REQUESTED', 'ADMITTED'] } };
  if ((await tx.admission.count({ where: { ...here, ...staying } })) && (await tx.admission.count({ where: { patientId: from.id, ...staying } }))) {
    refuse(`${to.name} already has a bed or waits for one, so this is somebody else.`, 'ALREADY_ADMITTED');
  }
  const open = { endedOn: null };
  if ((await tx.pregnancy.count({ where: { ...here, ...open } })) && (await tx.pregnancy.count({ where: { patientId: from.id, ...open } }))) {
    // The front desk may not learn from this that she is pregnant.
    if (!worksWith(user).isMedical) refuse('What is written in the two records does not fit together. Ask a nurse or a doctor to say who this is.', 'ASK_A_NURSE');
    refuse('A pregnancy is being followed on both records. End one of them first.', 'TWO_PREGNANCIES');
  }
  await assertSameBlood(tx, from, to);
  const differences = differencesOf(from, to, roughAge);
  if (differences.length && !saidAnyway({ anyway }, 'DIFFERENT')) {
    refuse(`Here they are ${differences.map(([here]) => here).join(', ')}. ${to.name} is ${differences.map(([, there]) => there).join(', ')}. Is it really the same person?`, 'DIFFERENT');
  }
}

const YEAR = 365.25 * 24 * 60 * 60 * 1000;
const FEW_YEARS = 5;
const PART_OF_AGE = 0.35; // a guess at the door: 40 may well be 30 or 50, and 8 is not 20

/** What speaks against it being one person, as `[here, there]`. It may still have been written down wrongly. */
function differencesOf(from, to, roughAge) {
  const found = [];
  if (from.gender !== to.gender) found.push([from.gender, to.gender].map((gender) => gender.toLowerCase()));
  const [born, bornThere] = [from, to].map((patient) => fromDateColumn(patient.dateOfBirth));
  if (born && bornThere && born !== bornThere) found.push([`born ${born}`, `born ${bornThere}`]);
  else if (!born && bornThere && roughAge !== null) {
    const age = Math.floor((from.createdAt - to.dateOfBirth) / YEAR);
    if (Math.abs(age - roughAge) > Math.max(FEW_YEARS, roughAge * PART_OF_AGE)) found.push([`about ${roughAge}`, `${age}`]);
  }
  for (const [field, words] of [['bloodGroup', 'blood group'], ['nationalId', 'card number']]) {
    if (from[field] && to[field] && from[field] !== to[field]) found.push([`${words} ${from[field]}`, `${words} ${to[field]}`]);
  }
  return found;
}

/** A group doesn't change. If the laboratory found two, these are two people, or a tube was mixed up. */
async function assertSameBlood(tx, from, to) {
  const samples = await tx.bloodSample.findMany({ where: { patientId: { in: [from.id, to.id] }, cancelledAt: null }, select: { patientId: true, bloodGroup: true, cancelledAt: true } });
  const groupsOf = (id) => [...new Set(samples.filter((sample) => sample.patientId === id).map((sample) => sample.bloodGroup))];
  if (!groupsOf(from.id).length || !groupsOf(to.id).length || groupFrom(samples).state !== 'CONFLICT') return;
  refuse(`The laboratory measured ${groupsOf(from.id).join(' and ')} here and ${groupsOf(to.id).join(' and ')} for ${to.name}. This is somebody else, or a tube was mixed up. Ask the blood bank first.`, 'OTHER_BLOOD_GROUP');
}

/** Written while nobody knew who it was. What the right record has already stays there. */
const FILLS_IN = ['phone', 'email', 'address', 'dateOfBirth', 'nationalId', 'oldNumber'];

/** What stands on the patient's own row: money held, a death, a photo, the blood group, and that somebody asked about allergies. Run it once the rows have moved. */
async function moveOwn(tx, from, to) {
  // The empty record first: a photo or a card number can't stand on two.
  await tx.patient.update({ where: { id: from.id }, data: { depositTreatment: 0, depositMedicine: 0, nationalId: null, joinedToId: to.id, isUnknown: false } });
  const takesPhoto = from.photoKey && !to.photoKey;
  // One sample on each record can confirm a group together.
  const { group } = await readGroup(tx, to.id);
  await tx.patient.update({
    where: { id: to.id },
    data: {
      depositTreatment: { increment: from.depositTreatment },
      depositMedicine: { increment: from.depositMedicine },
      ...(from.diedAt && { diedAt: from.diedAt }),
      ...Object.fromEntries(FILLS_IN.filter((field) => !to[field] && from[field]).map((field) => [field, from[field]])),
      bloodGroup: group ?? to.bloodGroup ?? from.bloodGroup,
      ...(takesPhoto && { photoKey: from.photoKey, photoType: from.photoType, photoAt: from.photoAt }),
      ...(to.allergiesCheckedAt ? {} : { allergiesCheckedAt: from.allergiesCheckedAt }),
    },
  });
}

/**
 * `reason`: how they know who it is; `roughAge`: how old they looked; `anyway` as in saidAnyway().
 * Answers with both records as they were.
 */
export async function joinPatients(user, fromId, toId, { reason, roughAge, anyway }) {
  if (fromId === toId) throw ApiError.badRequest('Choose the record of the person it is');
  await getPatient(user.hospitalId, toId);
  const entry = { hospitalId: user.hospitalId, fromPatientId: fromId, toPatientId: toId, reason, createdById: user.id };
  const joined = await prisma.$transaction(async (tx) => {
    // In one order, whoever is joined to whom. FOR UPDATE also holds back anything new about either.
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ANY(${[fromId, toId]}::int[]) AND hospital_id = ${user.hospitalId} ORDER BY id FOR UPDATE`;
    const [from, to] = await Promise.all([fromId, toId].map((id) => tx.patient.findFirst({ where: { id, hospitalId: user.hospitalId } })));
    await assertCanJoin(tx, user, from, to, { roughAge, anyway });
    // One person is called first, and it is the one the family chose earlier.
    if (await tx.patientContact.count({ where: { patientId: toId, callFirst: true, removedAt: null } })) {
      await tx.patientContact.updateMany({ where: { patientId: fromId }, data: { callFirst: false } });
    }
    // An insurer stands on a record once. The one on the right record counts, the other comes along as a past one.
    const insurers = await tx.patientInsurance.findMany({ where: { patientId: toId, removedAt: null }, select: { insurerId: true } });
    await tx.patientInsurance.updateMany({ where: { patientId: fromId, removedAt: null, insurerId: { in: insurers.map((row) => row.insurerId) } }, data: { removedAt: new Date(), removedById: user.id } });
    const moved = await moveRows(tx, fromId, toId);
    await moveOwn(tx, from, to);
    // What the right record had otherwise is still to be found: here, and on the page of the patient (patientTimeline.service.js).
    const other = Object.fromEntries([...FILLS_IN, 'bloodGroup'].filter((field) => from[field] && to[field] && String(from[field]) !== String(to[field])).map((field) => [field, from[field]]));
    await tx.patientJoin.create({ data: { ...entry, moved: { ...moved, ...(Object.keys(other).length && { other }) } } });
    return { from, to };
  }, { timeout: 20_000 });

  // Somebody may have been saving at that moment, with the old record's number in hand.
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ANY(${[fromId, toId]}::int[]) ORDER BY id FOR UPDATE`;
    const moved = await moveRows(tx, fromId, toId);
    if (Object.keys(moved).length) await tx.patientJoin.create({ data: { ...entry, moved } });
  }, { timeout: 20_000 });
  return joined;
}
