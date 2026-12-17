import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { countOpenMessages } from './siteMessage.service.js';
import { HOME } from './sitePage.service.js';
import { OUR_LOOK, readWebsite } from './website.service.js';

/**
 * What would make the hospital's web page better: `steps` in the order that makes sense,
 * each with whether it is done. They are advice: the page works without them.
 */
export async function readOverview(hospitalId) {
  const isActive = { hospitalId, isActive: true };
  const [website, hospital, departments, doctorsWithHours, faqs, pages, livePages, posts, messages] = await Promise.all([
    readWebsite(hospitalId),
    prisma.hospital.findUnique({ where: { id: hospitalId }, select: letterheadSelect }),
    prisma.department.count({ where: isActive }),
    prisma.user.count({ where: { ...isActive, role: 'DOCTOR', doctorProfile: { hours: { some: {} } } } }),
    prisma.faq.count({ where: isActive }),
    prisma.sitePage.count({ where: { hospitalId, slug: { not: HOME } } }),
    prisma.sitePage.count({ where: { hospitalId, slug: { not: HOME }, live: { not: Prisma.DbNull } } }),
    prisma.sitePost.count({ where: { hospitalId, publishedAt: { lte: new Date() } } }),
    countOpenMessages(hospitalId),
  ]);
  const { phone, address, logoAt } = toLetterhead(hospital);
  const hasOwnLook = Object.entries(OUR_LOOK).some(([field, ours]) => website[field] !== ours);
  const hasWords = Boolean(website.headline && website.intro);
  const hasPicture = Boolean(website.coverAt);

  const done = {
    WORDS: hasWords,
    LOGO: Boolean(logoAt),
    LOOK: hasOwnLook || (hasWords && hasPicture), // ours may be the one they want: with both, they have seen it
    PICTURE: hasPicture,
    CONTACT: Boolean(phone && (website.address ?? address) && website.openingHours),
    ...(website.showDepartments && { DEPARTMENTS: departments > 0 }),
    DOCTORS: website.showDoctors,
    ...(website.showDoctors && { HOURS: doctorsWithHours > 0 }),
    QUESTIONS: faqs > 0,
    PAGES: livePages > 0,
    LISTED: website.isListed,
  };
  return {
    slug: website.slug,
    isPublished: website.isPublished,
    takesMessages: website.takesMessages,
    steps: Object.entries(done).map(([key, isDone]) => ({ key, isDone })),
    counts: { faqs, pages, livePages, posts, messages },
  };
}
