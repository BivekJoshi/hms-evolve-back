import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

const TICKET_SECONDS = 5 * 60;
const MOVE_SECONDS = 60;

function cookieOptions() {
  return {
    httpOnly: true,
    secure: env.isProd,
    sameSite: env.isProd ? 'none' : 'lax',
    path: '/',
  };
}

/** Put a session in an httpOnly cookie. Cookie and token expire with the session row. */
export function setSessionCookie(res, session) {
  const expires = session.expiresAt;
  const token = jwt.sign({ sid: session.id, exp: Math.floor(expires.getTime() / 1000) }, env.auth.jwtSecret);
  res.cookie(env.auth.cookieName, token, { ...cookieOptions(), expires });
}

export const clearSessionCookie = (res) => res.clearCookie(env.auth.cookieName, cookieOptions());

/** The session id in the request's cookie; null when there is no cookie or it isn't valid. */
export function readSessionId(req) {
  const token = req.cookies?.[env.auth.cookieName];
  if (!token) return null;
  try {
    return jwt.verify(token, env.auth.jwtSecret).sid ?? null;
  } catch {
    return null;
  }
}

const markOf = (account) => crypto.createHash('sha256').update(account.password).digest('base64url');

/**
 * Shows that someone knew the password, while the code of their second step is still
 * to come. It names no session, so it signs nobody in by itself, and it ends when the
 * password changes.
 */
export const makeTicket = (account) =>
  jwt.sign({ purpose: 'two-step', uid: account.id, mark: markOf(account) }, env.auth.jwtSecret, { expiresIn: TICKET_SECONDS });

/** What was signed for this purpose; null when it was for another, was changed, or took too long. */
function readSigned(token, purpose) {
  try {
    const content = jwt.verify(token, env.auth.jwtSecret);
    return content.purpose === purpose ? content : null;
  } catch {
    return null;
  }
}

/** `{ userId, isFor(account) }`, or null when it isn't a ticket or took too long. */
export function readTicket(ticket) {
  const content = readSigned(ticket, 'two-step');
  return content && { userId: content.uid, isFor: (account) => markOf(account) === content.mark };
}

/** Takes a sign-in along to another address of ours, where the browser doesn't send its cookie (moveSession). */
export const makeMoveTicket = (sessionId) => jwt.sign({ purpose: 'move', sid: sessionId }, env.auth.jwtSecret, { expiresIn: MOVE_SECONDS });

/** The session a move ticket is for, or null. */
export const readMoveTicket = (ticket) => readSigned(ticket, 'move')?.sid ?? null;
