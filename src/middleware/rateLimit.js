import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';
import { readTicket } from '../utils/token.js';

/**
 * Limits on guessing and flooding, per 15 minutes. A whole hospital often shares
 * one internet address, so signing in counts only failures, and counts them per
 * account: one person's typos never lock out a colleague.
 */
const limiter = (options) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) => {
      next(ApiError.tooManyRequests('Too many attempts. Wait a few minutes and try again.', { code: 'TOO_MANY_ATTEMPTS' }));
    },
    ...options,
  });

const address = (req) => ipKeyGenerator(req.ip);
const addressAndEmail = (req) => `${address(req)}|${String(req.body?.email ?? '').trim().toLowerCase()}`;

/** Wrong passwords: 10 for one account, and 100 from one address across all accounts. */
export const loginLimiter = [
  limiter({ limit: 10, skipSuccessfulRequests: true, keyGenerator: addressAndEmail }),
  limiter({ limit: 100, skipSuccessfulRequests: true, keyGenerator: address }),
];

/**
 * Wrong codes of the second step: 10 for one account, wherever they come from, since
 * whoever gets here knows its password. 100 from one address.
 */
export const codeLimiter = [
  limiter({ limit: 10, skipSuccessfulRequests: true, keyGenerator: (req) => String(readTicket(req.body?.ticket)?.userId ?? address(req)) }),
  limiter({ limit: 100, skipSuccessfulRequests: true, keyGenerator: address }),
];

/** Wrong passwords and codes on your own account page, per user: stops guessing on a computer left signed in. */
export const ownAccountLimiter = limiter({
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => String(req.userId),
});

/** Wrong passwords of a witness, per person signed in: nobody can try out a colleague's. */
export const witnessLimiter = limiter({
  limit: 10,
  skip: (req) => !req.body?.witnessPassword,
  requestWasSuccessful: (req, res) => res.statusCode !== 403, // only a wrong password counts
  skipSuccessfulRequests: true,
  keyGenerator: (req) => String(req.user.id),
});

/** Reset emails: 5 to one address, so nobody's inbox can be flooded, and 50 in all. */
export const emailLimiter = [
  limiter({ limit: 5, keyGenerator: addressAndEmail }),
  limiter({ limit: 50, keyGenerator: address }),
];

/** Tickets that don't work, when a sign-in moves to the hospital's own address. */
export const arriveLimiter = limiter({ limit: 100, skipSuccessfulRequests: true, keyGenerator: address });

/** A hospital's web page with its pictures: many visitors may share one address. */
export const siteLimiter = limiter({ windowMs: 60 * 1000, limit: 600, keyGenerator: address });

/** The waiting-room screen: several screens behind one address, each asking every few seconds. */
export const boardLimiter = limiter({ windowMs: 60 * 1000, limit: 240, keyGenerator: address });

/** Other forms open to anyone: signing up, and setting a password from a reset link. */
export const publicFormLimiter = limiter({ limit: env.isProd ? 20 : 200, keyGenerator: address });
