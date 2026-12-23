import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { BLOOD_GROUPS } from '../../utils/bloodMatch.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readMoment, readText } from '../../utils/readBody.js';
import { toPatientNo } from '../../utils/search.js';
import { getPatient, patientNotFound, searchPatients } from './patient.service.js';

/**
 * A patient's blood group, as the laboratory measured it. One sample is not enough: the
 * tube may be someone else's. Two samples taken at different times that agree confirm the
 * group, and any two that disagree take it back until the wrong one is cancelled. What the
 * front desk wrote down from hearsay is never used for matching.
 */

const by = { select: { name: true } };
const CLOCK_SLACK_MS = 2 * 60 * 1000;

export const sampleSelect = { id: true, label: true, takenAt: true, takenBy: true, bloodGroup: true, note: true, createdAt: true, cancelledAt: true, cancelReason: true, testedBy: by, cancelledBy: by };
export const samplesOf = { select: sampleSelect, orderBy: { id: 'desc' } };
export const toSample = ({ testedBy, cancelledBy, ...sample }) => ({ ...sample, testedBy: testedBy.name, cancelledBy: cancelledBy?.name ?? null });

/** `{ state, group }` from the samples: NONE, ONCE, CONFIRMED or CONFLICT. `group` only once it is confirmed. */
export function groupFrom(samples) {
  const valid = samples.filter((sample) => !sample.cancelledAt);
  if (!valid.length) return { state: 'NONE', group: null };
  if (valid.some((sample) => sample.bloodGroup !== valid[0].bloodGroup)) return { state: 'CONFLICT', group: null };
  return valid.length === 1 ? { state: 'ONCE', group: null } : { state: 'CONFIRMED', group: valid[0].bloodGroup };
}

export async function readGroup(db, patientId) {
  return groupFrom(await db.bloodSample.findMany({ where: { patientId }, select: { bloodGroup: true, cancelledAt: true } }));
}

/** The patient a number on a request or a wristband belongs to. An unknown patient's old number says which one to use now. */
export async function findByNumber(hospitalId, raw) {
  const patientNo = toPatientNo(raw);
  const patient = patientNo ? await prisma.patient.findFirst({ where: { hospitalId, patientNo }, select: { id: true, name: true, patientNo: true, joinedToId: true } }) : null;
  if (!patient) throw ApiError.badRequest('No patient has this number', { code: 'NO_PATIENT' });
  const { joinedToId, ...found } = patient;
  if (joinedToId) throw await patientNotFound(hospitalId, patient.id);
  return found;
}

/** The confirmed group is also the one on the patient's card. One that was confirmed and no longer is comes off it. */
async function carryOver(tx, patientId, before) {
  const { group } = await readGroup(tx, patientId);
  if (group || before.group) await tx.patient.update({ where: { id: patientId }, data: { bloodGroup: group } });
}

/** A group measured from one sample: `{ patientId or patientNo, label, takenAt, takenBy, bloodGroup, note }`. */
export async function addSample(user, body) {
  const { hospitalId } = user;
  const { id, name, patientNo } = isId(body.patientId) ? await getPatient(hospitalId, body.patientId) : await findByNumber(hospitalId, body.patientNo);
  const patient = { id, name, patientNo };
  const data = {
    label: readText(body, 'label', 'The number on the tube', { maxLength: 60, required: true }).toUpperCase(),
    takenAt: readMoment(body.takenAt, 'When it was taken'),
    takenBy: readText(body, 'takenBy', 'Who took it', { maxLength: 160, required: true }),
    bloodGroup: readChoice(body.bloodGroup, BLOOD_GROUPS, 'Choose the blood group'),
    note: readText(body, 'note', 'Note', { maxLength: 500 }),
  };
  if (data.takenAt.getTime() > Date.now() + CLOCK_SLACK_MS) throw ApiError.badRequest("When it was taken can't be in the future");

  const taken = () => ApiError.conflict('This tube is already written down. The second time has to be another sample.', { code: 'SAMPLE_EXISTS' });
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patient.id} FOR NO KEY UPDATE`;
    if (await tx.bloodSample.count({ where: { hospitalId, label: data.label } })) throw taken();
    const minute = Math.floor(data.takenAt.getTime() / 60_000);
    const others = await tx.bloodSample.findMany({ where: { patientId: patient.id, cancelledAt: null }, select: { takenAt: true } });
    if (others.some((other) => Math.floor(other.takenAt.getTime() / 60_000) === minute)) {
      throw ApiError.conflict('A sample taken at the same moment is already written down. To confirm the group, take a new one.', { code: 'SAME_SAMPLE' });
    }
    const before = await readGroup(tx, patient.id);
    await tx.bloodSample.create({ data: { ...data, hospitalId, patientId: patient.id, testedById: user.id } });
    await carryOver(tx, patient.id, before);
  }).catch((error) => {
    throw error.code === 'P2002' ? taken() : error; // the same tube for another patient, at the same moment
  });
  return patient;
}

/** A sample that was mixed up or mislabelled. It stays to be seen, and no longer counts. */
export async function cancelSample(user, id, body) {
  const cancelReason = readText(body, 'reason', 'What was wrong', { maxLength: 255, required: true });
  const sample = await prisma.bloodSample.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { patient: { select: { id: true, name: true, patientNo: true } } } });
  if (!sample) throw ApiError.notFound('Sample not found');
  const { patient } = sample;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patient.id} FOR NO KEY UPDATE`;
    const before = await readGroup(tx, patient.id);
    const { count } = await tx.bloodSample.updateMany({ where: { id, cancelledAt: null }, data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason } });
    if (!count) throw ApiError.conflict('This sample is already cancelled.', { code: 'CANCELLED' });
    await carryOver(tx, patient.id, before);
  });
  return patient;
}

/** Whose samples were tested, by patient or tube, with what came of them. */
export async function listSamples(user, query) {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : '';
  const where = {
    hospitalId: user.hospitalId,
    bloodSamples: { some: {} },
    ...(search ? { OR: [searchPatients({ search }), { bloodSamples: { some: { label: { contains: search, mode: 'insensitive' } } } }] } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.patient.count({ where }),
    find: (range) => prisma.patient.findMany({ where, ...range, select: { id: true, name: true, patientNo: true, bloodSamples: samplesOf }, orderBy: { id: 'desc' } }),
  });
  return { ...page, rows: page.rows.map(({ bloodSamples, ...patient }) => ({ ...patient, ...groupFrom(bloodSamples), samples: bloodSamples.map(toSample) })) };
}
