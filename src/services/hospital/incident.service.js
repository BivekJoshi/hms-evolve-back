import { IncidentHarm, IncidentKind } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { atMinute, fromDateColumn, localDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readId, readMoment, readText } from '../../utils/readBody.js';
import { assertSame } from '../../utils/sentBefore.js';
import { findByNumber } from './bloodGroup.service.js';
import { lockHospital } from './bloodUnit.service.js';
import { notify } from './notice.service.js';
import { giveTask } from './task.service.js';

/**
 * Things that went wrong or nearly did. Anyone reports; the admins read it, with whoever
 * they ask to look into it, and nobody else. A report may hold something medical that the
 * admins don't see elsewhere, so the form says who will read it (listReaders).
 *
 * A report without a name comes in at an address of its own (reportUnnamed): nothing of
 * who sent it is kept, here, in the audit log (config/audit.js NOT_WRITTEN) or in the
 * notices, and of when it came only the day: compared with who was at work, the minute
 * would name them. The person can't find it again either.
 */

const CLOCK_SLACK_MS = 2 * 60 * 1000;
const byId = { select: { id: true, name: true } };
const by = { select: { name: true } };
const managesIncidents = (user) => permissionsOf(user.role).includes('incident:manage');

/** Everyone who reads a report, for the person writing one. */
export const listReaders = (hospitalId) =>
  prisma.user.findMany({ where: { hospitalId, isActive: true, role: 'ADMIN' }, select: { id: true, name: true }, orderBy: { name: 'asc' } });

/** Everyone who can be named in a report, or asked to look into one. */
export const listStaffNames = (hospitalId) =>
  prisma.user.findMany({ where: { hospitalId, isActive: true }, select: { id: true, name: true, role: true }, orderBy: { name: 'asc' } });

export async function readStaffId(hospitalId, value) {
  if (!value) return null;
  const id = readId(value, 'Choose who it is about');
  if (!(await prisma.user.count({ where: { id, hospitalId } }))) throw ApiError.badRequest('Choose who it is about');
  return id;
}

async function readReport(user, body) {
  const happenedAt = readMoment(body.happenedAt, 'When it happened');
  if (happenedAt.getTime() > Date.now() + CLOCK_SLACK_MS) throw ApiError.badRequest("When it happened can't be in the future");
  return {
    kind: readChoice(body.kind, Object.values(IncidentKind), 'Choose what kind of incident it was'),
    harm: readChoice(body.harm, Object.values(IncidentHarm), 'Choose how serious it was'),
    happenedAt,
    place: readText(body, 'place', 'Where it happened', { maxLength: 160, required: true }),
    text: readText(body, 'text', 'What happened', { maxLength: 4000, required: true }),
    doneAtOnce: readText(body, 'doneAtOnce', 'What was done at once', { maxLength: 2000 }),
    patientId: body.patientNo ? (await findByNumber(user.hospitalId, body.patientNo)).id : null,
    staffId: await readStaffId(user.hospitalId, body.staffId),
    requestKey: readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true }),
  };
}

async function save(hospitalId, data) {
  return prisma.$transaction(async (tx) => {
    await lockHospital(tx, hospitalId);
    const { kind, harm, happenedAt, place, text, doneAtOnce, patientId, staffId } = data;
    const sent = await tx.incident.findFirst({ where: { hospitalId, requestKey: data.requestKey }, select: { kind: true, harm: true, happenedAt: true, place: true, text: true, doneAtOnce: true, patientId: true, staffId: true, reportedById: true } });
    if (sent) {
      assertSame(sent, { reportedById: data.reportedById }, sent.reportedById ? 'with your name' : 'without a name');
      assertSame(sent, { kind, harm, happenedAt, place, text, doneAtOnce, patientId, staffId }, 'as you first wrote it');
      return null;
    }
    const { lastIncidentNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastIncidentNo: { increment: 1 } }, select: { lastIncidentNo: true } });
    return tx.incident.create({ data: { ...data, hospitalId, incidentNo: lastIncidentNo }, select: { id: true, incidentNo: true, harm: true, staffId: true } });
  });
}

const isSerious = ({ harm }) => ['SERIOUS_HARM', 'DEATH'].includes(harm);

/** The admins who follow something up: not one it is about, unless there is no other. */
export async function adminsFor(hospitalId, staffId) {
  const admins = (await listReaders(hospitalId)).map(({ id }) => id);
  const others = admins.filter((id) => id !== staffId);
  return others.length ? others : admins;
}

