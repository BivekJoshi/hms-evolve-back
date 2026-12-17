import { Prisma, SiteDesign, ThemeMode } from '@prisma/client';
import { env } from '../../config/env.js';
import { coverFiles, keepDocument, sniffDocument } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readChoice, readEmail, readFlag, readText } from '../../utils/readBody.js';
import { toPlainDigits } from '../../utils/search.js';
import { isSlug } from '../../utils/siteAddress.js';
import { readMenu, readSocialLinks } from '../../utils/siteLinks.js';
import { isSlugTaken } from './hospital.service.js';

/**
 * What the admin writes on the hospital's own web page, and its address. What visitors
 * see of it is made in site.service.js; questions and testimonials are websiteList.service.js.
 */

const MAX_COVER_MB = 3;

/** Ours, until the hospital chooses its own: also in src/theme/palette.js of the frontend. */
export const OUR_LOOK = { design: 'BOARD', color: '#0B5D4B', accent: '#D9930D', themeMode: 'LIGHT' };

/** Before anything was saved. */
const EMPTY = {
  isPublished: null,
  ...OUR_LOOK,
  headline: null,
  intro: null,
  about: null,
  address: null,
  openingHours: null,
  emergencyPhone: null,
  email: null,
  showDepartments: true,
  showDoctors: false,
  coverAt: null,
  searchText: null,
  isListed: false,
  takesMessages: false,
  headerMenu: null,
  footerMenu: null,
  socialLinks: {},
};
const websiteSelect = Object.fromEntries(Object.keys(EMPTY).map((field) => [field, true]));

/** As in the database, for site.service.js: also where the picture is. */
export const siteSelect = { ...websiteSelect, coverKey: true, coverType: true };

/** A row as it is, or what stands in for one. */
export const orEmpty = (website) => website ?? EMPTY;

/**
 * Whether visitors see the page of a verified hospital. Until its admin chooses, they do.
 * Only a hospital's own server starts with the sign-in page: mostly its staff open that.
 */
export const isOnline = (website) => orEmpty(website).isPublished ?? !env.singleHospital;

export async function readWebsite(hospitalId) {
  const { slug, website } = await prisma.hospital.findUnique({ where: { id: hospitalId }, select: { slug: true, website: { select: websiteSelect } } });
  return { slug, ...orEmpty(website), isPublished: isOnline(website) };
}

/** The first change makes the row. Until then EMPTY stands in for it. */
const write = (hospitalId, data, tx = prisma) =>
  tx.website.upsert({ where: { hospitalId }, create: { hospitalId, ...data }, update: data, select: { hospitalId: true } });

function readSlug(body) {
  const slug = readText(body, 'slug', 'The address', { maxLength: 40, required: true }).toLowerCase();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length < 3) {
    throw ApiError.badRequest('Use at least 3 small letters or digits in the address, with single dashes between words');
  }
  if (!isSlug(slug)) throw ApiError.badRequest('This address can’t be used. Choose another.', { code: 'ADDRESS_KEPT' });
  return slug;
}

/** It stands at the top of the page as a link to call. */
function readEmergencyPhone(body) {
  const phone = readText(body, 'emergencyPhone', 'Emergency number', { maxLength: 50 });
  if (phone && !/\d{3}/.test(toPlainDigits(phone).replace(/[\s().-]/g, ''))) throw ApiError.badRequest('Write the emergency number in digits, such as 102');
  return phone;
}

/** The words of the page. A hospital with its own server has no name in front of its address, and sends none. */
export async function saveWebsite(hospitalId, body) {
  const slug = env.singleHospital ? undefined : readSlug(body);
  const data = {
    headline: readText(body, 'headline', 'The headline', { maxLength: 120 }),
    intro: readText(body, 'intro', 'The words under the headline', { maxLength: 400 }),
    about: readText(body, 'about', 'About the hospital', { maxLength: 5000 }),
    address: readText(body, 'address', 'The address for visitors', { maxLength: 255 }),
    openingHours: readText(body, 'openingHours', 'Opening hours', { maxLength: 255 }),
    emergencyPhone: readEmergencyPhone(body),
    email: readText(body, 'email', 'Email', { maxLength: 255 }) && readEmail(body),
    showDepartments: readFlag(body.showDepartments, 'showDepartments'),
    showDoctors: readFlag(body.showDoctors, 'showDoctors'),
    searchText: readText(body, 'searchText', 'The line for search engines', { maxLength: 160 }),
    isListed: readFlag(body.isListed, 'isListed'),
    takesMessages: readFlag(body.takesMessages, 'takesMessages'),
  };
  try {
    await prisma.$transaction(async (tx) => {
      await tx.hospital.update({ where: { id: hospitalId }, data: { slug }, select: { id: true } });
      await write(hospitalId, data, tx);
    });
  } catch (error) {
    if (isSlugTaken(error)) throw ApiError.conflict('Another hospital has this address. Choose another.', { code: 'ADDRESS_TAKEN' });
    throw error;
  }
  return readWebsite(hospitalId);
}

function readColor(value, label) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw ApiError.badRequest(`${label} must be a colour like #0B5D4B`);
  return value.toUpperCase();
}

/** `{ design, color, accent, themeMode }`: on the page, where staff sign in and where they work. */
export async function saveLook(hospitalId, body) {
  await write(hospitalId, {
    design: readChoice(body.design, Object.values(SiteDesign), 'Choose a design'),
    color: readColor(body.color, 'The main colour'),
    accent: readColor(body.accent, 'The second colour'),
    themeMode: readChoice(body.themeMode, Object.values(ThemeMode), 'Choose light, dark or as the device is set'),
  });
  return readWebsite(hospitalId);
}

/** `{ headerMenu, footerMenu, socialLinks }`. A menu of null is the one the page makes by itself. */
export async function saveLinks(hospitalId, body) {
  await write(hospitalId, {
    headerMenu: readMenu(body.headerMenu) ?? Prisma.DbNull,
    footerMenu: readMenu(body.footerMenu) ?? Prisma.DbNull,
    socialLinks: readSocialLinks(body.socialLinks),
  });
  return readWebsite(hospitalId);
}

/** Show the page to everyone, or only the hospital's name and the way to sign in. */
export async function publishWebsite(hospitalId, body) {
  await write(hospitalId, { isPublished: readFlag(body.isPublished, 'isPublished') });
  return readWebsite(hospitalId);
}

/** Put another large picture on the page, or none, and then throw the old file away. */
async function changeCover(hospitalId, cover) {
  const old = await prisma.website.findUnique({ where: { hospitalId }, select: { coverKey: true } });
  await write(hospitalId, cover);
  if (old?.coverKey) await coverFiles.remove(old.coverKey);
  return readWebsite(hospitalId);
}

export async function saveCover(hospitalId, file) {
  if (file && !['image/png', 'image/jpeg'].includes(sniffDocument(file.buffer)?.mime)) throw ApiError.badRequest('Choose a PNG or JPG picture');
  if (file && file.buffer.length > MAX_COVER_MB * 1024 * 1024) throw ApiError.badRequest(`Choose a picture under ${MAX_COVER_MB} MB`);
  return keepDocument(coverFiles, hospitalId, file, ({ fileKey, mimeType }) => changeCover(hospitalId, { coverKey: fileKey, coverType: mimeType, coverAt: new Date() }));
}

export const removeCover = (hospitalId) => changeCover(hospitalId, { coverKey: null, coverType: null, coverAt: null });
