import { permissionsOf } from '../../config/permissions.js';
import { toChecklist } from '../../config/surgeryChecks.js';
import prisma from '../../lib/prisma.js';
import { patientSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, isDay, localDay, onDay } from '../../utils/localTime.js';
import { isId } from '../../utils/readBody.js';
import { staysOf } from './admissionView.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { toPatient } from './patient.service.js';
import { readAlerts } from './patientAlerts.service.js';
import { readAllergies } from './visit.service.js';

/** Reading operations: the day's list, and one with all that was written about it. */

const name = { select: { id: true, name: true } };
const surgerySelect = {
  id: true, surgeryNo: true, admissionId: true, operation: true, site: true, startsAt: true, endsAt: true, isEmergency: true, note: true, status: true,
  inRoomAt: true, begunAt: true, outOfRoomAt: true, backOnWardAt: true, recoveryNote: true, cancelledAt: true, cancelReason: true, createdAt: true,
  room: name, surgeon: name, anaesthetist: name, service: name, createdBy: name, cancelledBy: name,
  admission: { select: { status: true, admissionNo: true, patient: { select: patientSelect }, stays: { where: { endedAt: null }, select: { wardName: true, bedName: true } } } },
};

function toSurgery({ admission, createdBy, cancelledBy, ...surgery }) {
  const [bed = null] = admission.stays;
  return { ...surgery, createdBy: createdBy.name, cancelledBy: cancelledBy?.name ?? null, admissionNo: admission.admissionNo, isAdmitted: admission.status === 'ADMITTED', patient: toPatient(admission.patient), bed };
}

/** The operations of every stay this person may open, and those they took part in. */
export const visibleTo = (user) => ({
  hospitalId: user.hospitalId,
  OR: [{ admission: staysOf(user) }, { surgeonId: user.id }, { anaesthetistId: user.id }, { members: { some: { userId: user.id, removedAt: null } } }],
});

/** One day's list in the order it is worked through, or every operation of one stay. */
export async function listSurgeries(user, query) {
  const admissionId = Number(query.admissionId);
  const where = { ...visibleTo(user), ...(isId(admissionId) ? { admissionId } : { startsAt: onDay(isDay(query.day) ? query.day : localDay()) }) };
  const surgeries = await prisma.surgery.findMany({ where, select: surgerySelect, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 200 });
  return surgeries.map(toSurgery);
}

/** What was written down in the room (surgeryRecord.service.js). Lines crossed out stay to be seen. */
const crossedOut = { removedAt: true, removeReason: true };
const recordSelect = {
  counts: { select: { id: true, phase: true, items: true, agrees: true, note: true, createdAt: true, countedBy: name, countedWith: name }, orderBy: { id: 'asc' } },
  members: { where: { removedAt: null }, select: { id: true, role: true, userId: true, name: true }, orderBy: [{ role: 'asc' }, { id: 'asc' }] },
  implants: {
    select: { id: true, name: true, maker: true, productCode: true, batchNo: true, serialNo: true, expiresOn: true, place: true, createdAt: true, addedBy: name, ...crossedOut },
    orderBy: { id: 'asc' },
  },
  samples: { select: { id: true, name: true, note: true, createdAt: true, addedBy: name, labOrder: { select: { id: true, status: true } }, ...crossedOut }, orderBy: { id: 'asc' } },
  readings: {
    select: {
      id: true, takenAt: true, systolic: true, diastolic: true, pulse: true, oxygen: true, respiration: true, carbonDioxide: true, temperature: true, pain: true,
      score: true, scoreTotal: true, note: true, cancelledAt: true, cancelReason: true, recordedBy: name,
    },
    orderBy: [{ takenAt: 'asc' }, { id: 'asc' }],
  },
};

const toRecord = ({ counts, members, implants, samples, readings, outOfRoomAt }) => ({
  counts: counts.map(({ countedBy, countedWith, ...count }) => ({ ...count, countedBy: countedBy.name, countedWith: countedWith.name })),
  members,
  implants: implants.map(({ addedBy, expiresOn, ...implant }) => ({ ...implant, expiresOn: fromDateColumn(expiresOn), addedBy: addedBy.name })),
  samples: samples.map(({ addedBy, ...sample }) => ({ ...sample, addedBy: addedBy.name })),
  readings: readings.map(({ recordedBy, temperature, ...reading }) => ({
    ...reading,
    temperature: temperature === null ? null : Number(temperature),
    inRecovery: Boolean(outOfRoomAt && reading.takenAt >= outOfRoomAt),
    recordedBy: recordedBy.name,
  })),
});

/** What a nurse needs from the doctors' notes: how it was done and what to do now, not what was found. */
const FOR_NURSES = ['type', 'airwayIs', 'airway', 'bloodLossMl', 'instructions'];

export async function getSurgery(user, id) {
  const surgery = await prisma.surgery.findFirst({
    where: { id, ...visibleTo(user) },
    select: {
      ...surgerySelect,
      ...recordSelect,
      checks: { select: { step: true, items: true, note: true, createdAt: true, createdBy: name }, orderBy: { id: 'asc' } },
      notes: { select: { id: true, kind: true, version: true, details: true, reason: true, createdAt: true, writtenBy: name }, orderBy: { version: 'desc' } },
      hospital: { select: letterheadSelect },
    },
  });
  if (!surgery) throw ApiError.notFound('Operation not found');
  const { checks, notes, hospital, counts, members, implants, samples, readings, ...rest } = surgery;
  const isDoctor = permissionsOf(user.role).includes('consultation:write');
  const shown = notes.map(({ writtenBy, details, ...note }) => ({
    ...note,
    details: isDoctor ? details : Object.fromEntries(FOR_NURSES.filter((field) => field in details).map((field) => [field, details[field]])),
    writtenBy: writtenBy.name,
  }));
  return {
    ...toSurgery(rest),
    ...toRecord(surgery),
    ...(await readAllergies(rest.admission.patient.id)),
    alerts: await readAlerts(user, rest.admission.patient.id),
    checklist: toChecklist(),
    checks: checks.map(({ createdBy, ...check }) => ({ ...check, createdBy: createdBy.name })),
    notes: isDoctor ? shown : shown.filter((note, i) => shown.findIndex((other) => other.kind === note.kind) === i),
    hospital: toLetterhead(hospital),
  };
}

/** The stay an operation belongs to, if this person may open it. */
export async function findStayOf(user, id) {
  const surgery = await prisma.surgery.findFirst({ where: { id, ...visibleTo(user) }, select: { admissionId: true } });
  if (!surgery) throw ApiError.notFound('Operation not found');
  return surgery.admissionId;
}
