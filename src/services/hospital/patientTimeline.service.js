import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { readingsThatCount, vitalsSelect } from '../../lib/selects.js';
import { atMinute, betweenDays, fromDateColumn, isDay, localDay, toDateColumn } from '../../utils/localTime.js';
import { staysOf } from './admissionView.service.js';
import { visibleTo } from './appointment.service.js';
import { emergenciesOf } from './emergencyAccess.service.js';
import { isReal } from './maternityView.service.js';
import { findRecord, papersOf, worksWith } from './patientAccess.service.js';
import { toVitals } from './visit.service.js';

/**
 * Everything that happened to a patient, in one line through time. Each source is
 * one kind of thing from one table, and says who may see it; a kind somebody can't
 * see is named in `hidden`, and one with more than fits in `cut`, so that the line
 * never looks complete when it isn't.
 *
 * An entry is `{ kind, code, at, title, detail, by }` and what it opens, `target`.
 * The frontend has the words for kinds and codes (constants/timeline.js there).
 */

const PER_SOURCE = 100;
const name = { select: { name: true } };
const FIRST_DAY = '1900-01-01';

const everyone = () => true;
const medical = ({ isMedical }) => isMedical;
const doctors = ({ isDoctor }) => isDoctor;
const may = (permission) => ({ allowed }) => allowed.includes(permission);

/** Whoever has the record reads that they were there. The visit itself opens only for those it is open to. */
const emergencyPage = (id, { emergencies }) => (emergencies.has(id) ? { page: 'EMERGENCY', id } : null);

