import { PaperKind } from '@prisma/client';
import { keepDocument, keptDocument, patientPapers } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toDateColumn } from '../../utils/localTime.js';
import { readChoice, readPastDay, readText } from '../../utils/readBody.js';
import { findRecord, papersOf, worksWith } from './patientAccess.service.js';

/** Scans and photos of the papers a patient brings. */

export async function addPaper(user, patientId, body, file) {
  await findRecord(user, patientId);
  const day = readPastDay(body, 'day', 'The date on the paper');
  const paper = {
    kind: readChoice(body.kind, Object.values(PaperKind), 'Choose what it is'),
    title: readText(body, 'title', 'Title', { maxLength: 160, required: true }),
    day: day && toDateColumn(day),
  };
  await keepDocument(patientPapers, user.hospitalId, file, (kept) =>
    prisma.patientPaper.create({ data: { ...paper, ...kept, hospitalId: user.hospitalId, patientId, addedById: user.id } }),
  );
}

async function findPaper(user, patientId, id) {
  await findRecord(user, patientId);
  const paper = await prisma.patientPaper.findFirst({ where: { ...papersOf(user), id, patientId }, select: { title: true, fileKey: true, mimeType: true, addedById: true } });
  if (!paper) throw ApiError.notFound('Paper not found');
  return paper;
}

/** Where the file is, for someone who may open it. */
export async function readPaper(user, patientId, id) {
  return keptDocument(patientPapers, await findPaper(user, patientId, id));
}

/** Put in the wrong record, or unreadable. Doctors take off any; others what they added. The file stays, for questions later. */
export async function removePaper(user, patientId, id) {
  const { addedById } = await findPaper(user, patientId, id);
  if (addedById !== user.id && !worksWith(user).isDoctor) throw ApiError.forbidden('Only a doctor, or whoever added this paper, can take it off.', { code: 'NOT_YOURS' });
  const { count } = await prisma.patientPaper.updateMany({ where: { id, removedAt: null }, data: { removedAt: new Date(), removedById: user.id } });
  if (!count) throw ApiError.notFound('Paper not found');
}
