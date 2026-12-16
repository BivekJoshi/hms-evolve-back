import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import { readChoice, readDay, readFlag, readId, readPercent, readPrice, readText } from '../../utils/readBody.js';
import { leaveBalances } from './leave.service.js';
import { LICENCE_NOTICE_DAYS } from './licence.service.js';
import { listStaffPapers } from './staffPaper.service.js';

/** The job and the pay behind a staff account. */

const KINDS = ['FULL_TIME', 'PART_TIME', 'CONTRACT'];
const BASES = ['MONTHLY', 'DAILY', 'HOURLY'];
export const LINE_KINDS = ['EARNING', 'DEDUCTION', 'EMPLOYER'];
const MAX_LINES = 20;

const DATES = ['joinedOn', 'leftOn', 'licenceUntil'];
const employmentSelect = {
  staffNo: true, jobTitle: true, kind: true, joinedOn: true, leftOn: true, licenceNo: true, licenceUntil: true,
  panNo: true, bankName: true, bankAccount: true, emergencyContact: true, note: true,
  department: { select: { id: true, name: true } },
};
const toEmployment = (row) => row && { ...row, ...Object.fromEntries(DATES.map((field) => [field, fromDateColumn(row[field])])) };

export async function findPerson(hospitalId, id, message = 'Staff account not found') {
  const person = await prisma.user.findFirst({ where: { id, hospitalId }, select: { id: true, name: true, role: true, email: true, phone: true, isActive: true } });
  if (!person) throw ApiError.notFound(message);
  return person;
}

/** One person: the account, the job, every salary they have had, their leave this year and their papers. */
export async function getPerson(hospitalId, id) {
  const person = await findPerson(hospitalId, id);
  const employment = await prisma.employment.findUnique({
    where: { userId: id },
    select: {
      ...employmentSelect,
      salaries: { select: { id: true, effectiveFrom: true, basis: true, amount: true, lines: true, createdAt: true, createdBy: { select: { name: true } } }, orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }] },
    },
  });
  const { salaries = [], ...job } = employment ?? {};
  return {
    ...person,
    employment: employment ? toEmployment(job) : null,
    salaries: salaries.map(({ createdBy, ...salary }) => ({ ...salary, amount: Number(salary.amount), effectiveFrom: fromDateColumn(salary.effectiveFrom), createdBy: createdBy.name })),
    leave: await leaveBalances(hospitalId, id),
    papers: await listStaffPapers(id),
  };
}

/** Write or change someone's job. */
export async function saveEmployment(hospitalId, id, body) {
  await findPerson(hospitalId, id);
  const optionalDay = (field, label) => (body[field] ? readDay(body[field], label) : null);
  const data = {
    staffNo: readText(body, 'staffNo', 'Staff number', { maxLength: 30 }),
    jobTitle: readText(body, 'jobTitle', 'Job title', { maxLength: 120, required: true }),
    kind: readChoice(body.kind, KINDS, 'Choose full time, part time or contract'),
    departmentId: body.departmentId ? readId(body.departmentId, 'Choose a department') : null,
    joinedOn: readDay(body.joinedOn, 'The first day'),
    leftOn: optionalDay('leftOn', 'The last day'),
    licenceNo: readText(body, 'licenceNo', 'Licence number', { maxLength: 60 }),
    licenceUntil: optionalDay('licenceUntil', 'The day the licence runs out'),
    panNo: readText(body, 'panNo', 'PAN', { maxLength: 30 }),
    bankName: readText(body, 'bankName', 'Bank', { maxLength: 120 }),
    bankAccount: readText(body, 'bankAccount', 'Account number', { maxLength: 60 }),
    emergencyContact: readText(body, 'emergencyContact', 'Emergency contact', { maxLength: 160 }),
    note: readText(body, 'note', 'Note', { maxLength: 500 }),
  };
  if (data.leftOn && data.leftOn < data.joinedOn) throw ApiError.badRequest("The last day can't be before the first");
  if (data.departmentId && !(await prisma.department.count({ where: { id: data.departmentId, hospitalId } }))) throw ApiError.badRequest('Choose a department');
  if (data.staffNo) {
    const taken = await prisma.employment.findFirst({ where: { hospitalId, staffNo: data.staffNo, userId: { not: id } }, select: { user: { select: { name: true } } } });
    if (taken) throw ApiError.conflict(`${taken.user.name} already has this staff number`);
  }
  const row = { ...data, ...Object.fromEntries(DATES.map((field) => [field, data[field] && toDateColumn(data[field])])) };
  await prisma.employment.upsert({ where: { userId: id }, update: row, create: { ...row, userId: id, hospitalId } });
  return getPerson(hospitalId, id);
}

