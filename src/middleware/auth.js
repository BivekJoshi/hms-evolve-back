import { env } from '../config/env.js';
import { permissionsOf } from '../config/permissions.js';
import { findLiveSession } from '../services/auth/session.service.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import { readSessionId } from '../utils/token.js';

/**
 * Require a live session. Attaches `req.user`, `req.userId`, `req.hospital`
 * (null for a super admin) and `req.sessionId`. Session and user are read on
 * every request, so signing out or switching an account off works at once.
 *
 * Every refusal here is a 401 with a `code`: the frontend then drops the session
 * and shows the sign-in page. A 403 means "signed in, but not allowed".
 */
export const requireAuth = asyncHandler(async (req, res, next) => {
  if (!req.cookies?.[env.auth.cookieName]) {
    throw ApiError.unauthorized('Sign in to continue', { code: 'AUTH_REQUIRED' });
  }

  const sessionId = readSessionId(req);
  const session = sessionId && (await findLiveSession(sessionId, req.ip));
  if (!session) {
    throw ApiError.unauthorized('Your session has ended. Sign in again.', { code: 'SESSION_ENDED' });
  }
  if (!session.user.isActive) {
    throw ApiError.unauthorized('This account has been deactivated', { code: 'ACCOUNT_DISABLED' });
  }

  const { hospital, ...user } = session.user;
  req.sessionId = session.id;
  req.userId = user.id;
  req.user = user;
  req.hospital = hospital;
  next();
});

const notAllowed = () => ApiError.forbidden('You do not have permission to do this', { code: 'NOT_ALLOWED' });

/** The caller's role must have this permission, or any of several (config/permissions.js). Use after requireAuth. */
export const requirePermission = (...permissions) => (req, res, next) =>
  next(permissionsOf(req.user?.role).some((held) => permissions.includes(held)) ? undefined : notAllowed());

/** The caller must belong to a hospital (every role except SUPER_ADMIN). */
export const requireHospital = (req, res, next) =>
  next(req.hospital ? undefined : ApiError.forbidden('This action is for hospital accounts', { code: 'NOT_ALLOWED' }));

/** The caller must run the platform. Guards every /api/platform route, whatever its permission. */
export const requirePlatform = (req, res, next) =>
  next(req.user?.role === 'SUPER_ADMIN' && !req.hospital ? undefined : notAllowed());
