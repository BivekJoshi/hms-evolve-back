import { keepDocument, siteFiles, sniffDocument } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';
import { filesOf } from '../../utils/siteSections.js';

/**
 * Pictures and PDFs for the hospital's web page. Visitors open one by the random name
 * it is stored under (`key`), so nobody can look through them by counting.
 */

const MAX_FILES = 500;
const MAX_PICTURE_MB = 3;
const isPicture = (mimeType) => mimeType.startsWith('image/');
const keyOf = (fileKey) => fileKey.split('/')[1];

const fileSelect = { id: true, name: true, alt: true, fileKey: true, mimeType: true, fileSize: true, createdAt: true };
const toFile = ({ fileKey, mimeType, ...file }) => ({ ...file, key: keyOf(fileKey), isPicture: isPicture(mimeType) });

/** The newest first. All of them: the editor chooses from this list. */
export async function listFiles(hospitalId) {
  const rows = await prisma.siteFile.findMany({ where: { hospitalId }, select: fileSelect, orderBy: { id: 'desc' } });
  return rows.map(toFile);
}

/** A picture, for a page to show. */
export const pictureSelect = { fileKey: true, alt: true };
export const toPicture = ({ fileKey, alt }) => ({ key: keyOf(fileKey), alt });

/** Those with these ids, as a page shows them, by id. */
export async function filesById(hospitalId, ids) {
  const rows = ids.length ? await prisma.siteFile.findMany({ where: { hospitalId, id: { in: ids } }, select: fileSelect }) : [];
  return new Map(rows.map((row) => [row.id, isPicture(row.mimeType) ? toPicture(row) : { key: keyOf(row.fileKey), name: row.name, fileSize: row.fileSize }]));
}

/** `{ file, name, alt }` */
export async function addFile(hospitalId, file, body) {
  const mime = file && sniffDocument(file.buffer)?.mime;
  if (file && !mime) throw ApiError.badRequest('Choose a PNG or JPG picture, or a PDF');
  if (file && isPicture(mime) && file.buffer.length > MAX_PICTURE_MB * 1024 * 1024) throw ApiError.badRequest(`Choose a picture under ${MAX_PICTURE_MB} MB`);
  if ((await prisma.siteFile.count({ where: { hospitalId } })) >= MAX_FILES) throw ApiError.conflict(`There is room for ${MAX_FILES} files. Delete some first.`, { code: 'LIST_FULL' });
  const details = readDetails(body);
  return keepDocument(siteFiles, hospitalId, file, async (kept) => toFile(await prisma.siteFile.create({ data: { hospitalId, ...details, ...kept }, select: fileSelect })));
}

const readDetails = (body) => ({
  name: readText(body, 'name', 'Name', { maxLength: 150, required: true }),
  alt: readText(body, 'alt', 'What is on it', { maxLength: 200 }),
});

async function findFile(hospitalId, id) {
  const file = await prisma.siteFile.findFirst({ where: { id, hospitalId }, select: fileSelect });
  if (!file) throw ApiError.notFound('This file is no longer here');
  return file;
}

export async function saveFile(hospitalId, id, body) {
  await findFile(hospitalId, id);
  return toFile(await prisma.siteFile.update({ where: { id }, data: readDetails(body), select: fileSelect }));
}

/** Not while a page or a piece of news shows it: there would be a hole. */
export async function removeFile(hospitalId, id) {
  const { fileKey } = await findFile(hospitalId, id);
  const [pages, post] = await Promise.all([
    prisma.sitePage.findMany({ where: { hospitalId }, select: { title: true, sections: true, live: true } }),
    prisma.sitePost.findFirst({ where: { hospitalId, pictureId: id }, select: { title: true } }),
  ]);
  const page = pages.find(({ sections, live }) => filesOf([...sections, ...(live?.sections ?? [])]).includes(id));
  if (page ?? post) throw ApiError.conflict(`“${(page ?? post).title}” shows this. Take it out there first.`, { code: 'FILE_IN_USE' });
  await prisma.siteFile.delete({ where: { id } });
  await siteFiles.remove(fileKey);
}

/** Where the file with this name is, for sending it. */
export async function openFile(hospitalId, key) {
  const file = await prisma.siteFile.findFirst({ where: { hospitalId, fileKey: `${hospitalId}/${key}` }, select: { fileKey: true, mimeType: true, name: true } });
  if (!file) throw ApiError.notFound('There is no such file');
  return { path: siteFiles.pathOf(file.fileKey), mimeType: file.mimeType, fileName: file.name };
}
