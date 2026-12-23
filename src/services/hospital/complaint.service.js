import { ComplaintAbout, IncidentKind } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { atMinute, daysBetween, localDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { moveMonths } from '../../utils/payMath.js';
import { readChoice, readFlag, readId, readPhone, readText } from '../../utils/readBody.js';
import { assertSame } from '../../utils/sentBefore.js';
import { findByNumber } from './bloodGroup.service.js';
import { lockHospital } from './bloodUnit.service.js';
import { adminsFor, assertNotConcerned, readStaffId } from './incident.service.js';
import { notify } from './notice.service.js';

/**
 * What patients and families say about the hospital, good or bad. The front desk writes it
 * down and sees what became of what it took; the admins read all of it, answer and close it.
 */

const by = { select: { name: true } };
const byId = { select: { id: true, name: true } };
const answers = (user) => permissionsOf(user.role).includes('complaint:answer');
const seenBy = (user) => ({ hospitalId: user.hospitalId, ...(answers(user) ? {} : { takenById: user.id }) });

const rowSelect = {
  id: true, complaintNo: true, isPraise: true, about: true, text: true, fromName: true, phone: true, createdAt: true, closedAt: true,
  patient: { select: { id: true, patientNo: true, name: true } }, staff: byId, department: byId, takenBy: by,
};
const toRow = ({ takenBy, ...row }) => ({
  ...row,
  takenBy: takenBy.name,
  daysOpen: row.isPraise ? null : daysBetween(localDay(row.createdAt), localDay(row.closedAt ?? new Date())),
});

const LISTS = {
  OPEN: { isPraise: false, closedAt: null },
  CLOSED: { isPraise: false, closedAt: { not: null } },
  PRAISE: { isPraise: true },
};

export async function listComplaints(user, query) {
  const list = Object.hasOwn(LISTS, query.list ?? '') ? query.list : 'OPEN';
  const all = seenBy(user);
  const where = { ...all, ...LISTS[list] };
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.complaint.count({ where }),
      find: (range) => prisma.complaint.findMany({ where, ...range, select: rowSelect, orderBy: { id: list === 'OPEN' ? 'asc' : 'desc' } }),
    }),
    ...Object.values(LISTS).map((of) => prisma.complaint.count({ where: { ...all, ...of } })),
  ]);
  return { ...page, list, rows: page.rows.map(toRow), counts: Object.fromEntries(Object.keys(LISTS).map((key, i) => [key, counts[i]])) };
}

