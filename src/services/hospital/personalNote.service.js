import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';

/** What people write down for themselves. Only they read it, and the audit log leaves it out. */

const MAX_NOTES = 100;

const readNote = (body) => ({ text: readText(body, 'text', 'The note', { maxLength: 2000, required: true }), isPinned: body.isPinned === true });

export const listNotes = (user) =>
  prisma.personalNote.findMany({ where: { ownerId: user.id }, select: { id: true, text: true, isPinned: true, updatedAt: true }, orderBy: [{ isPinned: 'desc' }, { updatedAt: 'desc' }, { id: 'desc' }] });

export async function addNote(user, body) {
  const note = readNote(body);
  if ((await prisma.personalNote.count({ where: { ownerId: user.id } })) >= MAX_NOTES) throw ApiError.conflict(`You have ${MAX_NOTES} notes. Delete one first.`);
  await prisma.personalNote.create({ data: { ...note, hospitalId: user.hospitalId, ownerId: user.id } });
}

export async function updateNote(user, id, body) {
  const { count } = await prisma.personalNote.updateMany({ where: { id, ownerId: user.id }, data: readNote(body) });
  if (!count) throw ApiError.notFound('Note not found');
}

export async function deleteNote(user, id) {
  const { count } = await prisma.personalNote.deleteMany({ where: { id, ownerId: user.id } });
  if (!count) throw ApiError.notFound('Note not found');
}
