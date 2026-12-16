import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { sessionUserSelect } from '../../lib/selects.js';

const signInAccount = { hospital: { select: { id: true, status: true } } };

/** Both include the password hash. For checking a password only; never return it. Emails are stored lower-cased. */
export const findUserByEmail = (email) => prisma.user.findUnique({ where: { email }, include: signInAccount });
export const findUserById = (id) => prisma.user.findUnique({ where: { id }, include: signInAccount });

export function updateUser(id, data) {
  return prisma.user.update({ where: { id }, data, select: sessionUserSelect });
}

/**
 * Split a session user into what the client gets: `{ user, hospital, permissions }`.
 * A super admin has no hospital.
 */
export function toSession({ hospital = null, ...user }) {
  return { user, hospital, permissions: permissionsOf(user.role) };
}
