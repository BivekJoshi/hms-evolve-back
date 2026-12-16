import { ImagingKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readFlag, readPrice, readText } from '../../utils/readBody.js';

/** The X-rays, ultrasounds and scans a hospital does, and their prices. */

const studySelect = { id: true, name: true, kind: true, price: true, preparation: true, isActive: true };

const toStudy = (study) => ({ ...study, price: Number(study.price) });

export async function listStudies(hospitalId, query) {
  const search = query.search?.toString().trim();
  const where = {
    hospitalId,
    ...(query.active === 'true' ? { isActive: true } : {}),
    ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.imagingStudy.count({ where }),
    find: (range) => prisma.imagingStudy.findMany({ where, ...range, select: studySelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }] }),
  });
  return { ...page, rows: page.rows.map(toStudy) };
}

async function readStudy(hospitalId, body, exceptId) {
  const data = {
    name: readText(body, 'name', 'Name', { maxLength: 160, required: true }),
    kind: readChoice(body.kind, Object.values(ImagingKind), 'Choose what kind of picture it is'),
    price: readPrice(body.price, 'Price'),
    preparation: readText(body, 'preparation', 'What the patient does beforehand', { maxLength: 255 }),
  };
  const taken = await prisma.imagingStudy.findFirst({
    where: { hospitalId, name: { equals: data.name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('There is already an examination with this name');
  return data;
}

export async function createStudy(hospitalId, body) {
  const data = await readStudy(hospitalId, body);
  return toStudy(await prisma.imagingStudy.create({ data: { ...data, hospitalId }, select: studySelect }));
}

/** Change an examination, or only `isActive`. Orders already made keep the name and price they had. */
export async function updateStudy(hospitalId, id, body) {
  const study = await prisma.imagingStudy.findFirst({ where: { id, hospitalId }, select: { id: true } });
  if (!study) throw ApiError.notFound('Examination not found');
  const data = body.name === undefined ? { isActive: readFlag(body.isActive, 'isActive') } : await readStudy(hospitalId, body, id);
  return toStudy(await prisma.imagingStudy.update({ where: { id }, data, select: studySelect }));
}