/** Whom and which department it can be about. */
export async function getComplaintOptions(hospitalId) {
  const [staff, departments] = await Promise.all([
    prisma.user.findMany({ where: { hospitalId, isActive: true }, select: { id: true, name: true, role: true }, orderBy: { name: 'asc' } }),
    prisma.department.findMany({ where: { hospitalId, isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  return { staff, departments };
}

const notFound = () => ApiError.notFound('Complaint not found');

export async function getComplaint(user, id) {
  const row = await prisma.complaint.findFirst({
    where: { id, ...seenBy(user) },
    select: { ...rowSelect, entries: { where: answers(user) ? {} : { kind: { not: 'NOTE' } }, select: { id: true, kind: true, text: true, createdAt: true, writtenBy: by }, orderBy: { id: 'desc' } } },
  });
  if (!row) throw notFound();
  return { ...toRow(row), canAnswer: answers(user), entries: row.entries.map(({ writtenBy, ...entry }) => ({ ...entry, writtenBy: writtenBy.name })) };
}

/** Take it down as it is told: `{ isPraise, about, text, fromName, phone, patientNo, staffId, departmentId, requestKey }`. */
export async function takeComplaint(user, body) {
  const { hospitalId } = user;
  const isPraise = readFlag(body.isPraise, 'Whether it is praise');
  const departmentId = body.departmentId ? readId(body.departmentId, 'Choose a department') : null;
  if (departmentId && !(await prisma.department.count({ where: { id: departmentId, hospitalId } }))) throw ApiError.badRequest('Choose a department');
  const data = {
    isPraise,
    about: readChoice(body.about, Object.values(ComplaintAbout), 'Choose what it is about'),
    text: readText(body, 'text', 'What they said', { maxLength: 4000, required: true }),
    fromName: readText(body, 'fromName', 'Who said it', { maxLength: 160 }),
    phone: readPhone(body),
    patientId: body.patientNo ? (await findByNumber(hospitalId, body.patientNo)).id : null,
    staffId: await readStaffId(hospitalId, body.staffId),
    departmentId,
    requestKey: readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true }),
  };
  const complaint = await prisma.$transaction(async (tx) => {
    await lockHospital(tx, hospitalId);
    const sent = await tx.complaint.findFirst({ where: { hospitalId, requestKey: data.requestKey }, select: { id: true, complaintNo: true, isPraise: true, about: true, text: true, fromName: true, phone: true, patientId: true, staffId: true, departmentId: true } });
    if (sent) {
      const { requestKey: _requestKey, ...said } = data;
      assertSame(sent, said, `as number ${sent.complaintNo}`);
      return { ...sent, isRepeat: true };
    }
    const { lastComplaintNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastComplaintNo: { increment: 1 } }, select: { lastComplaintNo: true } });
    return tx.complaint.create({ data: { ...data, hospitalId, complaintNo: lastComplaintNo, takenById: user.id }, select: { id: true, complaintNo: true } });
  });
  if (!complaint.isRepeat) await notify(user, { to: await adminsFor(hospitalId, data.staffId), text: `${isPraise ? 'Praise' : 'A complaint'} was taken at the desk, number ${complaint.complaintNo}`, page: 'COMPLAINT', targetId: complaint.id });
  return complaint.id;
}

const TEXTS = { NOTE: 'The note', ANSWER: 'What they were told', CLOSED: 'How it ended', REOPENED: 'Why' };

/** Go on with it: `{ kind: NOTE | ANSWER | CLOSED | REOPENED, text }`. */
export async function writeOnComplaint(user, id, body) {
  const kind = readChoice(body.kind, Object.keys(TEXTS), 'Choose what you write');
  const text = readText(body, 'text', TEXTS[kind], { maxLength: 4000, required: true });
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM complaints WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
    const complaint = await tx.complaint.findFirst({ where: { id, ...seenBy(user) }, select: { isPraise: true, closedAt: true, staffId: true } });
    if (!complaint) throw notFound();
    await assertNotConcerned(user, complaint.staffId);
    if (complaint.isPraise && kind !== 'NOTE') throw ApiError.conflict('Praise is not answered or closed.', { code: 'IS_PRAISE' });
    if (complaint.closedAt && kind !== 'REOPENED') throw ApiError.conflict('This complaint is closed. Open it again first.', { code: 'CLOSED' });
    if (!complaint.closedAt && kind === 'REOPENED') throw ApiError.conflict('This complaint is not closed.', { code: 'NOT_CLOSED' });
    if (kind === 'CLOSED' && !(await tx.complaintEntry.count({ where: { complaintId: id, kind: 'ANSWER' } }))) {
      throw ApiError.conflict('Write down first what they were told.', { code: 'NO_ANSWER' });
    }
    await tx.complaintEntry.create({ data: { complaintId: id, kind, text, writtenById: user.id } });
    if (kind === 'CLOSED' || kind === 'REOPENED') await tx.complaint.update({ where: { id }, data: { closedAt: kind === 'CLOSED' ? new Date() : null } });
  });
}

const MONTHS = 12;

/** For the admins: how many of each kind in each of the last twelve months. */
export async function getFigures(hospitalId) {
  const thisMonth = `${localDay().slice(0, 7)}-01`;
  const months = Array.from({ length: MONTHS }, (_, i) => moveMonths(thisMonth, i - MONTHS + 1).slice(0, 7));
  const since = atMinute(`${months[0]}-01`, 0);
  const [incidents, complaints] = await Promise.all([
    prisma.incident.findMany({ where: { hospitalId, happenedAt: { gte: since } }, select: { kind: true, happenedAt: true } }),
    prisma.complaint.findMany({ where: { hospitalId, createdAt: { gte: since } }, select: { isPraise: true, about: true, createdAt: true } }),
  ]);
  const table = (kinds, rows) => kinds.map((kind) => {
    const counts = months.map((month) => rows.filter((row) => row.kind === kind && row.month === month).length);
    return { kind, counts, total: counts.reduce((sum, count) => sum + count, 0) };
  });
  const said = complaints.map(({ isPraise, about, createdAt }) => ({ isPraise, kind: about, month: localDay(createdAt).slice(0, 7) }));
  return {
    months,
    incidents: table(Object.values(IncidentKind), incidents.map(({ kind, happenedAt }) => ({ kind, month: localDay(happenedAt).slice(0, 7) }))),
    complaints: table(Object.values(ComplaintAbout), said.filter((row) => !row.isPraise)),
    praise: table(Object.values(ComplaintAbout), said.filter((row) => row.isPraise)),
  };
}
