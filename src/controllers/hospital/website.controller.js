import { sendPrivateFile } from '../../lib/documentFile.js';
import * as site from '../../services/hospital/site.service.js';
import * as website from '../../services/hospital/website.service.js';
import * as lists from '../../services/hospital/websiteList.service.js';
import { readOverview } from '../../services/hospital/websiteOverview.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

// The page, for the hospital's admin

const answer = (res, message, saved) => res.status(200).json({ success: true, message, website: saved });

export const getWebsite = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, website: await website.readWebsite(req.hospital.id) });
});

/** GET /website/overview */
export const getOverview = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, overview: await readOverview(req.hospital.id) });
});

/** PUT /website — the words of the page, its address, and what it shows */
export const putWebsite = asyncHandler(async (req, res) => {
  answer(res, 'Web page saved', await website.saveWebsite(req.hospital.id, req.body || {}));
});

/** PUT /website/look — `{ design, color, accent, themeMode }` */
export const putLook = asyncHandler(async (req, res) => {
  answer(res, 'Look saved', await website.saveLook(req.hospital.id, req.body || {}));
});

/** PUT /website/links — `{ headerMenu, footerMenu, socialLinks }` */
export const putLinks = asyncHandler(async (req, res) => {
  answer(res, 'Menu and links saved', await website.saveLinks(req.hospital.id, req.body || {}));
});

/** PATCH /website — `{ isPublished }` */
export const publishWebsite = asyncHandler(async (req, res) => {
  const saved = await website.publishWebsite(req.hospital.id, req.body || {});
  answer(res, saved.isPublished ? 'Your web page is online' : 'Your web page is offline', saved);
});

export const putCover = asyncHandler(async (req, res) => {
  answer(res, 'The picture is on your web page', await website.saveCover(req.hospital.id, req.file));
});

export const deleteCover = asyncHandler(async (req, res) => {
  answer(res, 'The picture is off your web page', await website.removeCover(req.hospital.id));
});

// The page as visitors will see it, with everything that is still a draft

export const getPreview = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, site: await site.previewSite(req.hospital.id) });
});

export const getPreviewCover = asyncHandler(async (req, res) => {
  const { path, mimeType } = await site.previewCover(req.hospital.id);
  sendPrivateFile(res, path, { mimeType, fileName: 'cover' });
});

/** GET /website/preview/pages/:slug */
export const getPreviewPage = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, page: await site.previewPage(req.hospital.id, req.params.slug) });
});

export const getPreviewNews = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await site.previewNews(req.hospital.id, req.query.page)) });
});

/** GET /website/preview/news/:slug */
export const getPreviewPost = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, post: await site.previewPost(req.hospital.id, req.params.slug) });
});

// Questions and testimonials: the same five things to do with each

const handlersOf = (list, param, words) => {
  const id = (req) => Number(req.params[param]);
  const change = (message, run, status = 200) =>
    asyncHandler(async (req, res) => {
      res.status(status).json({ success: true, message, entries: await run(req.hospital.id, req) });
    });
  return {
    get: asyncHandler(async (req, res) => {
      res.status(200).json({ success: true, entries: await list.list(req.hospital.id) });
    }),
    add: change(`${words} added`, (hospitalId, req) => list.add(hospitalId, req.body || {}), 201),
    edit: change(`${words} saved`, (hospitalId, req) => list.edit(hospitalId, id(req), req.body || {})),
    show: asyncHandler(async (req, res) => {
      const entries = await list.show(req.hospital.id, id(req), req.body || {});
      res.status(200).json({ success: true, message: `${words} ${req.body.isActive ? 'shown on' : 'hidden from'} the web page`, entries });
    }),
    remove: change(`${words} deleted`, (hospitalId, req) => list.remove(hospitalId, id(req))),
    order: change('Order saved', (hospitalId, req) => list.order(hospitalId, req.body || {})),
  };
};

export const faqs = handlersOf(lists.faqs, 'faqId', 'Question');
export const testimonials = handlersOf(lists.testimonials, 'testimonialId', 'Testimonial');
