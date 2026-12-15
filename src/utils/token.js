import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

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