/** Nobody looks into, answers or closes what is about themselves, unless there is no other admin to do it. */
export async function assertNotConcerned(user, staffId) {
  if (staffId === user.id && !(await adminsFor(user.hospitalId, staffId)).includes(user.id)) {
    throw ApiError.conflict('This is about you, so another admin has to do it.', { code: 'IS_CONCERNED' });
  }
}

async function tellAdmins(teller, incident, createdAt) {
  if (incident) await notify(teller, { to: await adminsFor(teller.hospitalId, incident.staffId), text: `Incident ${incident.incidentNo} was reported`, page: 'INCIDENT', targetId: incident.id, isUrgent: isSerious(incident), createdAt });
}

export async function report(user, body) {
  await tellAdmins(user, await save(user.hospitalId, { ...(await readReport(user, body)), reportedById: user.id }));
}

export async function reportUnnamed(user, body) {
  const createdAt = atMinute(localDay(), 0);
  const incident = await save(user.hospitalId, { ...(await readReport(user, body)), reportedById: null, createdAt });
  // Told to every admin, the sender too if they are one: a missing notice would give them away.
  await tellAdmins({ hospitalId: user.hospitalId, id: 0 }, incident, createdAt);
}

/** What I reported with my name, and what came of it: only the closing words, not the notes in between. */
export async function listMine(user, query) {
  const where = { hospitalId: user.hospitalId, reportedById: user.id };
  const page = await paginate(query, {
    count: () => prisma.incident.count({ where }),
    find: (range) =>
      prisma.incident.findMany({
        where, ...range,
        select: { id: true, incidentNo: true, kind: true, harm: true, happenedAt: true, place: true, text: true, doneAtOnce: true, createdAt: true, status: true, entries: { where: { kind: 'CLOSED' }, select: { text: true, createdAt: true }, orderBy: { id: 'desc' }, take: 1 } },
        orderBy: { id: 'desc' },
      }),
  });
  return { ...page, rows: page.rows.map(({ entries: [closing], ...incident }) => ({ ...incident, outcome: incident.status === 'CLOSED' ? closing?.text ?? null : null })) };
}

// -----------------------------------------------------------------------------
// Following up
// -----------------------------------------------------------------------------

/** Those this person works on: all of them for the admins, for others what they were asked to look into. */
const seenBy = (user) => ({ hospitalId: user.hospitalId, ...(managesIncidents(user) ? {} : { assigneeId: user.id }) });

const rowSelect = {
  id: true, incidentNo: true, kind: true, harm: true, happenedAt: true, place: true, createdAt: true, status: true,
  assignee: byId, reportedBy: by, patient: { select: { id: true, patientNo: true, name: true } }, staff: byId,
};
const toRow = ({ reportedBy, ...incident }) => ({ ...incident, reportedBy: reportedBy?.name ?? null });

const STATUSES = ['NEW', 'LOOKING', 'CLOSED'];

export async function listIncidents(user, query) {
  const list = STATUSES.includes(query.list) ? query.list : 'NEW';
  const all = { ...seenBy(user), ...(Object.hasOwn(IncidentKind, query.kind ?? '') ? { kind: query.kind } : {}) };
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.incident.count({ where: { ...all, status: list } }),
      find: (range) => prisma.incident.findMany({ where: { ...all, status: list }, ...range, select: rowSelect, orderBy: list === 'CLOSED' ? { id: 'desc' } : [{ harm: 'desc' }, { id: 'asc' }] }),
    }),
    ...STATUSES.map((key) => prisma.incident.count({ where: { ...all, status: key } })),
  ]);
  return { ...page, list, rows: page.rows.map(toRow), counts: Object.fromEntries(STATUSES.map((key, i) => [key, counts[i]])) };
}

/** What I was asked to look into and isn't closed yet. */
export const countToLookInto = (user) => prisma.incident.count({ where: { hospitalId: user.hospitalId, assigneeId: user.id, status: 'LOOKING' } });

const notFound = () => ApiError.notFound('Incident not found');

export async function getIncident(user, id) {
  const row = await prisma.incident.findFirst({
    where: { id, ...seenBy(user) },
    select: {
      ...rowSelect, text: true, doneAtOnce: true,
      entries: {
        select: { id: true, kind: true, text: true, createdAt: true, writtenBy: by, task: { select: { id: true, status: true, dueOn: true, result: true, role: true, assignee: by } } },
        orderBy: { id: 'desc' },
      },
    },
  });
  if (!row) throw notFound();
  return {
    ...toRow(row),
    canManage: managesIncidents(user),
    entries: row.entries.map(({ writtenBy, task, ...entry }) => ({ ...entry, writtenBy: writtenBy.name, task: task && { ...task, dueOn: fromDateColumn(task.dueOn), assignee: task.assignee?.name ?? null } })),
  };
}

