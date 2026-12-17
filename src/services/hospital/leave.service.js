import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { atMinute, betweenDays, daysBetween, fromDateColumn, isDay, localDay, sayDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { leaveDaysWithin, moveDay } from '../../utils/payMath.js';
import { readDay, readFlag, readId, readText, readWholeNumber } from '../../utils/readBody.js';
import { tellOfAbsence } from './doctor.service.js';
import { notify } from './notice.service.js';

/** Days away: the kinds of leave, asking, deciding, and what is left. Years are counted from January to December. */

const MAX_SPAN_DAYS = 366;
const name = { select: { name: true } };

// -----------------------------------------------------------------------------
// Kinds of leave
// -----------------------------------------------------------------------------

const typeSelect = { id: true, name: true, isPaid: true, daysPerYear: true, isActive: true };
const toType = (type) => ({ ...type, daysPerYear: type.daysPerYear === null ? null : Number(type.daysPerYear) });

export async function listLeaveTypes(hospitalId) {
  return (await prisma.leaveType.findMany({ where: { hospitalId }, select: typeSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] })).map(toType);
}

/** Whole or half days, from 0 to a year. */
function readDays(raw, label) {
  const value = Number(raw);
  if (raw === null || raw === '' || typeof raw === 'boolean' || !Number.isInteger(value * 2) || value < 0 || value > 366) throw ApiError.badRequest(`${label} must be whole or half days, from 0 to 366`);
  return value;
}