/** `read(scope)` gives rows of `table` by time (`at`), and `show(row, scope)` the entry. */
const SOURCES = [
  {
    kind: 'VISIT', for: everyone, table: 'appointment', at: 'startsAt',
    where: ({ user, patientId }) => ({ AND: [visibleTo(user), { patientId, OR: [{ startsAt: { lte: new Date() } }, { status: 'CANCELLED' }] }] }),
    select: { status: true, reason: true, cancelReason: true, isWalkIn: true, doctor: name },
    show: ({ id, status, reason, cancelReason, doctor }) => ({ code: status, detail: cancelReason ?? reason, by: doctor.name, target: { page: 'VISIT', id } }),
  },
  {
    kind: 'EMERGENCY', for: everyone, table: 'emergencyVisit', at: 'arrivedAt',
    select: { cameBy: true, complaint: true, createdBy: name, triages: { select: { priority: true, note: true }, orderBy: { id: 'asc' } } },
    show: ({ id, cameBy, complaint, createdBy, triages }, scope) => ({
      code: cameBy, title: complaint, by: createdBy.name, target: emergencyPage(id, scope),
      detail: (scope.isMedical && triages.map(({ priority, note }) => `Priority ${priority}${note ? `: ${note}` : ''}`).join('\n')) || null,
    }),
  },
  {
    kind: 'EMERGENCY_END', for: everyone, table: 'emergencyEnd', at: 'createdAt',
    where: ({ ofPatient }) => ({ undoneAt: null, visit: ofPatient }),
    select: { outcome: true, note: true, visitId: true, endedBy: name },
    show: ({ outcome, note, visitId, endedBy }, scope) => ({ code: outcome, detail: scope.isMedical ? note : null, by: endedBy.name, target: emergencyPage(visitId, scope) }),
  },
  {
    // A join writes a second row when somebody was saving at that moment.
    kind: 'JOINED', for: everyone, table: 'patientJoin', at: 'createdAt', distinct: ['fromPatientId'],
    where: ({ user, patientId }) => ({ hospitalId: user.hospitalId, toPatientId: patientId }),
    select: { reason: true, moved: true, fromPatient: { select: { patientNo: true, name: true } }, createdBy: name },
    show: ({ reason, moved: { other = {} }, fromPatient, createdBy }) => ({
      title: `Patient ${fromPatient.patientNo}, ${fromPatient.name}`, by: createdBy.name,
      detail: [reason, ...['phone', 'address'].filter((field) => other[field]).map((field) => `The ${field} written there: ${other[field]}`)].join('\n'),
    }),
  },
  {
    kind: 'CONSULTATION', for: doctors, table: 'consultation', at: 'finishedAt',
    select: { kind: true, complaint: true, diagnosis: true, advice: true, appointmentId: true, admissionId: true, doctor: name },
    show: ({ kind, complaint, diagnosis, advice, appointmentId, admissionId, doctor }) => ({
      code: kind, title: diagnosis ?? complaint, detail: diagnosis ? complaint : advice, by: doctor.name,
      target: appointmentId ? { page: 'VISIT', id: appointmentId } : { page: 'STAY', id: admissionId },
    }),
  },
  {
    kind: 'PRESCRIPTION', for: medical, table: 'consultation', at: 'finishedAt',
    where: ({ ofPatient }) => ({ ...ofPatient, medicines: { some: {} } }),
    select: { medicines: { select: { name: true }, orderBy: { position: 'asc' } }, doctor: name },
    show: ({ medicines, doctor }) => ({ title: medicines.map((medicine) => medicine.name).join(', '), by: doctor.name }),
  },
  {
    kind: 'STAY', for: everyone, table: 'admission', at: 'admittedAt',
    where: ({ user, patientId }) => ({ AND: [staysOf(user), { patientId, status: { not: 'CANCELLED' } }] }),
    select: { admissionNo: true, doctor: name, stays: { select: { wardName: true, bedName: true }, orderBy: { id: 'asc' }, take: 1 } },
    show: ({ id, stays: [bed], doctor }) => ({ code: 'ADMITTED', title: bed ? `${bed.wardName}, bed ${bed.bedName}` : null, by: doctor.name, target: { page: 'STAY', id } }),
  },
  {
    kind: 'STAY', for: everyone, table: 'admission', at: 'dischargedAt',
    where: ({ user, patientId }) => ({ AND: [staysOf(user), { patientId }] }),
    select: { outcome: true, outcomeNote: true, dischargedBy: name },
    show: ({ id, outcome, outcomeNote, dischargedBy }) => ({ code: outcome ?? 'HOME', detail: outcomeNote, by: dischargedBy?.name, target: { page: 'STAY', id } }),
  },
  {
    kind: 'READINGS', for: medical, table: 'vitalSigns', at: 'createdAt',
    where: ({ ofPatient }) => ({ ...ofPatient, ...readingsThatCount }),
    select: vitalsSelect,
    show: (row) => {
      const { recordedBy, ...readings } = toVitals(row);
      return { readings, by: recordedBy };
    },
  },
  {
    kind: 'DOSE', for: medical, table: 'wardMedicine', at: 'givenAt',
    where: ({ ofStay }) => ({ ...ofStay, cancelledAt: null }),
    select: { outcome: true, dose: true, note: true, prescribed: name, recordedBy: name },
    show: ({ outcome, dose, note, prescribed, recordedBy }) => ({ code: outcome, title: prescribed.name, detail: [dose, note].filter(Boolean).join('. ') || null, by: recordedBy.name }),
  },
  {
    kind: 'NOTE', for: medical, table: 'patientNote', at: 'createdAt',
    where: ({ ofPatient, isDoctor }) => ({ ...ofPatient, ...(isDoctor ? {} : { isNursing: true }) }),
    select: { kind: true, text: true, writtenBy: name },
    show: ({ kind, text, writtenBy }) => ({ code: kind, detail: text, by: writtenBy.name }),
  },
  {
    kind: 'NURSING_NOTE', for: medical, table: 'nursingNote', at: 'createdAt',
    where: ({ ofStay }) => ofStay,
    select: { kind: true, text: true, writtenBy: name },
    show: ({ kind, text, writtenBy }) => ({ code: kind, detail: text, by: writtenBy.name }),
  },
  {
    kind: 'LAB', for: doctors, table: 'labOrder', at: 'createdAt',
    select: { status: true, isUrgent: true, tests: { select: { name: true }, orderBy: { id: 'asc' } }, orderedBy: name },
    show: ({ status, tests, orderedBy }) => ({ code: status, title: tests.map((test) => test.name).join(', '), by: orderedBy.name }),
  },
  {
    kind: 'IMAGING', for: doctors, table: 'imagingOrder', at: 'createdAt',
    select: { status: true, studies: { select: { name: true }, orderBy: { id: 'asc' } }, orderedBy: name },
    show: ({ status, studies, orderedBy }) => ({ code: status, title: studies.map((study) => study.name).join(', '), by: orderedBy.name }),
  },
  {
    kind: 'OPERATION', for: medical, table: 'surgery', at: 'startsAt',
    where: ({ ofStay }) => ofStay,
    select: { operation: true, site: true, status: true, surgeon: name },
    show: ({ id, operation, site, status, surgeon }) => ({ code: status, title: operation, detail: site, by: surgeon.name, target: { page: 'SURGERY', id } }),
  },
  {
    kind: 'PROBLEM', for: doctors, table: 'problem', at: 'createdAt',
    where: ({ ofPatient }) => ({ ...ofPatient, OR: [{ closedAs: null }, { closedAs: 'RESOLVED' }] }),
    select: { name: true, note: true, addedBy: name },
    show: ({ name: title, note, addedBy }) => ({ code: 'ADDED', title, detail: note, by: addedBy.name }),
  },
  {
    kind: 'PROBLEM', for: doctors, table: 'problem', at: 'closedAt',
    where: ({ ofPatient }) => ({ ...ofPatient, closedAs: 'RESOLVED' }),
    select: { name: true, closedNote: true, closedBy: name },
    show: ({ name: title, closedNote, closedBy }) => ({ code: 'RESOLVED', title, detail: closedNote, by: closedBy.name }),
  },
  {
    kind: 'ALLERGY', for: medical, table: 'allergy', at: 'createdAt',
    where: ({ ofPatient }) => ({ ...ofPatient, removedAt: null }),
    select: { substance: true, reaction: true, addedBy: name },
    show: ({ substance, reaction, addedBy }) => ({ title: substance, detail: reaction, by: addedBy.name }),
  },
  {
    kind: 'WARNING', for: medical, table: 'patientWarning', at: 'createdAt',
    select: { kind: true, detail: true, addedBy: name },
    show: ({ kind, detail, addedBy }) => ({ code: kind, title: detail, by: addedBy.name }),
  },
  {
    kind: 'RESUSCITATION', for: medical, table: 'resuscitation', at: 'createdAt',
    select: { choice: true, reason: true, decidedBy: name },
    show: ({ choice, reason, decidedBy }) => ({ code: choice, detail: reason, by: decidedBy.name }),
  },
  {
    kind: 'VACCINATION', for: medical, table: 'vaccination', at: 'givenOn', isDay: true,
    where: ({ ofPatient }) => ({ ...ofPatient, removedAt: null }),
    select: { vaccine: true, doseNo: true, note: true, addedBy: name },
    show: ({ vaccine, doseNo, note, addedBy }) => ({ title: doseNo ? `${vaccine}, dose ${doseNo}` : vaccine, detail: note, by: addedBy.name }),
  },
  {
    kind: 'BLOOD', for: medical, table: 'transfusion', at: 'startedAt',
    select: { unit: { select: { unitNo: true, component: true, bloodGroup: true } }, reaction: { select: { signs: true } }, startedBy: name },
    show: ({ unit, reaction, startedBy }) => ({ code: reaction ? 'REACTION' : unit.component, title: `Unit ${unit.unitNo}, ${unit.bloodGroup}`, detail: reaction?.signs ?? null, by: startedBy.name }),
  },
  {
    kind: 'WOUND', for: medical, table: 'woundCheck', at: 'createdAt',
    where: ({ ofPatient }) => ({ wound: { ...ofPatient, OR: [{ closedAs: null }, { closedAs: 'HEALED' }] } }),
    select: { looks: true, dressing: true, wound: { select: { kind: true, place: true } }, checkedBy: name },
    show: ({ looks, dressing, wound, checkedBy }) => ({ code: wound.kind, title: wound.place, detail: [looks, dressing].filter(Boolean).join('. ') || null, by: checkedBy.name }),
  },
  {
    kind: 'CONSENT', for: medical, table: 'consent', at: 'createdAt',
    select: { isGiven: true, detail: true, givenBy: true, takenBy: name },
    show: ({ isGiven, detail, givenBy, takenBy }) => ({ code: isGiven ? 'YES' : 'NO', title: detail, detail: givenBy, by: takenBy.name }),
  },
  {
    kind: 'CARE_PLAN', for: medical, table: 'carePlan', at: 'createdAt',
    select: { problem: true, goal: true, startedBy: name },
    show: ({ problem, goal, startedBy }) => ({ code: 'STARTED', title: problem, detail: goal, by: startedBy.name }),
  },
  {
    kind: 'CARE_PLAN', for: medical, table: 'carePlanEntry', at: 'createdAt',
    where: ({ ofPatient }) => ({ carePlan: ofPatient }),
    select: { kind: true, text: true, carePlan: { select: { problem: true } }, writtenBy: name },
    show: ({ kind, text, carePlan, writtenBy }) => ({ code: kind, title: carePlan.problem, detail: text, by: writtenBy.name }),
  },
  {
    kind: 'CARE_PLAN', for: medical, table: 'carePlan', at: 'endedAt',
    select: { problem: true, outcome: true, endedBy: name },
    show: ({ problem, outcome, endedBy }) => ({ code: 'ENDED', title: problem, detail: outcome, by: endedBy.name }),
  },
  {
    kind: 'MATERNITY', for: medical, table: 'pregnancy', at: 'createdAt',
    where: ({ ofPatient }) => ({ ...ofPatient, ...isReal }),
    select: { startedBy: name },
    show: ({ startedBy }) => ({ code: 'STARTED', by: startedBy.name }),
  },
  {
    kind: 'MATERNITY', for: medical, table: 'pregnancyCheck', at: 'createdAt',
    where: ({ ofPatient }) => ({ cancelledAt: null, pregnancy: { ...ofPatient, ...isReal } }),
    select: { note: true, checkedBy: name },
    show: ({ note, checkedBy }) => ({ code: 'CHECK', detail: note, by: checkedBy.name }),
  },
  {
    kind: 'MATERNITY', for: medical, table: 'labourReading', at: 'takenAt',
    where: ({ ofPatient }) => ({ cancelledAt: null, pregnancy: { ...ofPatient, ...isReal } }),
    select: { dilatation: true, note: true, recordedBy: name },
    show: ({ dilatation, note, recordedBy }) => ({ code: 'LABOUR', title: dilatation === null ? null : `${dilatation} cm open`, detail: note, by: recordedBy.name }),
  },
  {
    kind: 'MATERNITY', for: medical, table: 'birth', at: 'bornAt',
    where: ({ ofPatient }) => ({ cancelledAt: null, pregnancy: ofPatient }),
    select: { deliveredBy: true, complications: true, _count: { select: { babies: true } } },
    show: ({ deliveredBy, complications, _count: { babies } }) => ({ code: 'BIRTH', title: babies > 1 ? `${babies} babies` : null, detail: complications, by: deliveredBy }),
  },
  {
    kind: 'MATERNITY', for: medical, table: 'pregnancyEnding', at: 'day', isDay: true,
    where: ({ ofPatient }) => ({ cancelledAt: null, endedAs: { not: 'MISTAKE' }, pregnancy: ofPatient }),
    select: { endedAs: true, note: true, endedBy: name },
    show: ({ endedAs, note, endedBy }) => ({ code: `ENDED_${endedAs}`, detail: note, by: endedBy.name }),
  },
  {
    kind: 'MATERNITY', for: medical, table: 'baby', at: 'bornAt',
    where: ({ ofPatient }) => ({ ...ofPatient, birth: { cancelledAt: null } }),
    select: { condition: true, birth: { select: { deliveredBy: true } } },
    show: ({ condition, birth }) => ({ code: 'BORN', detail: condition, by: birth.deliveredBy }),
  },
  {
    kind: 'CERTIFICATE', for: everyone, table: 'certificate', at: 'createdAt',
    where: ({ ofPatient, isDoctor }) => ({ ...ofPatient, cancelledAt: null, ...(isDoctor ? {} : { othersMayPrint: true }) }),
    select: { kind: true, title: true, issuedBy: name },
    show: ({ kind, title, issuedBy }) => ({ code: kind, title, by: issuedBy.name }),
  },
  {
    kind: 'REFERRAL', for: doctors, table: 'referral', at: 'createdAt',
    select: { reason: true, toPlace: true, status: true, toDoctor: name, fromDoctor: name },
    show: ({ reason, toPlace, status, toDoctor, fromDoctor }) => ({ code: status, title: toDoctor?.name ?? toPlace, detail: reason, by: fromDoctor.name }),
  },
  {
    kind: 'PAPER', for: everyone, table: 'patientPaper', at: 'createdAt',
    where: ({ user, patientId }) => ({ ...papersOf(user), patientId }),
    select: { kind: true, title: true, addedBy: name },
    show: ({ kind, title, addedBy }) => ({ code: kind, title, by: addedBy.name }),
  },
  {
    kind: 'BILL', for: may('bill:view'), table: 'bill', at: 'createdAt',
    select: { billNo: true, total: true, refund: { select: { id: true } }, createdBy: name },
    show: ({ billNo, total, refund, createdBy }) => ({ code: refund ? 'REFUNDED' : 'PAID', title: `Bill ${billNo}`, amount: Number(total), by: createdBy.name }),
  },
  {
    kind: 'DEPOSIT', for: may('deposit:view'), table: 'depositEntry', at: 'createdAt',
    where: ({ ofPatient }) => ({ ...ofPatient, change: { in: ['PAID_IN', 'PAID_OUT'] } }),
    select: { change: true, amount: true, reason: true, createdBy: name },
    show: ({ change, amount, reason, createdBy }) => ({ code: change, amount: Math.abs(Number(amount)), detail: reason, by: createdBy.name }),
  },
  {
    kind: 'DEATH', for: medical, table: 'death', at: 'diedAt',
    where: ({ ofPatient }) => ({ ...ofPatient, cancelledAt: null }),
    select: { cause: true, recordedBy: name },
    show: ({ cause, recordedBy }) => ({ title: cause, by: recordedBy.name }),
  },
];

