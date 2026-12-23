import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { betweenDays, isDay, localDay } from '../../utils/localTime.js';
import { isId, readFlag, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { MAX_STUDIES } from './imagingOrder.service.js';
import { MAX_TESTS } from './labOrder.service.js';

/**
 * Check-up packages: laboratory tests, examinations and services at one price for all of
 * them. Selling one is packageSale.service.js. A short list, so it isn't paged. Prices are
 * before tax.
 */

const MAX_SERVICES = 30; // as many as a bill takes

const thing = { select: { id: true, name: true, price: true, isActive: true } };
const packageSelect = {
  id: true,
  name: true,
  price: true,
  note: true,
  isActive: true,
  updatedAt: true,
  parts: { select: { quantity: true, test: thing, study: thing, service: thing }, orderBy: { id: 'asc' } },
};

/** What each part is on a bill. */
const toPart = ({ test, study, service, quantity }) => {
  const { price, ...item } = test ?? study ?? service;
  return { kind: test ? 'LAB' : study ? 'IMAGING' : 'SERVICE', ...item, price: Number(price), quantity };
};

/**
 * With what its parts cost singly (`partsTotal`) and what the patient saves today. While
 * something in it is no longer in use (`notInUse`), it can't be sold.
 */
function toPackage({ parts: rows, price: raw, ...item }) {
  const price = Number(raw);
  const parts = rows.map(toPart);
  const partsTotal = parts.reduce((sum, part) => sum + toPaisa(part.price) * part.quantity, 0);
  const notInUse = parts.filter((part) => !part.isActive).map((part) => part.name);
  return { ...item, price, parts, partsTotal: toRupees(partsTotal), saves: toRupees(Math.max(0, partsTotal - toPaisa(price))), notInUse, canSell: item.isActive && !notInUse.length };
}

/** All of them, with how many were sold (and not given back) in a period: this month, unless days are given. */
export async function listPackages(hospitalId, query) {
  const month = localDay().slice(0, 8);
  const to = isDay(query.to) ? query.to : localDay();
  const from = isDay(query.from) && query.from <= to ? query.from : `${month}01`;
  const [packages, sales] = await Promise.all([
    prisma.checkupPackage.findMany({ where: { hospitalId }, select: packageSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] }),
    prisma.packageSale.groupBy({ by: ['packageId'], where: { hospitalId, createdAt: betweenDays(from, to), bill: { refund: null } }, _count: { _all: true } }),
  ]);
  const sold = new Map(sales.map((row) => [row.packageId, row._count._all]));
  return packages.map((item) => ({ ...toPackage(item), sold: sold.get(item.id) ?? 0 }));
}

export async function findPackage(hospitalId, id) {
  const found = await prisma.checkupPackage.findFirst({ where: { id, hospitalId }, select: packageSelect });
  if (!found) throw ApiError.notFound('Package not found');
  return toPackage(found);
}

/** Ids of one kind, each once and each the hospital's own. Something no longer in use can stay (`kept`), but not come in. */
async function readIds(raw, { table, hospitalId, max, many, kept }) {
  const ids = raw ?? [];
  if (!Array.isArray(ids) || !ids.every(isId)) throw ApiError.badRequest(`Choose the ${many} from the list`);
  if (new Set(ids).size !== ids.length) throw ApiError.badRequest(`One of the ${many} is in it twice`);
  if (ids.length > max) throw ApiError.badRequest(`A package can have at most ${max} ${many}`);
  if (!ids.length) return ids;
  const found = await prisma[table].findMany({ where: { id: { in: ids }, hospitalId }, select: { id: true, name: true, isActive: true } });
  if (found.length !== ids.length) throw ApiError.badRequest(`Choose the ${many} from the list`);
  const off = found.find((item) => !item.isActive && !kept.includes(item.id));
  if (off) throw ApiError.badRequest(`${off.name} is no longer in use`);
  return ids;
}

async function readPackage(hospitalId, body, before) {
  const name = readText(body, 'name', 'The name', { maxLength: 120, required: true });
  const price = readPrice(body.price, 'The price');
  const note = readText(body, 'note', 'The note for the patient', { maxLength: 500 });
  const services = body.services ?? [];
  if (!Array.isArray(services)) throw ApiError.badRequest('Choose the services from the list');
  const quantities = services.map((item) => readWholeNumber(item?.quantity ?? 1, 'Quantity', { min: 1, max: 1000 }));
  const kept = (kind) => before?.parts.filter((part) => part.kind === kind).map((part) => part.id) ?? [];
  const [testIds, studyIds, serviceIds] = await Promise.all([
    readIds(body.testIds, { table: 'labTest', hospitalId, max: MAX_TESTS, many: 'tests', kept: kept('LAB') }),
    readIds(body.studyIds, { table: 'imagingStudy', hospitalId, max: MAX_STUDIES, many: 'examinations', kept: kept('IMAGING') }),
    readIds(services.map((item) => item?.serviceId), { table: 'service', hospitalId, max: MAX_SERVICES, many: 'services', kept: kept('SERVICE') }),
  ]);
  const parts = [...testIds.map((testId) => ({ testId })), ...studyIds.map((studyId) => ({ studyId })), ...serviceIds.map((serviceId, index) => ({ serviceId, quantity: quantities[index] }))];
  if (!parts.length) throw ApiError.badRequest('Put at least one test, examination or service into the package');

  const taken = await prisma.checkupPackage.findFirst({
    where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(before ? { id: { not: before.id } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('There is already a package with this name');
  return { data: { name, price, note }, parts };
}

export async function createPackage(hospitalId, body) {
  const { data, parts } = await readPackage(hospitalId, body);
  return toPackage(await prisma.checkupPackage.create({ data: { ...data, hospitalId, parts: { create: parts } }, select: packageSelect }));
}

/** Change a package with everything in it, or only `isActive`. What was sold stays as it was. */
export async function changePackage(hospitalId, id, body) {
  const before = await findPackage(hospitalId, id);
  if (body.name === undefined) {
    return toPackage(await prisma.checkupPackage.update({ where: { id }, data: { isActive: readFlag(body.isActive, 'isActive') }, select: packageSelect }));
  }
  const { data, parts } = await readPackage(hospitalId, body, before);
  await prisma.$transaction(async (tx) => {
    // First, so that two people saving take turns. It also sets `updatedAt`, which a sale compares.
    await tx.checkupPackage.update({ where: { id }, data });
    await tx.packagePart.deleteMany({ where: { packageId: id } });
    await tx.packagePart.createMany({ data: parts.map((part) => ({ ...part, packageId: id })) });
  });
  return findPackage(hospitalId, id);
}
