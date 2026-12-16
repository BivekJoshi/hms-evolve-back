import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { patientSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, onDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { moveDay } from '../../utils/payMath.js';
import { readChoice, readId, readText } from '../../utils/readBody.js';
import { toPatient } from './patient.service.js';

/**
 * Patients to phone: booked for tomorrow, asked to come back and not booked yet, or
 * due for a vaccination. Nothing is stored until someone has called. One that got
 * through leaves the list; an unanswered call stays on it.
 */

const SETTLED = ['REACHED', 'WRONG_NUMBER', 'DECLINED'];

const notSettled = (kind, id) => Prisma.sql`
  NOT EXISTS (SELECT 1 FROM reminder_calls call WHERE call.kind = ${kind}::"ReminderKind" AND call.source_id = ${id} AND call.outcome <> 'NO_ANSWER')`;

const name = { select: { id: true, name: true } };
const person = {
  select: {
    ...patientSelect,
    // Someone else's number, for a patient who has none or doesn't pick up.
    contacts: { where: { removedAt: null }, select: { name: true, relation: true, phone: true }, orderBy: [{ callFirst: 'desc' }, { id: 'asc' }], take: 1 },
  },
};

const KINDS = {
  /** Booked for tomorrow. */
  APPOINTMENT: {
    find: (hospitalId, today) => {
      const { gte, lt } = onDay(moveDay(today, 1));
      return Prisma.sql`
        SELECT a.id, a.starts_at AS due FROM appointments a
        WHERE a.hospital_id = ${hospitalId} AND a.status = 'BOOKED' AND a.starts_at >= ${gte} AND a.starts_at < ${lt} AND ${notSettled('APPOINTMENT', Prisma.sql`a.id`)}`;
    },
    read: async (where) => {
      const rows = await prisma.appointment.findMany({ where, select: { id: true, startsAt: true, patient: person, doctor: name } });
      return rows.map(({ startsAt, ...row }) => ({ ...row, at: startsAt }));
    },
  },
  /** The doctor wrote down a day to come back, and the patient has no visit with them since. */
  FOLLOW_UP: {
    find: (hospitalId, today) => Prisma.sql`
      SELECT c.id, c.follow_up_on AS due FROM consultations c JOIN patients p ON p.id = c.patient_id
      WHERE c.hospital_id = ${hospitalId} AND c.finished_at IS NOT NULL AND p.died_at IS NULL
        AND c.follow_up_on BETWEEN ${toDateColumn(moveDay(today, -30))}::date AND ${toDateColumn(moveDay(today, 3))}::date
        AND NOT EXISTS (
          SELECT 1 FROM appointments a
          WHERE a.patient_id = c.patient_id AND a.doctor_id = c.doctor_id AND a.starts_at > c.finished_at AND a.id IS DISTINCT FROM c.appointment_id AND a.status NOT IN ('CANCELLED', 'NO_SHOW'))
        AND NOT EXISTS (SELECT 1 FROM admissions s WHERE s.patient_id = c.patient_id AND s.status = 'ADMITTED')
        AND ${notSettled('FOLLOW_UP', Prisma.sql`c.id`)}`,
    read: async (where) => {
      const rows = await prisma.consultation.findMany({ where, select: { id: true, followUpOn: true, patient: person, doctor: name } });
      return rows.map(({ followUpOn, ...row }) => ({ ...row, day: fromDateColumn(followUpOn) }));
    },
  },
  /** The next dose is due. Which vaccine it is stays in the patient's record. */
  VACCINATION: {
    find: (hospitalId, today) => Prisma.sql`
      SELECT v.id, v.next_due_on AS due FROM vaccinations v JOIN patients p ON p.id = v.patient_id
      WHERE v.hospital_id = ${hospitalId} AND v.removed_at IS NULL AND p.died_at IS NULL
        AND v.next_due_on BETWEEN ${toDateColumn(moveDay(today, -60))}::date AND ${toDateColumn(moveDay(today, 7))}::date
        AND NOT EXISTS (
          SELECT 1 FROM vaccinations later
          WHERE later.patient_id = v.patient_id AND lower(later.vaccine) = lower(v.vaccine) AND later.given_on > v.given_on AND later.removed_at IS NULL)
        AND ${notSettled('VACCINATION', Prisma.sql`v.id`)}`,
    read: async (where) => {
      const rows = await prisma.vaccination.findMany({ where, select: { id: true, nextDueOn: true, patient: person } });
      return rows.map(({ nextDueOn, ...row }) => ({ ...row, day: fromDateColumn(nextDueOn) }));
    },
  },
};

const callSelect = { id: true, outcome: true, note: true, createdAt: true, calledBy: { select: { name: true } } };
const toCall = ({ calledBy, ...call }) => ({ ...call, by: calledBy.name });

export async function listReminders(user, query) {
  const { hospitalId } = user;
  const today = localDay();
  const names = Object.keys(KINDS);
  const kind = names.includes(query.kind) ? query.kind : names[0];
  const counts = Object.fromEntries(
    await Promise.all(names.map(async (each) => [each, (await prisma.$queryRaw`SELECT count(*)::int AS count FROM (${KINDS[each].find(hospitalId, today)}) waiting`)[0].count])),
  );
  const page = await paginate(query, {
    find: async ({ skip, take }) => {
      const found = await prisma.$queryRaw`SELECT id FROM (${KINDS[kind].find(hospitalId, today)}) waiting ORDER BY due, id LIMIT ${take} OFFSET ${skip}`;
      const ids = found.map((row) => row.id);
      const [rows, calls] = await Promise.all([
        KINDS[kind].read({ id: { in: ids }, hospitalId }),
        prisma.reminderCall.findMany({ where: { hospitalId, kind, sourceId: { in: ids } }, select: { ...callSelect, sourceId: true }, orderBy: { id: 'desc' } }),
      ]);
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        total: counts[kind],
        rows: ids.map((id) => {
          const { patient: { contacts: [contact = null], ...patient }, ...row } = byId.get(id);
          return { ...row, kind, patient: toPatient(patient), contact, calls: calls.filter((call) => call.sourceId === id).map(({ sourceId: _, ...call }) => toCall(call)) };
        }),
      };
    },
  });
  return { ...page, kind, counts };
}

