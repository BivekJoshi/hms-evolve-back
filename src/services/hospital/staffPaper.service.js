import { StaffPaperKind } from '@prisma/client';
import { keepDocument, keptDocument, staffPapers } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, toDateColumn } from '../../utils/localTime.js';
import { readChoice, readDay, readText } from '../../utils/readBody.js';

/** Scans and photos of papers about the people who work here: registrations, degrees, contracts. */

export async function listStaffPapers(userId) {
  const papers = await prisma.staffPaper.findMany({
    where: { userId, removedAt: null },
    select: { id: true, kind: true, title: true, validUntil: true, note: true, mimeType: true, createdAt: true, addedBy: { select: { name: true } } },
    orderBy: { id: 'desc' },
  });
  return papers.map(({ addedBy, ...paper }) => ({ ...paper, validUntil: fromDateColumn(paper.validUntil), addedBy: addedBy.name }));
}

/** Sent as a form, with the file: `{ kind, title, validUntil, note }`. The person is checked by the caller. */
export async function addStaffPaper(user, userId, body, file) {
  const paper = {
    kind: readChoice(body.kind, Object.values(StaffPaperKind), 'Choose what it is'),
    title: readText(body, 'title', 'Title', { maxLength: 160, required: true }),
    validUntil: body.validUntil ? toDateColumn(readDay(body.validUntil, 'The last day it is valid')) : null,
    note: readText(body, 'note', 'Note', { maxLength: 255 }),
  };
  await keepDocument(staffPapers, user.hospitalId, file, (kept) => prisma.staffPaper.create({ data: { ...paper, ...kept, hospitalId: user.hospitalId, userId, addedById: user.id } }));
}

const ofPerson = (hospitalId, userId, id) => ({ id, userId, hospitalId, removedAt: null });

export async function readStaffPaper(hospitalId, userId, id) {
  const paper = await prisma.staffPaper.findFirst({ where: ofPerson(hospitalId, userId, id), select: { title: true, fileKey: true, mimeType: true } });
  if (!paper) throw ApiError.notFound('Paper not found');
  return keptDocument(staffPapers, paper);
}

/** The file itself stays, for questions later. */
export async function removeStaffPaper(user, userId, id) {
  const { count } = await prisma.staffPaper.updateMany({ where: ofPerson(user.hospitalId, userId, id), data: { removedAt: new Date(), removedById: user.id } });
  if (!count) throw ApiError.notFound('Paper not found');
}
