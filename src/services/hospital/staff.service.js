import prisma from '../../lib/prisma.js';
import { publicUserSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { localDay, onDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { hashPassword } from '../../utils/password.js';
import { assertPasswordRules } from '../../utils/passwordRules.js';
import { readChoice, readEmail, readFlag, readText } from '../../utils/readBody.js';

/** A hospital's staff accounts, managed by its admin. */

/** Every role inside a hospital. SUPER_ADMIN is deliberately not one a hospital can give. */
export const STAFF_ROLES = ['ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'PHARMACIST', 'LAB_TECHNICIAN', 'RADIOGRAPHER', 'ACCOUNTANT', 'STAFF'];

const readRole = (value) => readChoice(value, STAFF_ROLES, 'Choose a role from the list');

export function listStaff(hospitalId, query) {
  const search = query.search?.toString().trim();
  const where = {
    hospitalId,
    ...(STAFF_ROLES.includes(query.role) ? { role: query.role } : {}),
    ...(search
      ? { OR: ['name', 'email', 'phone'].map((field) => ({ [field]: { contains: search, mode: 'insensitive' } })) }
      : {}),
  };
  return paginate(query, {
    count: () => prisma.user.count({ where }),
    find: (page) =>
      prisma.user.findMany({ where, ...page, select: publicUserSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }] }),
  });
}

/** The plan says how many staff accounts a hospital may have in use. */
async function assertSeatFree(hospitalId) {
  const [hospital, inUse] = await Promise.all([
    prisma.hospital.findUnique({ where: { id: hospitalId }, select: { plan: { select: { name: true, maxUsers: true } } } }),
    prisma.user.count({ where: { hospitalId, isActive: true } }),
  ]);
  const limit = hospital.plan?.maxUsers;
  if (limit && inUse >= limit) {
    throw ApiError.conflict(
      `The ${hospital.plan.name} plan allows ${limit} active staff accounts. Deactivate one first, or ask us to change your plan.`,
      { code: 'PLAN_LIMIT' },
    );
  }
}

/** Add an account with a first password, which the person can change on their account page. */
export async function createStaff(hospitalId, body) {
  const data = {
    name: readText(body, 'name', 'Full name', { maxLength: 255, required: true }),
    email: readEmail(body),
    phone: readText(body, 'phone', 'Phone number', { maxLength: 50 }),
    role: readRole(body.role),
  };
  assertPasswordRules(body.password);

  if (await prisma.user.findUnique({ where: { email: data.email }, select: { id: true } })) {
    throw ApiError.conflict('An account with this email already exists');
  }
  await assertSeatFree(hospitalId);

  return prisma.user.create({
    data: {
      ...data,
      hospitalId,
      password: await hashPassword(body.password),
      ...(data.role === 'DOCTOR' ? { doctorProfile: { create: {} } } : {}),
    },
    select: publicUserSelect,
  });
}

/** Patients are still coming, or waiting at the door: they have to be seen, moved or cancelled first. */
async function assertNoUpcoming(doctor) {
  const today = localDay();
  const [booked, waiting] = await Promise.all([
    prisma.appointment.count({ where: { doctorId: doctor.id, status: 'BOOKED', startsAt: { gte: onDay(today).gte } } }),
    prisma.appointment.count({ where: { doctorId: doctor.id, status: 'CHECKED_IN', tokenDay: toDateColumn(today) } }),
  ]);
  if (!booked && !waiting) return;
  const open = [waiting && `${waiting} waiting now`, booked && `${booked} still to come`].filter(Boolean).join(' and ');
  throw ApiError.conflict(`${doctor.name} has appointments open: ${open}. See, move or cancel them first.`, { code: 'HAS_APPOINTMENTS' });
}

/** Two admins may switch each other off at the same moment: the second is refused. */
async function assertAdminLeft(tx, hospitalId, staffId) {
  await tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;
  if (!(await tx.user.count({ where: { hospitalId, role: 'ADMIN', isActive: true, id: { not: staffId } } }))) {
    throw ApiError.conflict('This is the only admin left. Make somebody else an admin first.', { code: 'LAST_ADMIN' });
  }
}

/** Edit an account. Fields left out stay as they are. A new password or switching it off ends its sign-ins. */
export async function updateStaff(hospitalId, staffId, body, actingUserId) {
  const person = await prisma.user.findFirst({ where: { id: staffId, hospitalId }, select: publicUserSelect });
  if (!person) throw ApiError.notFound('Staff account not found');

  const data = {};
  if (body.name !== undefined) data.name = readText(body, 'name', 'Full name', { maxLength: 255, required: true });
  if (body.phone !== undefined) data.phone = readText(body, 'phone', 'Phone number', { maxLength: 50 });
  if (body.role !== undefined) data.role = readRole(body.role);
  if (body.isActive !== undefined) data.isActive = readFlag(body.isActive, 'isActive');
  if (body.password) {
    assertPasswordRules(body.password);
    data.password = await hashPassword(body.password);
  }

  const changesRole = data.role !== undefined && data.role !== person.role;
  const switchesOff = data.isActive === false && person.isActive;

  // So a hospital always keeps at least one admin who can undo a mistake.
  if (staffId === actingUserId && (changesRole || switchesOff || data.password)) {
    throw ApiError.badRequest("You can't change your own role, password or access here. Use your account page, or ask another admin.");
  }
  if (person.role === 'DOCTOR' && (changesRole || switchesOff)) await assertNoUpcoming(person);
  if (data.isActive && !person.isActive) await assertSeatFree(hospitalId);

  return prisma.$transaction(async (tx) => {
    if (person.role === 'ADMIN' && (changesRole || switchesOff)) await assertAdminLeft(tx, hospitalId, staffId);
    const updated = await tx.user.update({ where: { id: staffId }, data, select: publicUserSelect });
    if (data.role === 'DOCTOR') await tx.doctorProfile.upsert({ where: { userId: staffId }, update: {}, create: { userId: staffId } });
    // Someone who has left can't finish anything: others with the role can take it.
    if (switchesOff) await tx.staffTask.updateMany({ where: { assigneeId: staffId, status: 'OPEN' }, data: { assigneeId: null, role: person.role } });
    if (switchesOff || data.password) await tx.session.deleteMany({ where: { userId: staffId } });
    // A reset link already in an inbox must not undo the new password.
    if (data.password) await tx.passwordResetToken.deleteMany({ where: { userId: staffId } });
    return updated;
  });
}
