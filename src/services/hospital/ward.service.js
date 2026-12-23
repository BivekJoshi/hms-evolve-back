import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { readFlag, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { bedState, OPEN_TASK } from './cleaning.service.js';

/**
 * Wards and their beds, with who is in them. A short list, so it isn't paged, and
 * every change answers with all of it. A ward's price applies to patients who get
 * a bed from then on; those already here keep the price they came in at.
 */

const MAX_BEDS = 200; // in one ward

export async function listWards(user) {
  const wards = await prisma.ward.findMany({
    where: { hospitalId: user.hospitalId },
    select: {
      id: true,
      name: true,
      dailyPrice: true,
      deposit: true,
      isActive: true,
      beds: {
        select: {
          id: true,
          name: true,
          isActive: true,
          cleaningTasks: { where: OPEN_TASK, select: { status: true }, take: 1 },
          stays: {
            where: { endedAt: null },
            select: { admission: { select: { id: true, readyAt: true, homeOn: true, patient: { select: { name: true, gender: true } } } } },
          },
        },
        orderBy: { id: 'asc' },
      },
    },
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });
  return wards.map((ward) => ({
    ...ward,
    dailyPrice: Number(ward.dailyPrice),
    deposit: Number(ward.deposit),
    beds: ward.beds.map(({ stays: [stay], cleaningTasks: [cleaning], ...bed }) => ({
      ...bed,
      cleaning: bedState(cleaning),
      patient: stay
        ? { admissionId: stay.admission.id, name: stay.admission.patient.name, gender: stay.admission.patient.gender, isReady: Boolean(stay.admission.readyAt), homeOn: fromDateColumn(stay.admission.homeOn) }
        : null,
    })),
  }));
}

async function readName(hospitalId, body, exceptId) {
  const name = readText(body, 'name', 'Ward name', { maxLength: 120, required: true });
  const taken = await prisma.ward.findFirst({
    where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('There is already a ward with this name');
  return name;
}

const readBedCount = (value) => readWholeNumber(value, 'The number of beds', { min: 1, max: MAX_BEDS });

/** The next free numbers: after beds 1, 2 and A-3, two more are 3 and 4. */
function newBeds(taken, count) {
  const names = new Set(taken.map((name) => name.toLowerCase()));
  const beds = [];
  for (let number = 1; beds.length < count; number += 1) {
    if (!names.has(String(number))) beds.push({ name: String(number) });
  }
  return beds;
}

export async function createWard(user, body) {
  const data = {
    name: await readName(user.hospitalId, body),
    dailyPrice: readPrice(body.dailyPrice, 'The price per day'),
    deposit: readPrice(body.deposit || 0, 'The deposit'),
  };
  await prisma.ward.create({ data: { ...data, hospitalId: user.hospitalId, beds: { create: newBeds([], readBedCount(body.bedCount)) } } });
  return listWards(user);
}

async function findWard(user, wardId) {
  const ward = await prisma.ward.findFirst({ where: { id: wardId, hospitalId: user.hospitalId }, select: { id: true, beds: { select: { name: true } } } });
  if (!ward) throw ApiError.notFound('Ward not found');
  return ward;
}

/**
 * Turn a ward or a bed off, if nobody is in it. Locking its beds first makes this
 * and a desk giving one of them out take turns.
 */
async function switchOff(beds, write) {
  await prisma.$transaction(async (tx) => {
    const ids = (await tx.bed.findMany({ where: beds, select: { id: true }, orderBy: { id: 'asc' } })).map((bed) => bed.id);
    await tx.$queryRaw`SELECT id FROM beds WHERE id = ANY(${ids}) ORDER BY id FOR NO KEY UPDATE`;
    if (await tx.bedStay.count({ where: { bedId: { in: ids }, endedAt: null } })) {
      throw ApiError.conflict('There is a patient here. Move them to another bed first.', { code: 'BED_TAKEN' });
    }
    await write(tx);
  });
}

export async function updateWard(user, wardId, body) {
  await findWard(user, wardId);
  const data = {};
  if (body.name !== undefined) data.name = await readName(user.hospitalId, body, wardId);
  if (body.dailyPrice !== undefined) data.dailyPrice = readPrice(body.dailyPrice, 'The price per day');
  if (body.deposit !== undefined) data.deposit = readPrice(body.deposit || 0, 'The deposit');
  if (body.isActive !== undefined) data.isActive = readFlag(body.isActive, 'isActive');

  const write = (db) => db.ward.update({ where: { id: wardId }, data });
  await (data.isActive === false ? switchOff({ wardId }, write) : write(prisma));
  return listWards(user);
}

export async function addBeds(user, wardId, body) {
  const ward = await findWard(user, wardId);
  const count = readBedCount(body.count);
  if (ward.beds.length + count > MAX_BEDS) throw ApiError.badRequest(`A ward can have at most ${MAX_BEDS} beds`);
  const beds = newBeds(ward.beds.map((bed) => bed.name), count);
  await prisma.bed.createMany({ data: beds.map((bed) => ({ ...bed, wardId })), skipDuplicates: true });
  return listWards(user);
}

/** Rename a bed, or turn it on or off. */
export async function updateBed(user, bedId, body) {
  const bed = await prisma.bed.findFirst({ where: { id: bedId, ward: { hospitalId: user.hospitalId } }, select: { id: true, wardId: true } });
  if (!bed) throw ApiError.notFound('Bed not found');

  const data = {};
  if (body.name !== undefined) {
    data.name = readText(body, 'name', 'The bed', { maxLength: 30, required: true });
    const taken = await prisma.bed.findFirst({
      where: { wardId: bed.wardId, id: { not: bedId }, name: { equals: data.name, mode: 'insensitive' } },
      select: { id: true },
    });
    if (taken) throw ApiError.conflict('This ward already has a bed with this name');
  }
  if (body.isActive !== undefined) data.isActive = readFlag(body.isActive, 'isActive');

  const write = (db) => db.bed.update({ where: { id: bedId }, data });
  await (data.isActive === false ? switchOff({ id: bedId }, write) : write(prisma));
  return listWards(user);
}
