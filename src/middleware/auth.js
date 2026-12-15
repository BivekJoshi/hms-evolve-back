import { env } from '../config/env.js';
import { findSessionUser } from '../services/auth/user.service.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import { verifyToken } from '../utils/token.js';

/**
 * Require a valid session cookie. Attaches `req.userId`, `req.user` and
 * `req.hospital` (null for a super admin). The user is re-read on every
 * request, so a deactivated account is locked out straight away.
 */
export const requireAuth = asyncHandler(async (req, res, next) => {
  const token = req.cookies?.[env.auth.cookieName];
  if (!token) throw ApiError.unauthorized('Unauthorized - no token provided');

  let decoded;
  try {
    decoded = verifyToken(token);
  } catch {
    throw ApiError.unauthorized('Unauthorized - invalid or expired token');
  }

  const sessionUser = await findSessionUser(decoded.userId);
  if (!sessionUser) throw ApiError.unauthorized('User not found');
  if (!sessionUser.isActive) throw ApiError.forbidden('This account has been deactivated');

  const { hospital, ...user } = sessionUser;
  req.userId = user.id;
  req.user = user;
  req.hospital = hospital;
  next();
});

/** Allow only these roles. Use after requireAuth. */
export const requireRole =
  (...roles) =>
  (req, res, next) => {
    if (!roles.includes(req.user?.role)) {
      return next(ApiError.forbidden('You do not have permission to do this'));
    }
    next();
  };

/** The caller must belong to a hospital (every role except SUPER_ADMIN). */
export const requireHospital = (req, res, next) => {
  if (!req.hospital) return next(ApiError.forbidden('This action is for hospital accounts'));
  next();
};
