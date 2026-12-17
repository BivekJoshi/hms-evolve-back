import { sendPublicFile } from '../../lib/documentFile.js';
import * as site from '../../services/hospital/site.service.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** A hospital's web page, for anyone at its address. */

/** GET /api/sites/:slug */
export const getSite = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, site: await site.openSite(req.params.slug) });
});

/** GET /api/sites/:slug/pages/:page */
export const getSitePage = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, page: await site.openPage(req.params.slug, req.params.page) });
});

/** GET /api/sites/:slug/news */
export const getSiteNews = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await site.openNews(req.params.slug, req.query.page)) });
});

/** GET /api/sites/:slug/news/:post */
export const getSitePost = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, post: await site.openPost(req.params.slug, req.params.post) });
});

/** POST /api/sites/:slug/messages — `{ name, phone, email, text }` */
export const postSiteMessage = asyncHandler(async (req, res) => {
  await site.takeMessage(req.params.slug, req.body || {});
  res.status(201).json({ success: true, message: 'Thank you. We have your message and will get back to you.' });
});

const file = (open) =>
  asyncHandler(async (req, res) => {
    const { path, ...details } = await open(req.params.slug, req.params.key);
    sendPublicFile(res, path, details);
  });
export const getSiteLogo = file(site.openLogo);
export const getSiteCover = file(site.openCover);
/** GET /api/sites/:slug/files/:key */
export const getSiteFile = file(site.openSiteFile);

/** GET /api/site-domain?domain= — asked by the web server before it gets a certificate (deploy/Caddyfile). */
export const checkDomain = asyncHandler(async (req, res) => {
  if (!(await site.isOurDomain(req.query.domain))) throw ApiError.notFound('Not one of our addresses');
  res.status(200).json({ success: true });
});
