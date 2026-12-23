import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { COMPONENT_NAMES } from '../../utils/bloodMatch.js';
import { readFlag, readPrice, readText } from '../../utils/readBody.js';

/** What the hospital charges for besides consultations. A short list, so it isn't paged. Prices are before tax. */

const serviceSelect = { id: true, name: true, price: true, isActive: true };

const toService = (service) => ({ ...service, price: Number(service.price) });

export async function listServices(hospitalId, { activeOnly = false } = {}) {
  const services = await prisma.service.findMany({
    where: { hospitalId, ...(activeOnly ? { isActive: true } : {}) },
    select: serviceSelect,
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });
  return services.map(toService);
}

export const SERVICE_FIELDS = {
  name: (body) => readText(body, 'name', 'Service name', { maxLength: 160, required: true }),
  price: (body) => readPrice(body.price, 'Price'),
};

async function readName(hospitalId, body, exceptId) {
  const name = SERVICE_FIELDS.name(body);
  const taken = await prisma.service.findFirst({
    where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('This service is already on the price list');
  return name;
}

export async function createService(hospitalId, body) {
  const data = { hospitalId, price: SERVICE_FIELDS.price(body), name: await readName(hospitalId, body) };
  return toService(await prisma.service.create({ data, select: serviceSelect }));
}

export async function updateService(hospitalId, serviceId, body) {
  const service = await prisma.service.findFirst({ where: { id: serviceId, hospitalId }, select: { id: true } });
  if (!service) throw ApiError.notFound('Service not found');

  const data = {};
  if (body.name !== undefined) data.name = await readName(hospitalId, body, serviceId);
  if (body.price !== undefined) data.price = SERVICE_FIELDS.price(body);
  if (body.isActive !== undefined) data.isActive = readFlag(body.isActive, 'isActive');
  if (data.isActive === false) {
    const blood = await prisma.bloodComponentSetting.findFirst({ where: { hospitalId, serviceId }, select: { component: true } });
    if (blood) throw ApiError.conflict(`The blood bank charges ${COMPONENT_NAMES[blood.component]} with this. Choose another price in the blood bank settings first.`, { code: 'IN_USE' });
  }
  return toService(await prisma.service.update({ where: { id: serviceId }, data, select: serviceSelect }));
}
