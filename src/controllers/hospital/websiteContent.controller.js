import { sendPrivateFile } from '../../lib/documentFile.js';
import * as files from '../../services/hospital/siteFile.service.js';
import * as messages from '../../services/hospital/siteMessage.service.js';
import * as pages from '../../services/hospital/sitePage.service.js';
import * as posts from '../../services/hospital/sitePost.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** What the hospital's admin puts on its web page: pages, news, pictures and files. And what visitors write. */

/** Run it with the hospital's id and the request, and answer with what it gives back. */
const handle = (run, message, status = 200) =>
  asyncHandler(async (req, res) => {
    const found = await run(req.hospital.id, req);
    res.status(status).json({ success: true, ...(message && { message }), ...found });
  });
const body = (req) => req.body || {};

// Pages

const pageId = (req) => Number(req.params.pageId);
const page = (run) => async (hospitalId, req) => ({ page: await run(hospitalId, pageId(req), body(req)) });

export const getPages = handle(pages.listPages);
export const getPage = handle(page(pages.readPage));
/** POST /website/pages — `{ title }` */
export const postPage = handle(async (hospitalId, req) => ({ page: await pages.createPage(hospitalId, body(req)) }), 'Page added. Only you can see it until you publish it.', 201);
/** POST /website/pages/starters — `{ keys }` */
export const postStarters = handle((hospitalId, req) => pages.createStarters(hospitalId, body(req)), 'Pages added, as drafts', 201);
/** PUT /website/pages/:pageId — `{ title, slug, summary, sections }` */
export const putPage = handle(page(pages.savePage), 'Draft saved');
export const publishPage = handle(page(pages.publishPage), 'Page published');
export const unpublishPage = handle(page(pages.unpublishPage), 'Taken off your web page. The draft stays.');
/** POST /website/pages/:pageId/restore — `{ versionId }` */
export const restorePage = handle(page(pages.restorePage), 'The earlier version is your draft now. Publish it to show it.');
export const deletePage = handle((hospitalId, req) => pages.removePage(hospitalId, pageId(req)), 'Page deleted');

// News

const postId = (req) => Number(req.params.postId);

export const getPosts = handle((hospitalId, req) => posts.listPosts(hospitalId, req.query));
export const getPost = handle(async (hospitalId, req) => ({ post: await posts.readPost(hospitalId, postId(req)) }));
/** POST /website/posts — `{ kind, title, summary, body, pictureId, show, publishedAt }` */
export const postPost = handle(async (hospitalId, req) => ({ post: await posts.createPost(hospitalId, body(req)) }), 'News saved', 201);
export const putPost = handle(async (hospitalId, req) => ({ post: await posts.savePost(hospitalId, postId(req), body(req)) }), 'News saved');
export const deletePost = handle((hospitalId, req) => posts.removePost(hospitalId, postId(req)), 'News deleted');

// Pictures and files

const fileId = (req) => Number(req.params.fileId);

export const getFiles = handle(async (hospitalId) => ({ files: await files.listFiles(hospitalId) }));
/** POST /website/files — a form with `file`, `name` and `alt` */
export const postFile = handle(async (hospitalId, req) => ({ file: await files.addFile(hospitalId, req.file, body(req)) }), 'File added', 201);
/** PUT /website/files/:fileId — `{ name, alt }` */
export const putFile = handle(async (hospitalId, req) => ({ file: await files.saveFile(hospitalId, fileId(req), body(req)) }), 'File saved');
export const deleteFile = handle((hospitalId, req) => files.removeFile(hospitalId, fileId(req)), 'File deleted');

/** GET /website/files/:fileKey — the file itself */
export const openFile = asyncHandler(async (req, res) => {
  const { path, ...details } = await files.openFile(req.hospital.id, req.params.fileKey);
  sendPrivateFile(res, path, details);
});

// Messages

const messageId = (req) => Number(req.params.messageId);

export const getMessages = handle((hospitalId, req) => messages.listMessages(hospitalId, req.query));
/** PATCH /website/messages/:messageId — `{ isAnswered }` */
export const patchMessage = handle((hospitalId, req) => messages.answerMessage(req.user, messageId(req), body(req)), 'Message saved');
export const deleteMessage = handle((hospitalId, req) => messages.removeMessage(hospitalId, messageId(req)), 'Message deleted');
