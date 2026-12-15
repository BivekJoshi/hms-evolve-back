import { env } from '../../config/env.js';
import prisma from '../../lib/prisma.js';
import { sessionUserSelect } from '../../lib/selects.js';

/**
 * Sign-ins. Each is a row, read with its user on every request, so signing out,
 * changing a password or switching an account off takes effect straight away.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Start a session, and clear out this user's expired ones while here. */
export async function startSession(userId) {
  await prisma.session.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } });
  return prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + env.auth.expiresDays * DAY_MS) },
    select: { id: true, expiresAt: true },
  });
}

/** The live session with its user and their hospital, or null. */
export function findLiveSession(id) {
  return prisma.session.findFirst({
    where: { id, expiresAt: { gt: new Date() } },
    select: { id: true, user: { select: sessionUserSelect } },
  });
}

/** Already gone is fine: signing out twice is not an error. */
export const endSession = (id) => prisma.session.deleteMany({ where: { id } });
