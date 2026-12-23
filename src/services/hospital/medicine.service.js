import { MedicineForm, SaleRule } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readFields, readFlag, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';

/** The hospital's medicine list. How many there are is stock.service.js. */

const HISTORY_LENGTH = 50;

export const medicineSelect = {
  id: true,
  name: true,
  strength: true,
  form: true,
  price: true,
  pricePrinted: true,
  saleRule: true,
  lowStockAt: true,
  contains: true,
  isHighAlert: true,
  isTimeCritical: true,
  isActive: true,
};

const toMedicine = (medicine, available = 0) => ({ ...medicine, price: Number(medicine.price), available });

/** "Paracetamol 500 mg" */
export const fullName = ({ name, strength }) => [name, strength].filter(Boolean).join(' ');

/** Batches that may still be given out: their last day is today or later. */
export const notExpired = () => ({ expiresOn: { gte: toDateColumn(localDay()) } });

/** Medicines with how many can be given out now: not what has expired or is put aside. */
export async function withAvailable(medicines) {
  const sums = await prisma.stockBatch.groupBy({
    by: ['medicineId'],
    where: { medicineId: { in: medicines.map((medicine) => medicine.id) }, ...notExpired() },
    _sum: { quantity: true, held: true },
  });
  const available = new Map(sums.map((row) => [row.medicineId, row._sum.quantity - row._sum.held]));
  return medicines.map((medicine) => toMedicine(medicine, available.get(medicine.id)));
}

/**
 * `active=true` leaves out medicines that were turned off, for choosing one;
 * `ids=3,7` reads exactly those, for a counter whose prices or stock got old.
 */
export async function listMedicines(hospitalId, query) {
  const search = query.search?.toString().trim();
  const ids = query.ids?.toString().split(',').map(Number).filter(isId);
  const where = {
    hospitalId,
    ...(ids ? { id: { in: ids } } : {}),
    ...(query.active === 'true' ? { isActive: true } : {}),
    // Every word must match somewhere: "para 500" finds Paracetamol 500 mg.
    ...(search
      ? {
          AND: search.split(/\s+/).map((word) => ({
            OR: [{ name: { contains: word, mode: 'insensitive' } }, { strength: { contains: word, mode: 'insensitive' } }],
          })),
        }
      : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.medicine.count({ where }),
    find: (range) =>
      prisma.medicine.findMany({ where, ...range, select: medicineSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { strength: 'asc' }, { id: 'asc' }] }),
  });
  return { ...page, rows: await withAvailable(page.rows) };
}

export async function findMedicine(hospitalId, id) {
  const medicine = await prisma.medicine.findFirst({ where: { id, hospitalId }, select: medicineSelect });
  if (!medicine) throw ApiError.notFound('Medicine not found');
  return medicine;
}

/** A medicine with its batches, soonest to expire first, and the latest stock changes. */
export async function getMedicine(hospitalId, id) {
  const [medicine] = await withAvailable([await findMedicine(hospitalId, id)]);
  const today = localDay();
  const [batches, movements] = await Promise.all([
    prisma.stockBatch.findMany({
      where: { medicineId: id, quantity: { gt: 0 } },
      select: { id: true, batchNo: true, expiresOn: true, quantity: true, held: true, unitCost: true },
      orderBy: [{ expiresOn: 'asc' }, { id: 'asc' }],
    }),
    prisma.stockMovement.findMany({
      where: { batch: { medicineId: id } },
      select: {
        id: true,
        change: true,
        quantity: true,
        balance: true,
        reason: true,
        createdAt: true,
        batch: { select: { batchNo: true } },
        createdBy: { select: { name: true } },
        writeOff: { select: { kind: true } },
      },
      orderBy: { id: 'desc' },
      take: HISTORY_LENGTH,
    }),
  ]);
  return {
    ...medicine,
    batches: batches.map((batch) => {
      const expiresOn = fromDateColumn(batch.expiresOn);
      return { ...batch, expiresOn, isExpired: expiresOn < today, unitCost: batch.unitCost && Number(batch.unitCost) };
    }),
    movements: movements.map(({ batch, createdBy, writeOff, ...movement }) => ({ ...movement, kind: writeOff?.kind ?? null, batchNo: batch.batchNo, createdBy: createdBy.name })),
  };
}

export const MEDICINE_FIELDS = {
  name: (body) => readText(body, 'name', 'Medicine name', { maxLength: 200, required: true }),
  strength: (body) => readText(body, 'strength', 'Strength', { maxLength: 60 }) ?? '',
  form: (body) => readChoice(body.form, Object.values(MedicineForm), 'Choose the form, such as tablet or syrup'),
  price: (body) => readPrice(body.price, 'Price'),
  pricePrinted: (body) => readFlag(body.pricePrinted, 'pricePrinted'),
  saleRule: (body) => readChoice(body.saleRule, Object.values(SaleRule), 'Choose who may buy it'),
  lowStockAt: (body) => readWholeNumber(body.lowStockAt, 'Low stock level', { min: 0, max: 1_000_000 }),
  contains: (body) => readText(body, 'contains', 'What it contains', { maxLength: 255 }),
  isHighAlert: (body) => readFlag(body.isHighAlert, 'isHighAlert'),
  isTimeCritical: (body) => readFlag(body.isTimeCritical, 'isTimeCritical'),
  isActive: (body) => readFlag(body.isActive, 'isActive'),
};

async function assertNew(hospitalId, { name, strength, form }, exceptId) {
  const same = await prisma.medicine.findFirst({
    where: {
      hospitalId,
      form,
      name: { equals: name, mode: 'insensitive' },
      strength: { equals: strength, mode: 'insensitive' },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { id: true },
  });
  if (same) throw ApiError.conflict(`${fullName({ name, strength })} is already on the list in this form`);
}

/** What a new medicine is when nobody says otherwise. */
export const NEW_MEDICINE = { pricePrinted: false, saleRule: 'PRESCRIPTION', lowStockAt: 0, isHighAlert: false, isTimeCritical: false, isActive: true };

export async function createMedicine(hospitalId, body) {
  const data = readFields(MEDICINE_FIELDS, { ...NEW_MEDICINE, ...body });
  await assertNew(hospitalId, data);
  return toMedicine(await prisma.medicine.create({ data: { ...data, hospitalId }, select: medicineSelect }));
}

/** Fields left out stay as they are. A new price applies from the next sale on. */
export async function updateMedicine(hospitalId, id, body) {
  const medicine = await findMedicine(hospitalId, id);
  const data = Object.fromEntries(
    Object.entries(MEDICINE_FIELDS).filter(([field]) => body[field] !== undefined).map(([field, read]) => [field, read(body)]),
  );
  await assertNew(hospitalId, { ...medicine, ...data }, id);
  await prisma.medicine.update({ where: { id }, data });
  return getMedicine(hospitalId, id);
}