/** One step in the follow-up, with the incident locked. `step(tx, incident)` answers what changes on it and the entry to write. */
async function follow(user, id, step) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM incidents WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
    const incident = await tx.incident.findFirst({ where: { id, ...seenBy(user) }, select: { id: true, incidentNo: true, status: true, staffId: true, assigneeId: true, reportedById: true } });
    if (!incident) throw notFound();
    await assertNotConcerned(user, incident.staffId);
    const { change = {}, entry } = await step(tx, incident);
    if (Object.keys(change).length) await tx.incident.update({ where: { id }, data: change });
    await tx.incidentEntry.create({ data: { ...entry, incidentId: id, writtenById: user.id } });
    return incident;
  });
}

const assertNotClosed = ({ status }) => {
  if (status === 'CLOSED') throw ApiError.conflict('This incident is closed. Open it again first.', { code: 'CLOSED' });
};

/** Who looks into it. Not the person it is about. */
export async function assign(user, id, body) {
  const assigneeId = readId(body.assigneeId, 'Choose who looks into it');
  const person = isId(assigneeId) && (await prisma.user.findFirst({ where: { id: assigneeId, hospitalId: user.hospitalId, isActive: true }, select: { name: true } }));
  if (!person) throw ApiError.badRequest('Choose who looks into it');
  const incident = await follow(user, id, (tx, found) => {
    assertNotClosed(found);
    if (found.staffId === assigneeId) throw ApiError.conflict('The incident is about this person. Choose someone else.', { code: 'IS_CONCERNED' });
    return { change: { assigneeId, status: 'LOOKING' }, entry: { kind: 'ASSIGNED', text: `${person.name} looks into it` } };
  });
  await notify(user, { to: [assigneeId], text: `Please look into incident ${incident.incidentNo}`, page: 'INCIDENT', targetId: id });
}

export async function addFinding(user, id, body) {
  const text = readText(body, 'text', 'What was found', { maxLength: 4000, required: true });
  const incident = await follow(user, id, (tx, found) => {
    assertNotClosed(found);
    return { change: found.status === 'NEW' ? { status: 'LOOKING' } : {}, entry: { kind: 'FINDING', text } };
  });
  if (!managesIncidents(user)) await notify(user, { roles: ['ADMIN'], text: `${user.name} wrote a finding on incident ${incident.incidentNo}`, page: 'INCIDENT', targetId: id });
}

/** Something to do because of it, as a task like any other (task.service.js). The task doesn't say what happened. */
export async function addTask(user, id, body) {
  const text = readText(body, 'title', 'What to do', { maxLength: 200, required: true });
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const found = await prisma.incident.findFirst({ where: { id, ...seenBy(user) }, select: { status: true, staffId: true } });
  if (!found) throw notFound();
  assertNotClosed(found);
  await assertNotConcerned(user, found.staffId);
  await giveTask(user, { ...body, patientId: undefined });
  // The task as it was just given; the same request sent again finds it as well.
  const task = await prisma.staffTask.findFirst({ where: { hospitalId: user.hospitalId, requestKey, createdById: user.id }, select: { id: true } });
  if (!task) throw ApiError.badRequest('Give the task again');
  const taskId = task.id;
  if (await prisma.incidentEntry.count({ where: { taskId } })) return;
  try {
    // Somebody may have closed it meanwhile. The task is given, so it is being looked into again.
    await follow(user, id, (tx, incident) => ({ change: incident.status === 'LOOKING' ? {} : { status: 'LOOKING' }, entry: { kind: 'TASK', text, taskId } }));
  } catch (error) {
    if (error.code !== 'P2002') throw error; // the same request at the same moment wrote it
  }
}

/** Closed with what is changed, which the reporter reads as well. */
export async function closeIncident(user, id, body) {
  const text = readText(body, 'text', 'What is changed', { maxLength: 4000, required: true });
  const incident = await follow(user, id, (tx, found) => {
    assertNotClosed(found);
    return { change: { status: 'CLOSED' }, entry: { kind: 'CLOSED', text } };
  });
  if (incident.reportedById) await notify(user, { to: [incident.reportedById], text: `Incident ${incident.incidentNo}, which you reported, is closed`, page: 'INCIDENTS' });
}

export async function reopenIncident(user, id, body) {
  const text = readText(body, 'text', 'Why', { maxLength: 4000, required: true });
  await follow(user, id, (tx, found) => {
    if (found.status !== 'CLOSED') throw ApiError.conflict('This incident is not closed.', { code: 'NOT_CLOSED' });
    return { change: { status: 'LOOKING' }, entry: { kind: 'REOPENED', text } };
  });
}