/** Allowances and deductions, as they are sent: `[{ name, kind, isPercent, amount }]`. */
export function readPayLines(raw, { allowPercent = true } = {}) {
  if (!Array.isArray(raw) || raw.length > MAX_LINES) throw ApiError.badRequest(`Send up to ${MAX_LINES} lines as a list`);
  return raw.map((item) => {
    const line = item ?? {};
    const isPercent = allowPercent && readFlag(line.isPercent ?? false, 'isPercent');
    const name = readText(line, 'name', 'The name of a line', { maxLength: 80, required: true });
    return {
      name,
      kind: readChoice(line.kind, LINE_KINDS, 'Choose what each line is'),
      ...(allowPercent ? { isPercent } : {}),
      amount: isPercent ? readPercent(line.amount, name) : readPrice(line.amount, name),
    };
  });
}

/** Set what someone is paid from a day on. What they had before stays to be seen. */
export async function setSalary(user, id, body) {
  const { hospitalId } = user;
  const person = await getPerson(hospitalId, id);
  if (!person.employment) throw ApiError.badRequest('Write down the job first');
  const basis = readChoice(body.basis, BASES, 'Choose whether the pay is for a month, a day or an hour');
  const effectiveFrom = readDay(body.effectiveFrom, 'The day it starts');
  const amount = readPrice(body.amount, 'The pay');
  if (!amount) throw ApiError.badRequest('Enter the pay');
  const lines = readPayLines(body.lines ?? []);
  const [latest] = person.salaries;
  const isSame = latest && latest.basis === basis && latest.effectiveFrom === effectiveFrom && latest.amount === amount && JSON.stringify(latest.lines) === JSON.stringify(lines);
  if (!isSame) await prisma.salary.create({ data: { userId: id, effectiveFrom: toDateColumn(effectiveFrom), basis, amount, lines, createdById: user.id } });
  return getPerson(hospitalId, id);
}

/** Licences to practise and papers that have run out or soon will, of people who still work here. */
export async function papersRunningOut(hospitalId) {
  const today = localDay();
  const soon = { lte: toDateColumn(moveDay(today, LICENCE_NOTICE_DAYS)) };
  const stillHere = { isActive: true, OR: [{ employment: null }, { employment: { leftOn: null } }, { employment: { leftOn: { gte: toDateColumn(today) } } }] };
  const person = { select: { id: true, name: true } };
  const [licences, papers] = await Promise.all([
    prisma.employment.findMany({ where: { hospitalId, licenceUntil: soon, user: stillHere }, select: { licenceUntil: true, user: person } }),
    prisma.staffPaper.findMany({ where: { hospitalId, validUntil: soon, removedAt: null, user: stillHere }, select: { id: true, title: true, validUntil: true, user: person } }),
  ]);
  return [
    ...licences.map(({ licenceUntil, user }) => ({ ...user, what: 'Licence to practise', until: fromDateColumn(licenceUntil) })),
    ...papers.map(({ id, title, validUntil, user }) => ({ ...user, paperId: id, what: title, until: fromDateColumn(validUntil) })),
  ].sort((a, b) => a.until.localeCompare(b.until) || a.name.localeCompare(b.name));
}
