import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import prisma from '../../lib/prisma.js';
import { sessionUserSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { deviceName } from '../../utils/deviceName.js';

/**
 * Sign-ins. Each is a row, read with its user on every request, so signing out,
 * changing a password or switching an account off takes effect straight away.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const SEEN_EVERY_MS = 5 * 60 * 1000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Start a session, and clear out this user's expired ones while here. `from` says which browser asked: `{ ip, device }`. */
export async function startSession(userId, { ip, device } = {}) {
  await prisma.session.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } });
  return prisma.session.create({
    data: { userId, ip, device: device?.slice(0, 400), expiresAt: new Date(Date.now() + env.auth.expiresDays * DAY_MS) },
    select: { id: true, expiresAt: true },
  });
}

/** The live session with its user and their hospital, or null. Every few minutes it also notes that the session was used. */
export async function findLiveSession(id, ip) {
  const now = new Date();
  const session = await prisma.session.findFirst({
    where: { id, expiresAt: { gt: now } },
    select: { id: true, expiresAt: true, lastSeenAt: true, user: { select: sessionUserSelect } },
  });
  if (session && now - session.lastSeenAt > SEEN_EVERY_MS) {
    // Many rather than one: it may have been ended a moment ago, which is no error.
    await prisma.session.updateMany({ where: { id }, data: { lastSeenAt: now, ip } });
  }
  return session;
}

/**
 * Give a sign-in another id, so that the cookie at the old address ends and one at the
 * new address takes over. Answers the live session, or null when it has moved or ended:
 * the ticket that names it works once.
 */
export async function moveSession(id, ip) {
  const newId = crypto.randomUUID();
  const { count } = await prisma.session.updateMany({ where: { id, expiresAt: { gt: new Date() } }, data: { id: newId } });
  return count ? findLiveSession(newId, ip) : null;
}

/** Already gone is fine: signing out twice is not an error. */
export const endSession = (id) => prisma.session.deleteMany({ where: { id } });

/** Where someone is signed in, the last used first. `currentId` is the session that asks, if it is their own. */
export async function listSessions(userId, currentId) {
  const sessions = await prisma.session.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    select: { id: true, device: true, ip: true, lastSeenAt: true, createdAt: true },
    orderBy: { lastSeenAt: 'desc' },
  });
  return sessions
    .map(({ device, ip, ...session }) => ({
      ...session,
      ip: ip?.replace(/^::ffff:/, '') ?? null, // how the server writes an ordinary IPv4 address
      device: deviceName(device),
      isThis: session.id === currentId,
    }))
    .sort((a, b) => b.isThis - a.isThis);
}

/** Sign out one other device of your own. */
export async function endOwnSession(userId, currentId, id) {
  if (id === currentId) throw ApiError.badRequest('This is the device you are using. Use Sign out instead.');
  const ended = UUID.test(id) ? await prisma.session.deleteMany({ where: { id, userId } }) : { count: 0 };
  if (!ended.count) throw ApiError.notFound('That device is already signed out');
}

/** Sign someone out everywhere, except in `keepId`. Answers how many devices that were. */
export async function endSessions(userId, keepId) {
  const { count } = await prisma.session.deleteMany({ where: { userId, expiresAt: { gt: new Date() }, ...(keepId ? { id: { not: keepId } } : {}) } });
  return count;
}
