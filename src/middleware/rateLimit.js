import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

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

/** Wrong current passwords, per user: stops guessing on a computer left signed in. */
export const changePasswordLimiter = limiter({
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => String(req.userId),
});

/** Reset emails: 5 to one address, so nobody's inbox can be flooded, and 50 in all. */
export const emailLimiter = [
  limiter({ limit: 5, keyGenerator: addressAndEmail }),
  limiter({ limit: 50, keyGenerator: address }),
];

/** Other forms open to anyone: signing up, and setting a password from a reset link. */
export const publicFormLimiter = limiter({ limit: env.isProd ? 20 : 200, keyGenerator: address });
