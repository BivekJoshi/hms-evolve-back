import { Prisma } from '@prisma/client';
import { STARTERS } from '../../config/siteStarters.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { isId, readText, saidAnyway } from '../../utils/readBody.js';
import { findSlug, gapsIn, hintsIn, readSections, toSlug } from '../../utils/siteSections.js';

/**
 * The pages a hospital writes for its web page. What the admin works on is a draft;
 * visitors keep seeing `live`, the page as it was when last published. The page at
 * "home" adds its sections to the front page.
 */

export const HOME = 'home';
const MAX_PAGES = 60;
const KEPT_VERSIONS = 20;

const pageSelect = { id: true, slug: true, title: true, summary: true, sections: true, live: true, publishedAt: true, updatedAt: true };
const contentOf = ({ title, summary, sections }) => ({ title, summary, sections });

// PostgreSQL stores the keys of JSON in an order of its own.
const sorted = (value) =>
  Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, inner]) => [key, sorted(inner)])) : value;
const isSame = (one, other) => JSON.stringify(sorted(one)) === JSON.stringify(sorted(other));

const toRow = ({ sections, live, summary, ...page }) => ({
  ...page,
  isHome: page.slug === HOME,
  isPublished: live !== null,
  /** The draft says something else than what visitors see. */
  hasChanges: live !== null && !isSame(live, contentOf({ ...page, summary, sections })),
});
const toPage = (page) => ({ ...toRow(page), summary: page.summary, sections: page.sections });

async function findPage(hospitalId, id) {
  const page = await prisma.sitePage.findFirst({ where: { id, hospitalId }, select: pageSelect });
  if (!page) throw ApiError.notFound('This page is no longer here');
  return page;
}

const fileIdsOf = async (hospitalId) => new Set((await prisma.siteFile.findMany({ where: { hospitalId }, select: { id: true } })).map((file) => file.id));

/** Those there are, the front page's sections first, and the ready-made ones that can still be added. */
export async function listPages(hospitalId) {
  const pages = await prisma.sitePage.findMany({ where: { hospitalId }, select: pageSelect, orderBy: { title: 'asc' } });
  const rows = pages.map(toRow).sort((a, b) => b.isHome - a.isHome);
  const taken = new Set(rows.map((page) => page.slug));
  return {
    pages: rows,
    starters: Object.entries(STARTERS).filter(([key]) => !taken.has(key)).map(([key, { title, about }]) => ({ key, title, about })),
  };
}

/** The page with why it can't be published yet, if it can't, what visitors won't find on it, and its earlier versions. */
export async function readPage(hospitalId, id) {
  const page = await findPage(hospitalId, id);
  const [fileIds, pages, versions] = await Promise.all([
    fileIdsOf(hospitalId),
    prisma.$queryRaw`SELECT id, title, live IS NOT NULL AS "isPublished" FROM site_pages WHERE hospital_id = ${hospitalId}`,
    prisma.sitePageVersion.findMany({ where: { pageId: id }, select: { id: true, createdAt: true }, orderBy: { id: 'desc' } }),
  ]);
  return { ...toPage(page), gaps: gapsIn(page, fileIds), hints: hintsIn(page, pages), versions };
}

async function checkRoom(hospitalId, wanted) {
  if ((await prisma.sitePage.count({ where: { hospitalId } })) + wanted > MAX_PAGES) throw ApiError.conflict(`There is room for ${MAX_PAGES} pages. Delete one first.`, { code: 'LIST_FULL' });
}

const isTaken = (hospitalId) => async (slug) => slug === HOME || Boolean(await prisma.sitePage.findUnique({ where: { hospitalId_slug: { hospitalId, slug } }, select: { id: true } }));

/** What a new hospital's front page starts with. It is published already: visitors see it once the page opens. */
export function firstHome() {
  const { title, sections } = STARTERS.home;
  const content = { title, summary: null, sections: readSections(sections({})) };
  return { slug: HOME, ...content, live: content, publishedAt: new Date(), versions: { create: { content } } };
}

/** `{ title }`: an empty page. */
export async function createPage(hospitalId, body) {
  const title = readText(body, 'title', 'The title', { maxLength: 150, required: true });
  await checkRoom(hospitalId, 1);
  const { id } = await prisma.sitePage.create({ data: { hospitalId, title, slug: await findSlug(title, 'page', isTaken(hospitalId)) }, select: { id: true } });
  return readPage(hospitalId, id);
}

/** `{ keys }`: ready-made pages, as drafts. Those that are already there are left alone. */
export async function createStarters(hospitalId, body) {
  const keys = Array.isArray(body.keys) ? [...new Set(body.keys)] : [];
  if (!keys.length || !keys.every((key) => Object.hasOwn(STARTERS, key))) throw ApiError.badRequest('Choose the pages to start with');
  await checkRoom(hospitalId, keys.length);
  const { name, kyb } = await prisma.hospital.findUnique({ where: { id: hospitalId }, select: { name: true, kyb: { select: { city: true } } } });
  await prisma.sitePage.createMany({
    data: keys.map((slug) => ({ hospitalId, slug, title: STARTERS[slug].title, sections: readSections(STARTERS[slug].sections({ name, city: kyb?.city })) })),
    skipDuplicates: true,
  });
  return listPages(hospitalId);
}

