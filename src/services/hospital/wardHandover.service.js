import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readId, readText } from '../../utils/readBody.js';
import { notify } from './notice.service.js';
import { lockStay } from './stayAccount.service.js';
import { changeNurse } from './stayPlan.service.js';
import { readWardBoard } from './wardBoard.service.js';

/**
 * A ward handed from one shift to the next. What is still open is worked out here
 * and not typed: late doses, readings that are due, and the note for the next shift
 * of each patient. Whoever starts signs that they have taken over, and the patients
 * of the nurse who leaves become theirs.
 */

const PAST_LENGTH = 20;
const SOON_MS = 2 * 60 * 60 * 1000;

const name = { select: { name: true } };
const handoverSelect = {
  id: true, note: true, lateReason: true, givenAt: true, givenById: true, takenAt: true,
  givenBy: name,
  takenBy: name,
};
const toHandover = (user, { givenById, givenBy, takenBy, ...handover }) => ({
  ...handover,
  givenBy: givenBy.name,
  takenBy: takenBy?.name ?? null,
  canTake: !handover.takenAt && givenById !== user.id,
});

/** Whoever is on this ward now or starts within two hours, by the roster. */
async function peopleNext(hospitalId, wardId) {
  const now = Date.now();
  const shifts = await prisma.shift.findMany({ where: { hospitalId, wardId, startsAt: { lte: new Date(now + SOON_MS) }, endsAt: { gt: new Date(now) } }, select: { userId: true } });
  return shifts.map((shift) => shift.userId);
}

/** `{ wardId, note, lateReason, requestKey }`. Where something is late, the reason is asked for. */
export async function giveWard(user, body) {
  const wardId = readId(body.wardId, 'Choose a ward');
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const note = readText(body, 'note', 'The note', { maxLength: 1000 });
  const lateReason = readText(body, 'lateReason', 'The reason', { maxLength: 255 });
  const { wards } = await readWardBoard(user);
  const ward = wards.find((item) => item.id === wardId);
  if (!ward) throw ApiError.conflict('Nobody is on this ward. There is nothing to hand over.', { code: 'WARD_EMPTY' });

  const lines = ward.patients.map((patient) => ({
    admissionId: patient.id,
    bedName: patient.bedName,
    lateDoses: patient.lateDoses.map((dose) => dose.name),
    readingDueAt: patient.isReadingDue ? patient.nextReadingAt : null,
    note: patient.handover?.text ?? null,
  }));
  const isLate = lines.some((line) => line.lateDoses.length || line.readingDueAt);
  if (isLate && !lateReason) throw ApiError.badRequest('Some doses or readings are late. Write why, or give them first.', { code: 'SAY_WHY' });

  const where = { hospitalId_requestKey: { hospitalId: user.hospitalId, requestKey } };
  if (!(await prisma.wardHandover.findUnique({ where, select: { id: true } }))) {
    try {
      await prisma.wardHandover.create({ data: { hospitalId: user.hospitalId, wardId, note, lateReason: isLate ? lateReason : null, requestKey, givenById: user.id, lines: { create: lines } } });
    } catch (error) {
      if (error.code === 'P2002') return; // pressed twice
      throw error;
    }
    await notify(user, { to: await peopleNext(user.hospitalId, wardId), text: `${user.name} hands over ${ward.name}`, page: 'WARD_BOARD' });
  }
}

/** "I have taken over." The patients of the nurse who leaves go with the ward. */
export async function takeWard(user, id) {
  const handover = await prisma.wardHandover.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { wardId: true, givenById: true } });
  if (!handover) throw ApiError.notFound('Handover not found');
  if (handover.givenById === user.id) throw ApiError.badRequest('Someone else has to take over from you');

  await prisma.$transaction(async (tx) => {
    const { count } = await tx.wardHandover.updateMany({ where: { id, takenAt: null }, data: { takenAt: new Date(), takenById: user.id } });
    if (!count) throw ApiError.conflict('A colleague has already taken over.', { code: 'ALREADY_TAKEN' });
    if (user.role !== 'NURSE') return;
    const patients = await tx.patientNurse.findMany({
      where: { nurseId: handover.givenById, endedAt: null, admission: { status: 'ADMITTED', stays: { some: { endedAt: null, bed: { wardId: handover.wardId } } } } },
      select: { admissionId: true },
      orderBy: { admissionId: 'asc' }, // always in the same order, so two people never wait for each other
    });
    for (const { admissionId } of patients) {
      if ((await lockStay(tx, user, admissionId)).status === 'ADMITTED') await changeNurse(tx, user, admissionId, user.id);
    }
  });
}

/** The board, with the latest handover of each ward. */
export async function openBoard(user) {
  const { wards } = await readWardBoard(user);
  const latest = await prisma.wardHandover.findMany({
    where: { wardId: { in: wards.map((ward) => ward.id) } },
    distinct: ['wardId'],
    select: { wardId: true, ...handoverSelect },
    orderBy: [{ wardId: 'asc' }, { id: 'desc' }],
  });
  const ofWard = new Map(latest.map(({ wardId, ...handover }) => [wardId, toHandover(user, handover)]));
  return { wards: wards.map((ward) => ({ ...ward, handover: ofWard.get(ward.id) ?? null })) };
}

/** Earlier handovers of a ward, with what was open in each. */
export async function listHandovers(user, wardId) {
  const ward = await prisma.ward.findFirst({ where: { id: wardId, hospitalId: user.hospitalId }, select: { id: true, name: true } });
  if (!ward) throw ApiError.notFound('Ward not found');
  const handovers = await prisma.wardHandover.findMany({
    where: { wardId },
    select: {
      ...handoverSelect,
      lines: { select: { id: true, admissionId: true, bedName: true, lateDoses: true, readingDueAt: true, note: true, admission: { select: { patient: { select: { name: true, patientNo: true } } } } }, orderBy: { id: 'asc' } },
    },
    orderBy: { id: 'desc' },
    take: PAST_LENGTH,
  });
  return {
    ward,
    handovers: handovers.map(({ lines, ...handover }) => ({ ...toHandover(user, handover), lines: lines.map(({ admission, ...line }) => ({ ...line, patient: admission.patient })) })),
  };
}
