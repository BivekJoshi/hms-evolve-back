import { env } from '../../config/env.js';
import { coverFiles, logoFiles } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { atMinute, localDay, toMinutes, toTime, weekdayOf } from '../../utils/localTime.js';
import { slugOfHost } from '../../utils/siteAddress.js';
import { openLink } from '../../utils/siteLinks.js';
import { filesOf, openSections } from '../../utils/siteSections.js';
import { listDoctors } from './doctor.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { filesById, openFile } from './siteFile.service.js';
import { sendMessage } from './siteMessage.service.js';
import { HOME, shownPage, shownPages } from './sitePage.service.js';
import { newsPage, shownPost, shownPosts } from './sitePost.service.js';
import { faqs, testimonials } from './websiteList.service.js';
import { isOnline, OUR_LOOK, orEmpty, siteSelect } from './website.service.js';

/**
 * A hospital's web page as visitors see it, at the hospital's own address. Open to
 * anyone, so each field here is picked by name: nothing goes out that isn't meant to.
 * Its admin sees the same while it is offline, and drafts with it.
 */

const VISITOR = { drafts: false };
const ADMIN = { drafts: true };
const LATEST_NEWS = 3;

const pageSelect = {
  id: true,
  status: true,
  logoKey: true,
  logoType: true,
  ...letterheadSelect,
  kyb: { select: { ...letterheadSelect.kyb.select, hospitalType: true } },
  website: { select: siteSelect },
};

/** "own" on a server with one hospital, which has no name in front of its address. */
async function findHospital(slug) {
  const hospital = await prisma.hospital.findFirst({ where: env.singleHospital && slug === 'own' ? {} : { slug: String(slug) }, select: pageSelect, orderBy: { id: 'asc' } });
  if (!hospital) throw ApiError.notFound('There is no hospital at this address.');
  return hospital;
}

const isOpen = ({ status, website }) => status === 'ACTIVE' && isOnline(website);

const KINDS = {
  GENERAL: 'General hospital',
  SPECIALTY: 'Specialty hospital',
  TEACHING: 'Teaching hospital',
  COMMUNITY: 'Community hospital',
  NURSING_HOME: 'Nursing home',
  POLYCLINIC: 'Polyclinic',
  DIAGNOSTIC_CENTER: 'Diagnostic centre',
};

/** "General hospital in Butwal", from its verification, until the hospital writes its own words. */
const firstIntro = (kyb) => (kyb?.hospitalType ? [KINDS[kyb.hospitalType], kyb.city && `in ${kyb.city}`].filter(Boolean).join(' ') : null);

/** What is left of a turn, `[start, end]` in minutes of the day, without the times somebody is away. */
const cutOut = (turn, away) =>
  away.reduce((left, [from, to]) => left.flatMap(([start, end]) => [[start, Math.min(end, from)], [Math.max(start, to), end]]).filter(([start, end]) => start < end), [turn]);

/** Who sees patients today, the earliest first, without the times they are away. */
async function seenToday(doctors) {
  const day = localDay();
  const weekday = weekdayOf(day);
  const midnight = atMinute(day, 0);
  const timeOff = await prisma.doctorTimeOff.findMany({
    where: { doctorId: { in: doctors.map((doctor) => doctor.id) }, startsAt: { lt: atMinute(day, 24 * 60) }, endsAt: { gt: midnight } },
    select: { doctorId: true, startsAt: true, endsAt: true },
  });
  const minuteOf = (moment) => Math.round((moment - midnight) / 60000);
  return doctors
    .flatMap(({ id, name, department, hours }) => {
      const away = timeOff.filter(({ doctorId }) => doctorId === id).map(({ startsAt, endsAt }) => [minuteOf(startsAt), minuteOf(endsAt)]);
      return hours
        .filter((row) => row.weekday === weekday)
        .flatMap(({ start, end }) => cutOut([toMinutes(start), toMinutes(end)], away))
        .map(([start, end]) => ({ name, department: department?.name ?? null, start: toTime(start), end: toTime(end) }));
    })
    .sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));
}

const toDoctor = ({ name, specialty, qualification, department, hours }) => ({ name, specialty, qualification, department: department?.name ?? null, hours });
const toWords = ({ name, detail, text }) => ({ name, detail, text });

/** Sections with everything in them that visitors see. `pages` are those a link may lead to. */
async function fillIn(hospitalId, sections, pages, view) {
  const has = new Set(sections.map((section) => section.type));
  const [files, doctors, news, said] = await Promise.all([
    filesById(hospitalId, filesOf(sections)),
    has.has('DOCTORS') ? listDoctors(hospitalId, {}) : [],
    has.has('NEWS') ? shownPosts(hospitalId, view, { take: LATEST_NEWS }) : [],
    has.has('TESTIMONIALS') ? testimonials.list(hospitalId, { activeOnly: true }) : [],
  ]);
  return openSections(sections, {
    files,
    addresses: addressesOf(pages),
    doctors: (departmentId) => doctors.filter((doctor) => !departmentId || doctor.department?.id === departmentId).map(toDoctor),
    news,
    testimonials: said.map(toWords),
  });
}

const addressesOf = (pages) => new Map(pages.map((page) => [page.id, page.slug]));

