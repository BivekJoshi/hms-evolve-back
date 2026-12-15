import prisma from '../../lib/prisma.js';
import { publicUserSelect, sessionUserSelect } from '../../lib/selects.js';

export const normalizeEmail = (email) => String(email ?? '').trim().toLowerCase();

/** Includes the password hash. For sign-in checks only; never return it. */
export function findUserByEmail(email) {
  return prisma.user.findUnique({ where: { email: normalizeEmail(email) } });
}

/** The user with their hospital, or null. */
export function findSessionUser(id) {
  return prisma.user.findUnique({ where: { id: Number(id) }, select: sessionUserSelect });
}

export function updateLoginState(id) {
  return prisma.user.update({
    where: { id },
    data: { lastLogin: new Date() },
    select: sessionUserSelect,
  });
}

/**
 * Split a session user into what the client gets: `{ user, hospital, requiresKyb }`.
 * A super admin has no hospital and never needs KYB.
 */
export function toSession(sessionUser) {
  const { hospital = null, ...user } = sessionUser;
  return {
    user,
    hospital,
    requiresKyb: Boolean(hospital) && hospital.status !== 'ACTIVE',
  };
}

export { publicUserSelect };
