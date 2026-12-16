import { Gender } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { betweenDays, isDay, localDay, toDateColumn } from '../../utils/localTime.js';
import { isId } from '../../utils/readBody.js';
import { visibleTo } from './appointment.service.js';
import { searchPatients } from './patient.service.js';
import { worksWith } from './patientAccess.service.js';
import { CAME, staysSeenBy } from './patientLastSeen.service.js';

/**
 * What the patient list can be narrowed by. A filter someone may not use, or that
 * makes no sense, is left out, as in the other lists.
 */

const MAX_AGE = 150;

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const id = (value) => (isId(Number(value)) ? Number(value) : null);
const day = (value) => (isDay(value) ? value : null);
const age = (value) => (/^\d{1,3}$/.test(text(value)) && Number(value) <= MAX_AGE ? Number(value) : null);
const like = (value) => ({ contains: value, mode: 'insensitive' });

/** Whoever was born on this day or earlier is that old today. */
function bornBy(years) {
  const today = localDay();
  const born = `${Number(today.slice(0, 4)) - years}${today.slice(4)}`;
  return toDateColumn(isDay(born) ? born : `${born.slice(0, 4)}-02-28`); // today is 29 February, and that year had none
}

/** Without a date of birth nobody knows, so those patients are left out. */
function byAge(from, to) {
  if (from === null && to === null) return {};
  return { dateOfBirth: { not: null, ...(from !== null && { lte: bornBy(from) }), ...(to !== null && { gt: bornBy(to + 1) }) } };
}

/**
 * What brought them here. Everyone may look through the reasons given when booking.
 * Long-term problems and what doctors wrote are for doctors alone: finding a patient
 * by an illness tells as much as reading it.
 */
function byProblem(user, problem) {
  if (!problem) return {};
  const reason = { appointments: { some: { ...visibleTo(user), reason: like(problem) } } };
  if (!worksWith(user).isDoctor) return reason;
  return {
    OR: [
      reason,
      { problems: { some: { OR: [{ closedAs: null }, { closedAs: 'RESOLVED' }], AND: { OR: [{ name: like(problem) }, { code: { startsWith: problem, mode: 'insensitive' } }] } } } },
      { consultations: { some: { finishedAt: { not: null }, kind: { in: ['VISIT', 'DISCHARGE'] }, OR: [{ diagnosis: like(problem) }, { complaint: like(problem) }] } } },
    ],
  };
}

const STANDINGS = {
  IN_BED: () => ({ admissions: { some: { status: 'ADMITTED' } } }),
  BOOKED: (user) => ({ appointments: { some: { ...visibleTo(user), status: 'BOOKED', startsAt: { gte: new Date() } } } }),
  DIED: () => ({ diedAt: { not: null } }),
};

const neverSeen = (user) => ({ appointments: { none: { status: { in: CAME } } }, admissions: { none: { status: { in: staysSeenBy(user) } } } });

/** Insurance that can be used today, as stateOf in patientInsurance.service.js has it. */
function byInsurance(user, insurance) {
  if (!insurance || !worksWith(user).isDesk) return {};
  const today = toDateColumn(localDay());
  const valid = {
    removedAt: null,
    insurer: { isActive: true },
    AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: today } }] }, { OR: [{ validUntil: null }, { validUntil: { gte: today } }] }],
  };
  if (insurance === 'ANY') return { insurances: { some: valid } };
  if (insurance === 'NONE') return { insurances: { none: valid } };
  return id(insurance) ? { insurances: { some: { ...valid, insurerId: id(insurance) } } } : {};
}

export function filterPatients(user, query) {
  const address = text(query.address);
  const from = day(query.registeredFrom);
  const to = day(query.registeredTo);
  return {
    AND: [
      searchPatients(query),
      Object.values(Gender).includes(query.gender) ? { gender: query.gender } : {},
      byAge(age(query.ageFrom), age(query.ageTo)),
      byProblem(user, text(query.problem)),
      address ? { address: like(address) } : {},
      from || to ? { createdAt: betweenDays(from ?? '1900-01-01', to ?? localDay()) } : {},
      typeof query.standing === 'string' && Object.hasOwn(STANDINGS, query.standing) ? STANDINGS[query.standing](user) : {},
      query.seen === 'NEVER' ? neverSeen(user) : {},
      byInsurance(user, text(query.insurance)),
    ],
  };
}

/** The filters about the last time a patient was here, or null when none is set. */
export function readLastSeenFilter(query) {
  const filter = { from: day(query.seenFrom), to: day(query.seenTo), doctorId: id(query.doctorId), departmentId: id(query.departmentId) };
  return Object.values(filter).some(Boolean) ? filter : null;
}

/** What there is to choose from. Doctors who left and closed departments too: their patients still have to be found. */
export async function listFilterChoices(user) {
  const { hospitalId } = user;
  const list = { select: { id: true, name: true, isActive: true }, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] };
  const [departments, doctors, insurers] = await Promise.all([
    prisma.department.findMany({ where: { hospitalId }, ...list }),
    prisma.user.findMany({ where: { hospitalId, role: 'DOCTOR' }, ...list }),
    worksWith(user).isDesk ? prisma.insurer.findMany({ where: { hospitalId, isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) : [],
  ]);
  return { departments, doctors, insurers };
}
