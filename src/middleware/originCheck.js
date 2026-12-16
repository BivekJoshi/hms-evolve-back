import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';
import { slugOfHost } from '../utils/siteAddress.js';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** A page at a hospital's own address, asking the API at that same address: never one hospital's page at another's. */
function isAtOwnAddress(origin, host) {
  const { protocol } = new URL(env.clientUrl);
  return origin === `${protocol}//${host}` && slugOfHost(host) !== null;
}

/**
 * Refuse changes sent from another website. The session cookie travels with
 * such a request in production (SameSite=None), and CORS only hides the answer:
 * the change itself would still happen. Browsers always name the site on these
 * requests and a page can't fake it. Tools like curl send no Origin and carry
 * nobody's cookies, so they pass.
 */
export const refuseOtherSites = (req, res, next) => {
  const origin = req.get('origin');
  if (READ_METHODS.has(req.method) || !origin || origin === env.clientUrl || isAtOwnAddress(origin, req.get('host'))) return next();
  next(ApiError.forbidden('This request came from another website', { code: 'ORIGIN_NOT_ALLOWED' }));
};