async function readSlug(hospitalId, { id, slug: current }, body) {
  if (current === HOME) return HOME;
  const typed = readText(body, 'slug', 'The address', { maxLength: 70, required: true }).toLowerCase();
  if (typed !== toSlug(typed)) throw ApiError.badRequest('An address has small letters, digits and single dashes between them');
  const other = await prisma.sitePage.findUnique({ where: { hospitalId_slug: { hospitalId, slug: typed } }, select: { id: true } });
  if (typed === HOME || (other && other.id !== id)) throw ApiError.conflict('Another page has this address. Choose another.', { code: 'ADDRESS_TAKEN' });
  return typed;
}

/** Two people at work on the same thing: the second hears of it before their text takes the place of the first one's. `updatedAt` is when it was last changed as they opened it. */
export function assertSameAsOpened({ updatedAt }, body) {
  if (!body.updatedAt || body.updatedAt === updatedAt.toISOString() || saidAnyway(body, 'CHANGED')) return;
  throw ApiError.conflict('Somebody else has changed this since you opened it. If you save now, yours takes the place of theirs.', { code: 'CHANGED' });
}

/** `{ title, slug, summary, sections }`: the draft. The address is no part of it, and changes at once. */
export async function savePage(hospitalId, id, body) {
  const page = await findPage(hospitalId, id);
  assertSameAsOpened(page, body);
  const data = {
    title: readText(body, 'title', 'The title', { maxLength: 150, required: true }),
    summary: readText(body, 'summary', 'The line under the title', { maxLength: 300 }),
    sections: readSections(body.sections),
    slug: await readSlug(hospitalId, page, body),
  };
  await prisma.sitePage.update({ where: { id }, data, select: { id: true } });
  return readPage(hospitalId, id);
}

/** Show the draft to visitors, and remember it as a version. */
export async function publishPage(hospitalId, id) {
  const page = await findPage(hospitalId, id);
  const gaps = gapsIn(page, await fileIdsOf(hospitalId));
  if (gaps.length) throw ApiError.badRequest(gaps[0], { code: 'PAGE_HAS_GAPS' });
  const content = contentOf(page);
  await prisma.$transaction(async (tx) => {
    await tx.sitePage.update({ where: { id }, data: { live: content, publishedAt: new Date() }, select: { id: true } });
    await tx.sitePageVersion.create({ data: { pageId: id, content }, select: { id: true } });
    const old = await tx.sitePageVersion.findMany({ where: { pageId: id }, select: { id: true }, orderBy: { id: 'desc' }, skip: KEPT_VERSIONS });
    await tx.sitePageVersion.deleteMany({ where: { id: { in: old.map((version) => version.id) } } });
  });
  return readPage(hospitalId, id);
}

/** Nobody sees the page any more. The draft stays. */
export async function unpublishPage(hospitalId, id) {
  await findPage(hospitalId, id);
  await prisma.sitePage.update({ where: { id }, data: { live: Prisma.DbNull, publishedAt: null }, select: { id: true } });
  return readPage(hospitalId, id);
}

/** `{ versionId }`: make the draft what the page said then. Visitors see it once it is published. */
export async function restorePage(hospitalId, id, body) {
  await findPage(hospitalId, id);
  const version = isId(body.versionId) && (await prisma.sitePageVersion.findFirst({ where: { id: body.versionId, pageId: id }, select: { content: true } }));
  if (!version) throw ApiError.notFound('This version is no longer here');
  await prisma.sitePage.update({ where: { id }, data: contentOf(version.content), select: { id: true } });
  return readPage(hospitalId, id);
}

export async function removePage(hospitalId, id) {
  const { live } = await findPage(hospitalId, id);
  if (live) throw ApiError.conflict('This page is published. Take it off first, then delete it.', { code: 'PAGE_PUBLISHED' });
  await prisma.sitePage.delete({ where: { id } });
  return listPages(hospitalId);
}

// What visitors see, or with `drafts` what the admin does in the preview

/** `[{ id, slug, title }]`, the front page's sections left out. */
export async function shownPages(hospitalId, { drafts }) {
  const pages = drafts
    ? await prisma.sitePage.findMany({ where: { hospitalId }, select: { id: true, slug: true, title: true }, orderBy: { id: 'asc' } })
    : await prisma.$queryRaw`SELECT id, slug, live->>'title' AS title FROM site_pages WHERE hospital_id = ${hospitalId} AND live IS NOT NULL ORDER BY id`;
  return pages.filter((page) => page.slug !== HOME);
}

/** `{ title, summary, sections }`, or null. */
export async function shownPage(hospitalId, slug, { drafts }) {
  const page = await prisma.sitePage.findUnique({ where: { hospitalId_slug: { hospitalId, slug: String(slug) } }, select: pageSelect });
  return page && (drafts ? contentOf(page) : page.live);
}
