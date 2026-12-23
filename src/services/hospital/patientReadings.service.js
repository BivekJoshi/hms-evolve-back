import prisma from '../../lib/prisma.js';
import { latestReadingFirst, readingsThatCount, vitalsSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';
import { findRecord } from './patientAccess.service.js';
import { writeInPlace } from './patientPlace.service.js';
import { toVitals } from './visit.service.js';
import { readReadings } from './vitals.service.js';

/**
 * Every reading of a patient, wherever it was taken. A wrong one is put right by
 * readings that take its place at the same time; what stood there first stays to be
 * seen, and no longer counts anywhere.
 */

const LATEST = 200;
const select = { ...vitalsSelect, appointmentId: true, admissionId: true, correctsId: true, correctReason: true };

export async function listReadings(user, patientId) {
  await findRecord(user, patientId);
  const where = { hospitalId: user.hospitalId, patientId };
  const [rows, total, replaced] = await Promise.all([
    prisma.vitalSigns.findMany({ where: { ...where, ...readingsThatCount }, select, orderBy: latestReadingFirst, take: LATEST }),
    prisma.vitalSigns.count({ where: { ...where, ...readingsThatCount } }),
    prisma.vitalSigns.findMany({ where: { ...where, correction: { isNot: null } }, select }),
  ]);
  const earlier = new Map(replaced.map((row) => [row.id, row]));
  const show = ({ correctsId, ...row }) => {
    const before = earlier.get(correctsId);
    return { ...toVitals(row), replaced: before ? show(before) : null };
  };
  return { rows: rows.map(show), total };
}

/** Taken now: for the stay or the visit the patient is in, or in between. */
export async function takeReadings(user, patientId, body) {
  await findRecord(user, patientId);
  const readings = readReadings(body);
  await writeInPlace(user, patientId, (tx, place) =>
    tx.vitalSigns.create({ data: { ...readings, ...place, hospitalId: user.hospitalId, patientId, recordedById: user.id } }),
  );
}

/** The right numbers for readings written down wrong, all of them again, and what was wrong. */
export async function correctReadings(user, patientId, id, body) {
  await findRecord(user, patientId);
  const readings = readReadings(body);
  const correctReason = readText(body, 'reason', 'What was wrong', { maxLength: 255, required: true });
  const wrong = await prisma.vitalSigns.findFirst({
    where: { id, patientId, hospitalId: user.hospitalId },
    select: { appointmentId: true, admissionId: true, transfusionId: true, createdAt: true, correction: { select: { id: true } } },
  });
  if (!wrong) throw ApiError.notFound('These readings were not found');
  const taken = () => ApiError.conflict('Someone has already corrected these readings. Look at them again.', { code: 'CORRECTED' });
  const { correction, ...place } = wrong;
  if (correction) throw taken();
  try {
    await prisma.vitalSigns.create({
      data: { ...readings, ...place, hospitalId: user.hospitalId, patientId, recordedById: user.id, correctsId: id, correctedAt: new Date(), correctReason },
    });
  } catch (error) {
    throw error.code === 'P2002' ? taken() : error;
  }
}