/** The calls that were made, newest first. */
export function listCalls(user, query) {
  const where = { hospitalId: user.hospitalId };
  return paginate(query, {
    count: () => prisma.reminderCall.count({ where }),
    find: async (range) => {
      const calls = await prisma.reminderCall.findMany({ where, ...range, select: { ...callSelect, kind: true, patient: { select: patientSelect } }, orderBy: { id: 'desc' } });
      return calls.map((call) => ({ ...toCall(call), patient: toPatient(call.patient) }));
    },
  });
}

const SOURCES = { APPOINTMENT: 'appointment', FOLLOW_UP: 'consultation', VACCINATION: 'vaccination' };

/** Write down a call and what came of it. Two people calling about the same thing: the second is told. */
export async function recordCall(user, body) {
  const { hospitalId } = user;
  const kind = readChoice(body.kind, Object.keys(SOURCES), 'Choose what the call was about');
  const sourceId = readId(body.sourceId, 'Choose what the call was about');
  const outcome = readChoice(body.outcome, [...SETTLED, 'NO_ANSWER'], 'Choose what came of the call');
  const note = readText(body, 'note', 'The note', { maxLength: 255 });
  const source = await prisma[SOURCES[kind]].findFirst({ where: { id: sourceId, hospitalId }, select: { patientId: true, patient: { select: { id: true, name: true } } } });
  if (!source) throw ApiError.notFound('This is no longer on the list');
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${source.patientId} FOR NO KEY UPDATE`;
    const settled = await tx.reminderCall.findFirst({ where: { hospitalId, kind, sourceId, outcome: { in: SETTLED } }, select: { calledBy: { select: { name: true } } } });
    if (settled) throw ApiError.conflict(`${settled.calledBy.name} has already called about this.`, { code: 'ALREADY_CALLED' });
    await tx.reminderCall.create({ data: { hospitalId, kind, sourceId, outcome, note, patientId: source.patientId, calledById: user.id } });
  });
  return { patient: source.patient };
}