async function readFront({ id, website, ...hospital }, view) {
  const page = orEmpty(website);
  const { phone, address } = toLetterhead(hospital);
  const [departments, doctors, questions, said, pages, home, news] = await Promise.all([
    page.showDepartments ? prisma.department.findMany({ where: { hospitalId: id, isActive: true }, select: { name: true }, orderBy: { name: 'asc' } }) : [],
    page.showDoctors ? listDoctors(id, {}) : [],
    faqs.list(id, { activeOnly: true }),
    testimonials.list(id, { activeOnly: true }),
    shownPages(id, view),
    shownPage(id, HOME, view),
    shownPosts(id, view, { take: LATEST_NEWS }),
  ]);
  const addresses = addressesOf(pages);
  const menu = (links) => links && links.map((link) => openLink(link, addresses)).filter(Boolean);
  return {
    headline: page.headline,
    intro: page.intro ?? firstIntro(hospital.kyb),
    about: page.about,
    openingHours: page.openingHours,
    emergencyPhone: page.emergencyPhone,
    email: page.email,
    phone,
    address: page.address ?? address,
    coverAt: page.coverAt,
    searchText: page.searchText,
    isListed: page.isListed,
    takesMessages: page.takesMessages,
    departments: departments.map((department) => department.name),
    doctors: doctors.map(toDoctor),
    today: { day: localDay(), turns: await seenToday(doctors) },
    faqs: questions.map(({ question, answer }) => ({ question, answer })),
    testimonials: said.map(toWords),
    sections: await fillIn(id, home?.sections ?? [], pages, view),
    news,
    pages: pages.map(({ slug, title }) => ({ slug, title })),
    menus: { header: menu(page.headerMenu), footer: menu(page.footerMenu) },
    socialLinks: page.socialLinks,
  };
}

const lookOf = ({ website }) => Object.fromEntries(Object.keys(OUR_LOOK).map((field) => [field, (website ?? OUR_LOOK)[field]]));

/** `look` is also where staff sign in, so it is always there. `page` is null until the hospital is verified, and while it is offline. */
const answer = (hospital, page) => ({ name: hospital.name, logoAt: hospital.logoAt, look: lookOf(hospital), page });

const orGone = (found) => {
  if (!found) throw ApiError.notFound('This page is no longer here');
  return found;
};

async function readInner(hospitalId, slug, view) {
  const { title, summary, sections } = orGone(slug !== HOME && (await shownPage(hospitalId, slug, view)));
  return { title, summary, sections: await fillIn(hospitalId, sections, await shownPages(hospitalId, view), view) };
}

export async function openSite(slug) {
  const hospital = await findHospital(slug);
  return answer(hospital, isOpen(hospital) ? await readFront(hospital, VISITOR) : null);
}

/** The hospital at this address, while its page is there for everyone. */
async function findOpen(slug) {
  const hospital = await findHospital(slug);
  return orGone(isOpen(hospital) && hospital);
}

export const openPage = async (slug, page) => readInner((await findOpen(slug)).id, page, VISITOR);
export const openNews = async (slug, page) => newsPage((await findOpen(slug)).id, VISITOR, page);
export const openPost = async (slug, post) => orGone(await shownPost((await findOpen(slug)).id, post, VISITOR));
export const openSiteFile = async (slug, key) => openFile((await findOpen(slug)).id, key);

/** A visitor writes to the hospital, if it wants that. */
export async function takeMessage(slug, body) {
  const { id, website } = await findOpen(slug);
  if (!orEmpty(website).takesMessages) throw ApiError.conflict('This hospital takes no messages here. Please call.');
  await sendMessage(id, body);
}

// The same for the hospital's admin, online or not

export async function previewSite(hospitalId) {
  const hospital = await prisma.hospital.findUnique({ where: { id: hospitalId }, select: pageSelect });
  return answer(hospital, await readFront(hospital, ADMIN));
}

export const previewPage = (hospitalId, page) => readInner(hospitalId, page, ADMIN);
export const previewNews = (hospitalId, page) => newsPage(hospitalId, ADMIN, page);
export const previewPost = async (hospitalId, post) => orGone(await shownPost(hospitalId, post, ADMIN));

const logoOf = ({ logoKey, logoType }) => logoKey && { path: logoFiles.pathOf(logoKey), mimeType: logoType };
const coverOf = ({ website }) => website?.coverKey && { path: coverFiles.pathOf(website.coverKey), mimeType: website.coverType };
const orNothing = (picture) => {
  if (!picture) throw ApiError.notFound('There is no picture');
  return picture;
};

/** The logo is also where staff sign in, so it shows without the page. */
export const openLogo = async (slug) => orNothing(logoOf(await findHospital(slug)));

export async function openCover(slug) {
  const hospital = await findHospital(slug);
  return orNothing(isOpen(hospital) && coverOf(hospital));
}

export const previewCover = async (hospitalId) => orNothing(coverOf(await prisma.hospital.findUnique({ where: { id: hospitalId }, select: pageSelect })));

/** Whether the web server may get an https certificate for this name: only for ours and the hospitals'. */
export async function isOurDomain(domain) {
  const { hostname } = new URL(env.clientUrl);
  if (domain === hostname) return true;
  const slug = slugOfHost(String(domain ?? ''), hostname);
  return slug !== null && Boolean(await prisma.hospital.findUnique({ where: { slug }, select: { id: true } }));
}