/** The latest rows of one source in `days`, as entries, and whether there are more. */
async function readSource({ kind, table, at, isDay: hasNoTime, distinct, where = ({ ofPatient }) => ofPatient, select, show }, scope) {
  const { from, to } = scope.days;
  const range = hasNoTime ? { gte: toDateColumn(from), lte: toDateColumn(to) } : betweenDays(from, to);
  const rows = await prisma[table].findMany({
    where: { AND: [where(scope), { [at]: range }] },
    select: { ...select, id: true, [at]: true },
    orderBy: [{ [at]: 'desc' }, { id: 'desc' }],
    ...(distinct && { distinct }),
    take: PER_SOURCE + 1,
  });
  return {
    kind,
    isCut: rows.length > PER_SOURCE,
    entries: rows.slice(0, PER_SOURCE).map((row) => ({
      id: `${kind}-${table}-${at}-${row.id}`,
      kind,
      at: hasNoTime ? atMinute(fromDateColumn(row[at]), 0) : row[at],
      hasNoTime: Boolean(hasNoTime),
      code: null, title: null, detail: null, by: null, target: null,
      ...show(row, scope),
    })),
  };
}

/** `?from=&to=` as days, both included. */
export async function readTimeline(user, patientId, query) {
  await findRecord(user, patientId);
  const { hospitalId } = user;
  const emergencies = await prisma.emergencyVisit.findMany({ where: { AND: [emergenciesOf(user), { patientId }] }, select: { id: true } });
  const scope = {
    emergencies: new Set(emergencies.map(({ id }) => id)),
    user,
    patientId,
    ...worksWith(user),
    allowed: permissionsOf(user.role),
    ofPatient: { hospitalId, patientId },
    ofStay: { hospitalId, admission: { patientId } },
    days: { from: isDay(query.from) ? query.from : FIRST_DAY, to: isDay(query.to) ? query.to : localDay() },
  };
  const mine = SOURCES.filter((source) => source.for(scope));
  const read = await Promise.all(mine.map((source) => readSource(source, scope)));
  const shown = new Set(mine.map((source) => source.kind));
  return {
    entries: read.flatMap((source) => source.entries).sort((a, b) => b.at - a.at),
    cut: [...new Set(read.filter((source) => source.isCut).map((source) => source.kind))],
    hidden: [...new Set(SOURCES.map((source) => source.kind))].filter((kind) => !shown.has(kind)),
    perKind: PER_SOURCE,
  };
}
