import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Refuse changes sent from another website. The session cookie travels with
 * such a request in production (SameSite=None), and CORS only hides the answer:
 * the change itself would still happen. Browsers always name the site on these
 * requests and a page can't fake it. Tools like curl send no Origin and carry
 * nobody's cookies, so they pass.
 */
export const refuseOtherSites = (req, res, next) => {
  const origin = req.get('origin');
  if (READ_METHODS.has(req.method) || !origin || origin === env.clientUrl) return next();
  next(ApiError.forbidden('This request came from another website', { code: 'ORIGIN_NOT_ALLOWED' }));
};
