import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// Token and cookie lifetimes come from the same number, so they cannot drift apart.
function cookieOptions() {
  return {
    httpOnly: true,
    secure: env.isProd,
    sameSite: env.isProd ? 'none' : 'lax',
    maxAge: env.auth.expiresDays * DAY_MS,
    path: '/',
  };
}

/** Sign a session for this user and set it as an httpOnly cookie. */
export function generateTokenAndSetCookie(res, userId) {
  const token = jwt.sign({ userId }, env.auth.jwtSecret, {
    expiresIn: `${env.auth.expiresDays}d`,
  });
  res.cookie(env.auth.cookieName, token, cookieOptions());
  return token;
}

/** The token's claims, or throws if it is invalid or expired. */
export const verifyToken = (token) => jwt.verify(token, env.auth.jwtSecret);

export function clearAuthCookie(res) {
  // eslint-disable-next-line no-unused-vars
  const { maxAge, ...options } = cookieOptions();
  res.clearCookie(env.auth.cookieName, options);
}