async function readType(hospitalId, body, exceptId) {
  const typeName = readText(body, 'name', 'Name', { maxLength: 80, required: true });
  const taken = await prisma.leaveType.count({ where: { hospitalId, name: { equals: typeName, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  if (taken) throw ApiError.conflict('There is already a kind of leave with this name');
  const isUnlimited = body.daysPerYear === undefined || body.daysPerYear === null || body.daysPerYear === '';
  return { name: typeName, isPaid: readFlag(body.isPaid, 'isPaid'), daysPerYear: isUnlimited ? null : readDays(body.daysPerYear, 'Days a year') };
}

export async function createLeaveType(hospitalId, body) {
  return toType(await prisma.leaveType.create({ data: { hospitalId, ...(await readType(hospitalId, body)) }, select: typeSelect }));
}

/** Change a kind of leave, or only `isActive`. */
export async function updateLeaveType(hospitalId, id, body) {
  if (!(await prisma.leaveType.count({ where: { id, hospitalId } }))) throw ApiError.notFound('This kind of leave was not found');
  const data = body.name === undefined ? { isActive: readFlag(body.isActive, 'isActive') } : await readType(hospitalId, body, id);
  return toType(await prisma.leaveType.update({ where: { id }, data, select: typeSelect }));
}

// -----------------------------------------------------------------------------
// What is left
// -----------------------------------------------------------------------------

/** Used and asked-for days are counted from the leaves themselves, so a cancelled one gives its days back. */
export async function leaveBalances(hospitalId, userId, year = Number(localDay().slice(0, 4))) {
  const [from, to] = [`${year}-01-01`, `${year}-12-31`];
  const [types, allowances, leaves] = await Promise.all([
    listLeaveTypes(hospitalId),
    prisma.leaveAllowance.findMany({ where: { userId, year }, select: { leaveTypeId: true, days: true } }),
    prisma.leave.findMany({
      where: { userId, status: { in: ['ASKED', 'APPROVED'] }, fromDay: { lte: toDateColumn(to) }, toDay: { gte: toDateColumn(from) } },
      select: { leaveTypeId: true, status: true, fromDay: true, toDay: true, isHalfDay: true },
    }),
  ]);
  const days = (typeId, status) =>
    leaves
      .filter((leave) => leave.leaveTypeId === typeId && leave.status === status)
      .reduce((sum, leave) => sum + leaveDaysWithin({ ...leave, fromDay: fromDateColumn(leave.fromDay), toDay: fromDateColumn(leave.toDay) }, from, to), 0);

  return types
    .map((type) => {
      const own = allowances.find((allowance) => allowance.leaveTypeId === type.id);
      const allowed = own ? Number(own.days) : type.daysPerYear;
      const used = days(type.id, 'APPROVED');
      return { leaveTypeId: type.id, name: type.name, isPaid: type.isPaid, isActive: type.isActive, year, allowed, used, asked: days(type.id, 'ASKED'), left: allowed === null ? null : allowed - used };
    })
    .filter((balance) => balance.isActive || balance.used > 0);
}

/** Give one person their own number of days for a year; null goes back to everyone's. */
export async function setAllowance(hospitalId, userId, body) {
  const leaveTypeId = readId(body.leaveTypeId, 'Choose a kind of leave');
  const year = readWholeNumber(body.year, 'The year', { min: 2020, max: 2100 });
  const days = body.days === null || body.days === '' ? null : readDays(body.days, 'Days');
  const [person, type] = await Promise.all([prisma.user.count({ where: { id: userId, hospitalId } }), prisma.leaveType.count({ where: { id: leaveTypeId, hospitalId } })]);
  if (!person) throw ApiError.notFound('Staff account not found');
  if (!type) throw ApiError.badRequest('Choose a kind of leave');
  const key = { userId, leaveTypeId, year };
  if (days === null) await prisma.leaveAllowance.deleteMany({ where: key });
  else await prisma.leaveAllowance.upsert({ where: { userId_leaveTypeId_year: key }, update: { days }, create: { ...key, days } });
}

// -----------------------------------------------------------------------------
// Asking and deciding
// -----------------------------------------------------------------------------

const leaveSelect = {
  id: true, userId: true, fromDay: true, toDay: true, isHalfDay: true, reason: true, status: true, createdAt: true, decidedAt: true, decisionNote: true,
  user: { select: { name: true, role: true } }, leaveType: { select: { id: true, name: true, isPaid: true } }, decidedBy: name,
};

function toLeave({ user, decidedBy, ...leave }) {
  const [fromDay, toDay] = [fromDateColumn(leave.fromDay), fromDateColumn(leave.toDay)];
  return { ...leave, fromDay, toDay, days: leaveDaysWithin({ ...leave, fromDay, toDay }, fromDay, toDay), person: user, decidedBy: decidedBy?.name ?? null };
}

/** "on 1 Mar 2027", "from 1 Mar 2027 to 3 Mar 2027" */
const sayDays = ({ fromDay, toDay }) => {
  const [first, last] = [fromDay, toDay].map((day) => sayDay(toDateColumn(day)));
  return first === last ? `on ${first}` : `from ${first} to ${last}`;
};

const readOne = async (id) => toLeave(await prisma.leave.findUnique({ where: { id }, select: leaveSelect }));

/** A page of leave, what is waiting for an answer first. `userId` keeps it to one person's. */
export async function listLeave(hospitalId, query, userId) {
  const day = isDay(query.day) ? toDateColumn(query.day) : null;
  const where = {
    hospitalId,
    ...(userId ? { userId } : {}),
    ...(['ASKED', 'APPROVED', 'REFUSED', 'CANCELLED'].includes(query.status) ? { status: query.status } : {}),
    ...(day ? { fromDay: { lte: day }, toDay: { gte: day } } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.leave.count({ where }),
    find: (range) => prisma.leave.findMany({ where, ...range, select: leaveSelect, orderBy: [{ status: 'asc' }, { fromDay: 'desc' }, { id: 'desc' }] }),
  });
  return { ...page, rows: page.rows.map(toLeave) };
}

/** An approved leave closes a doctor's calendar. Half a day doesn't: nobody said which half. */
async function closeCalendar(tx, leaveId) {
  const leave = await tx.leave.findUnique({ where: { id: leaveId }, select: { userId: true, fromDay: true, toDay: true, isHalfDay: true, leaveType: name, user: { select: { doctorProfile: { select: { userId: true } } } } } });
  if (leave.isHalfDay || !leave.user.doctorProfile) return;
  const { gte: startsAt, lt: endsAt } = betweenDays(fromDateColumn(leave.fromDay), fromDateColumn(leave.toDay));
  await tx.doctorTimeOff.create({ data: { doctorId: leave.userId, startsAt, endsAt, reason: leave.leaveType.name, leaveId } });
}

/** What is already planned for someone while they are away, so that it can be moved. The desk hears of a doctor's patients. */
async function plannedDuring(user, { userId, fromDay, toDay, isHalfDay, person }) {
  const { gte: from, lt: to } = betweenDays(fromDay, toDay);
  if (!isHalfDay && person.role === 'DOCTOR') await tellOfAbsence(user, { id: userId, name: person.name }, { startsAt: from, endsAt: to });
  const during = { startsAt: { lt: to }, endsAt: { gt: from } };
  const [appointments, shifts] = await Promise.all([
    prisma.appointment.count({ where: { doctorId: userId, status: 'BOOKED', ...during } }),
    prisma.shift.count({ where: { userId, ...during } }),
  ]);
  return { appointments, shifts };
}

/** Ask for leave. With `approvedBy`, an admin writes it down for someone, already approved. */
export async function askLeave(hospitalId, userId, body, { approvedBy } = {}) {
  const leaveTypeId = readId(body.leaveTypeId, 'Choose a kind of leave');
  const fromDay = readDay(body.fromDay, 'The first day');
  const toDay = readDay(body.toDay || body.fromDay, 'The last day');
  const isHalfDay = readFlag(body.isHalfDay ?? false, 'isHalfDay');
  if (toDay < fromDay) throw ApiError.badRequest("The last day can't be before the first");
  if (daysBetween(fromDay, toDay) >= MAX_SPAN_DAYS) throw ApiError.badRequest('One leave can be a year at most');
  if (isHalfDay && fromDay !== toDay) throw ApiError.badRequest('Half a day is for a single day');
  if (!approvedBy && fromDay < moveDay(localDay(), -31)) throw ApiError.badRequest('That is more than a month ago. Ask an admin to write it down.');
  if (!(await prisma.leaveType.count({ where: { id: leaveTypeId, hospitalId, isActive: true } }))) throw ApiError.badRequest('Choose a kind of leave');
  const data = {
    hospitalId, userId, leaveTypeId, isHalfDay,
    fromDay: toDateColumn(fromDay),
    toDay: toDateColumn(toDay),
    reason: readText(body, 'reason', 'Reason', { maxLength: 255 }),
    requestKey: readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true }),
    ...(approvedBy ? { status: 'APPROVED', decidedAt: new Date(), decidedById: approvedBy } : {}),
  };
  try {
    const id = await prisma.$transaction(async (tx) => {
      const leave = await tx.leave.create({ data, select: { id: true } });
      if (approvedBy) await closeCalendar(tx, leave.id);
      return leave.id;
    });
    const leave = await readOne(id);
    if (!approvedBy) await notify({ id: userId, hospitalId }, { roles: ['ADMIN'], text: `${leave.person.name} asks for leave ${sayDays(leave)}`, page: 'LEAVE' });
    return { leave, planned: approvedBy ? await plannedDuring({ id: approvedBy, hospitalId }, leave) : undefined };
  } catch (error) {
    if (error.code === 'P2002') {
      const same = await prisma.leave.findFirst({ where: { hospitalId, requestKey: data.requestKey, userId }, select: { id: true } });
      if (same) return { leave: await readOne(same.id) };
    }
    if (error.message?.includes('leaves_one_at_a_time')) throw ApiError.conflict('There is already leave on some of these days.', { code: 'ON_LEAVE' });
    throw error;
  }
}

/** Say yes or no. Nobody decides about their own leave. */
export async function decideLeave(user, id, body) {
  const approve = readFlag(body.approve, 'approve');
  const decisionNote = readText(body, 'note', 'Note', { maxLength: 255, required: !approve });
  const leave = await prisma.leave.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { userId: true } });
  if (!leave) throw ApiError.notFound('Leave not found');
  if (leave.userId === user.id) throw ApiError.forbidden('Another admin has to decide about your own leave');
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.leave.updateMany({ where: { id, status: 'ASKED' }, data: { status: approve ? 'APPROVED' : 'REFUSED', decidedAt: new Date(), decidedById: user.id, decisionNote } });
    if (!count) throw ApiError.conflict('This leave has already been answered or cancelled.', { code: 'WRONG_STATUS' });
    if (approve) await closeCalendar(tx, id);
  });
  const decided = await readOne(id);
  await notify(user, { to: [leave.userId], text: `Your leave ${sayDays(decided)} was ${approve ? 'approved' : 'refused'}`, page: 'MY_WORK' });
  return { leave: decided, planned: approve ? await plannedDuring(user, decided) : undefined };
}

