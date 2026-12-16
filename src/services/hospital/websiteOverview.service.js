import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { countOpenMessages } from './siteMessage.service.js';
import { HOME } from './sitePage.service.js';
import { OUR_LOOK, readWebsite } from './website.service.js';

/**
 * How far the hospital's web page is: `steps` in the order that makes sense, each with
 * whether it is done. They are advice. The page can be published before all of them are.
 */
export async function readOverview(hospitalId) {
  const isActive = { hospitalId, isActive: true };
  const [website, hospital, doctorsWithHours, faqs, pages, livePages, posts, messages] = await Promise.all([
    readWebsite(hospitalId),
    prisma.hospital.findUnique({ where: { id: hospitalId }, select: letterheadSelect }),
    prisma.user.count({ where: { ...isActive, role: 'DOCTOR', doctorProfile: { hours: { some: {} } } } }),
    prisma.faq.count({ where: isActive }),
    prisma.sitePage.count({ where: { hospitalId, slug: { not: HOME } } }),
    prisma.sitePage.count({ where: { hospitalId, slug: { not: HOME }, live: { not: Prisma.DbNull } } }),
    prisma.sitePost.count({ where: { hospitalId, publishedAt: { lte: new Date() } } }),
    countOpenMessages(hospitalId),
  ]);
  const { phone, address, logoAt } = toLetterhead(hospital);
  const hasOwnLook = Object.entries(OUR_LOOK).some(([field, ours]) => website[field] !== ours) || Boolean(website.coverAt);

  const done = {
    WORDS: Boolean(website.headline && website.intro),
    LOGO: Boolean(logoAt),
    // Published in our look, the hospital has settled for it
    LOOK: hasOwnLook || website.isPublished,
    CONTACT: Boolean(phone && address && website.openingHours),
    DOCTORS: !website.showDoctors || doctorsWithHours > 0,
    QUESTIONS: faqs > 0,
    PAGES: livePages > 0,
  };
  return {
    slug: website.slug,
    isPublished: website.isPublished,
    takesMessages: website.takesMessages,
    steps: Object.entries(done).map(([key, isDone]) => ({ key, isDone })),
    counts: { faqs, pages, livePages, posts, messages },
  };
}
