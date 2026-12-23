import { SampleType } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readFields, readFlag, readPrice, readText } from '../../utils/readBody.js';

/** The tests a hospital's lab does, what each measures, and what is normal. */

export const MAX_PARTS = 40;
const RANGES = ['men', 'women', 'child'];
const LABELS = { men: 'men', women: 'women', child: 'children' };

export const partSelect = {
  position: true,
  name: true,
  unit: true,
  isText: true,
  normalText: true,
  ...Object.fromEntries(RANGES.flatMap((group) => [[`${group}Low`, true], [`${group}High`, true]])),
  criticalLow: true,
  criticalHigh: true,
  criticalText: true,
};

const testSelect = {
  id: true,
  name: true,
  sample: true,
  price: true,
  isActive: true,
  parts: { select: partSelect, orderBy: { position: 'asc' } },
};

const toTest = ({ parts, ...test }) => ({
  ...test,
  price: Number(test.price),
  parts: parts.map((part) =>
    Object.fromEntries(Object.entries(part).map(([key, value]) => [key, /(Low|High)$/.test(key) && value !== null ? Number(value) : value])),
  ),
});

export async function listLabTests(hospitalId, query) {
  const search = query.search?.toString().trim();
  const where = {
    hospitalId,
    ...(query.active === 'true' ? { isActive: true } : {}),
    ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.labTest.count({ where }),
    find: (range) => prisma.labTest.findMany({ where, ...range, select: testSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }] }),
  });
  return { ...page, rows: page.rows.map(toTest) };
}

function readLimit(raw, label) {
  if (raw === undefined || raw === null || raw === '') return null;
  const value = Number(raw);
  if (typeof raw === 'boolean' || !Number.isFinite(value) || Math.abs(value) > 999_999_999) throw ApiError.badRequest(`${label} must be a number`);
  return Math.round(value * 10_000) / 10_000;
}

export function readPart(raw, index) {
  const part = raw && typeof raw === 'object' ? raw : {};
  const name = readText(part, 'name', `The name of part ${index + 1}`, { maxLength: 120, required: true });
  const isText = part.isText === true;
  const data = { position: index + 1, name, unit: readText(part, 'unit', `The unit of ${name}`, { maxLength: 30 }) ?? '', isText };
  if (isText) {
    return {
      ...data,
      normalText: readText(part, 'normalText', `The usual answer of ${name}`, { maxLength: 120 }),
      criticalText: readText(part, 'criticalText', `The critical answers of ${name}`, { maxLength: 120 }),
    };
  }

  for (const group of RANGES) {
    const low = readLimit(part[`${group}Low`], `The range of ${name} for ${LABELS[group]}`);
    const high = readLimit(part[`${group}High`], `The range of ${name} for ${LABELS[group]}`);
    if (low !== null && high !== null && low > high) throw ApiError.badRequest(`The range of ${name} for ${LABELS[group]} is the wrong way round`);
    data[`${group}Low`] = low;
    data[`${group}High`] = high;
  }
  data.criticalLow = readLimit(part.criticalLow, `The critical limit of ${name}`);
  data.criticalHigh = readLimit(part.criticalHigh, `The critical limit of ${name}`);
  if (data.criticalLow !== null && data.criticalHigh !== null && data.criticalLow >= data.criticalHigh) throw ApiError.badRequest(`The critical limits of ${name} are the wrong way round`);
  return data;
}

export const TEST_FIELDS = {
  name: (body) => readText(body, 'name', 'Test name', { maxLength: 160, required: true }),
  sample: (body) => readChoice(body.sample, Object.values(SampleType), 'Choose the sample it needs'),
  price: (body) => readPrice(body.price, 'Price'),
};

async function readTest(hospitalId, body, exceptId) {
  const { name, sample, price } = readFields(TEST_FIELDS, body);
  if (!Array.isArray(body.parts) || !body.parts.length) throw ApiError.badRequest('Say what the test measures: at least one part');
  if (body.parts.length > MAX_PARTS) throw ApiError.badRequest(`A test can have at most ${MAX_PARTS} parts`);
  const parts = body.parts.map(readPart);

  const taken = await prisma.labTest.findFirst({
    where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('There is already a test with this name');
  return { data: { name, sample, price }, parts };
}

export async function createLabTest(hospitalId, body) {
  const { data, parts } = await readTest(hospitalId, body);
  return toTest(await prisma.labTest.create({ data: { ...data, hospitalId, parts: { create: parts } }, select: testSelect }));
}

async function findTest(hospitalId, id) {
  const test = await prisma.labTest.findFirst({ where: { id, hospitalId }, select: { id: true } });
  if (!test) throw ApiError.notFound('Test not found');
}

/** Save the test and all its parts together. Reports already made keep the ranges they were judged by. */
export async function updateLabTest(hospitalId, id, body) {
  await findTest(hospitalId, id);
  const { data, parts } = await readTest(hospitalId, body, id);
  return toTest(
    await prisma.$transaction(async (tx) => {
      await tx.labTestPart.deleteMany({ where: { testId: id } });
      return tx.labTest.update({ where: { id }, data: { ...data, parts: { create: parts } }, select: testSelect });
    }),
  );
}

/** Stop or start offering a test. Orders already made are not affected. */
export async function setLabTestActive(hospitalId, id, body) {
  await findTest(hospitalId, id);
  return toTest(await prisma.labTest.update({ where: { id }, data: { isActive: readFlag(body.isActive, 'isActive') }, select: testSelect }));
}
