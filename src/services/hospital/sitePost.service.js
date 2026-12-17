import { PostKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readMoment, readText } from '../../utils/readBody.js';
import { findSlug } from '../../utils/siteSections.js';
import { pictureSelect, toPicture } from './siteFile.service.js';
import { assertSameAsOpened } from './sitePage.service.js';

/**
 * News, advice and notices on the hospital's web page. A change to one that visitors
 * can see shows at once. One with a date to come shows by itself when its time is here.
 */

const ON_A_PAGE = 60;

const listSelect = { id: true, kind: true, slug: true, title: true, summary: true, publishedAt: true, updatedAt: true, pictureId: true };
const postSelect = { ...listSelect, body: true };

const stateOf = ({ publishedAt }) => (publishedAt === null ? 'DRAFT' : publishedAt > new Date() ? 'WAITING' : 'PUBLISHED');
const toPost = (post) => ({ ...post, state: stateOf(post) });

/** Drafts first, then the newest. */
export const listPosts = (hospitalId, query) =>
  paginate(query, {
    count: () => prisma.sitePost.count({ where: { hospitalId } }),
    find: async (page) => (await prisma.sitePost.findMany({ where: { hospitalId }, ...page, select: listSelect, orderBy: [{ publishedAt: { sort: 'desc', nulls: 'first' } }, { id: 'desc' }] })).map(toPost),
  });

async function findPost(hospitalId, id) {
  const post = await prisma.sitePost.findFirst({ where: { id, hospitalId }, select: postSelect });
  if (!post) throw ApiError.notFound('This is no longer here');
  return post;
}

export const readPost = async (hospitalId, id) => toPost(await findPost(hospitalId, id));

/** `{ kind, title, summary, body, pictureId, show: 'NOW' | 'LATER' | 'NO', publishedAt }` */
async function readFields(hospitalId, body, current) {
  if (body.pictureId && !(isId(body.pictureId) && (await prisma.siteFile.findFirst({ where: { id: body.pictureId, hospitalId, mimeType: { startsWith: 'image/' } }, select: { id: true } })))) {
    throw ApiError.badRequest('Choose a picture from your library');
  }
  const show = readChoice(body.show, ['NOW', 'LATER', 'NO'], 'Choose when visitors see it');
  // Saved again, it keeps the day it came out.
  const isOut = current && stateOf(current) === 'PUBLISHED';
  const times = { NO: () => null, NOW: () => (isOut ? current.publishedAt : new Date()), LATER: () => readMoment(body.publishedAt, 'The day it comes out') };
  return {
    kind: readChoice(body.kind, Object.values(PostKind), 'Choose what it is'),
    title: readText(body, 'title', 'The title', { maxLength: 150, required: true }),
    summary: readText(body, 'summary', 'In short', { maxLength: 300 }),
    body: readText(body, 'body', 'The text', { maxLength: 20000, required: true }),
    pictureId: body.pictureId || null,
    publishedAt: times[show](),
  };
}

export async function createPost(hospitalId, body) {
  const data = await readFields(hospitalId, body);
  const isTaken = async (slug) => Boolean(await prisma.sitePost.findUnique({ where: { hospitalId_slug: { hospitalId, slug } }, select: { id: true } }));
  const slug = await findSlug(data.title, 'news', isTaken);
  return toPost(await prisma.sitePost.create({ data: { hospitalId, slug, ...data }, select: postSelect }));
}

/** Its address stays as it was: someone may have shared it. */
export async function savePost(hospitalId, id, body) {
  const post = await findPost(hospitalId, id);
  assertSameAsOpened(post, body);
  const data = await readFields(hospitalId, body, post);
  return toPost(await prisma.sitePost.update({ where: { id }, data, select: postSelect }));
}

export async function removePost(hospitalId, id) {
  await findPost(hospitalId, id);
  await prisma.sitePost.delete({ where: { id } });
}

// What visitors see, or with `drafts` what the admin does in the preview

const shownSelect = { kind: true, slug: true, title: true, summary: true, publishedAt: true, picture: { select: pictureSelect } };
const toShown = ({ picture, ...post }) => ({ ...post, picture: picture && toPicture(picture) });
const isShown = ({ drafts }) => (drafts ? {} : { publishedAt: { lte: new Date() } });

/** The newest first, each without its text. `range` is `{ take, skip }`. */
export async function shownPosts(hospitalId, view, range) {
  const orderBy = [{ publishedAt: { sort: 'desc', nulls: 'first' } }, { id: 'desc' }];
  return (await prisma.sitePost.findMany({ where: { hospitalId, ...isShown(view) }, select: shownSelect, orderBy, ...range })).map(toShown);
}

/** `{ posts, hasOlder }`: page 1 has the latest. */
export async function newsPage(hospitalId, view, page) {
  const number = isId(Number(page)) ? Math.min(Number(page), 1000) : 1;
  const posts = await shownPosts(hospitalId, view, { take: ON_A_PAGE + 1, skip: (number - 1) * ON_A_PAGE });
  return { posts: posts.slice(0, ON_A_PAGE), hasOlder: posts.length > ON_A_PAGE };
}

/** One with its text, or null. */
export async function shownPost(hospitalId, slug, view) {
  const post = await prisma.sitePost.findFirst({ where: { hospitalId, slug: String(slug), ...isShown(view) }, select: { ...shownSelect, body: true } });
  return post && toShown(post);
}