/** Take leave back. People can do it themselves until it begins; an admin, at any time. */
export async function cancelLeave(user, id, { isOwn }) {
  const leave = await prisma.leave.findFirst({ where: { id, hospitalId: user.hospitalId, ...(isOwn ? { userId: user.id } : {}) }, select: { status: true, fromDay: true } });
  if (!leave) throw ApiError.notFound('Leave not found');
  if (isOwn && leave.status === 'APPROVED' && atMinute(fromDateColumn(leave.fromDay), 0) <= new Date()) {
    throw ApiError.conflict('This leave has already begun. Ask an admin to cancel it.', { code: 'WRONG_STATUS' });
  }
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.leave.updateMany({ where: { id, status: { in: ['ASKED', 'APPROVED'] } }, data: { status: 'CANCELLED', decidedAt: new Date(), decidedById: user.id } });
    if (!count) throw ApiError.conflict('This leave has already been refused or cancelled.', { code: 'WRONG_STATUS' });
    await tx.doctorTimeOff.deleteMany({ where: { leaveId: id } });
  });
  return readOne(id);
}

/** Approved leave of these people that touches a period, for the roster and the day's attendance. */
export async function approvedLeaveDuring(hospitalId, from, to) {
  const rows = await prisma.leave.findMany({
    where: { hospitalId, status: 'APPROVED', fromDay: { lte: toDateColumn(to) }, toDay: { gte: toDateColumn(from) } },
    select: { userId: true, fromDay: true, toDay: true, isHalfDay: true, leaveType: name, user: name },
  });
  return rows.map(({ leaveType, user, ...leave }) => ({ ...leave, name: user.name, type: leaveType.name, fromDay: fromDateColumn(leave.fromDay), toDay: fromDateColumn(leave.toDay) }));
}
