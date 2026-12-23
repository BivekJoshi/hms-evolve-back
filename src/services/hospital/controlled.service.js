import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { betweenDays, isDay, localDay } from '../../utils/localTime.js';
import { readFlag } from '../../utils/readBody.js';
import { findMedicine, medicineSelect } from './medicine.service.js';
import { askWitness, listColleagues } from './witness.service.js';

/**
 * Controlled medicines, such as morphine. They are given out here only if the
 * hospital's admin allows it. Every change of their stock is a line in the register
 * (stock.service.js writes it), which can't be altered, and once they are given out
 * here, two people stand behind every change but a delivery.
 */

export const WITNESS_ROLES = ['ADMIN', 'DOCTOR', 'NURSE', 'PHARMACIST'];
const MAX_LINES = 1000;

export async function givesControlled(hospitalId) {
  return (await prisma.hospital.findUnique({ where: { id: hospitalId }, select: { givesControlled: true } })).givesControlled;
}

/** Whether they are given out here, and which ones the hospital has. */
export async function listControlled(hospitalId) {
  const [isOn, medicines, sums] = await Promise.all([
    givesControlled(hospitalId),
    prisma.medicine.findMany({ where: { hospitalId, saleRule: 'CONTROLLED' }, select: medicineSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { strength: 'asc' }, { id: 'asc' }], take: 200 }),
    prisma.stockBatch.groupBy({ by: ['medicineId'], where: { hospitalId, medicine: { saleRule: 'CONTROLLED' } }, _sum: { quantity: true } }),
  ]);
  const onShelf = new Map(sums.map((row) => [row.medicineId, row._sum.quantity]));
  return { givesControlled: isOn, medicines: medicines.map(({ price, ...medicine }) => ({ ...medicine, price: Number(price), onShelf: onShelf.get(medicine.id) ?? 0 })) };
}

export async function allowControlled(hospitalId, body) {
  await prisma.hospital.update({ where: { id: hospitalId }, data: { givesControlled: readFlag(body.givesControlled, 'givesControlled') } });
  return listControlled(hospitalId);
}

/** Who can stand by: anyone but the person doing it who works with medicines. */
export const listWitnesses = (user) => listColleagues(user, WITNESS_ROLES);

/**
 * The witness of a change of these medicines, who typed their own password
 * (`witnessId`, `witnessPassword`). Null when none of them is controlled, or when
 * the hospital doesn't give them out here. Ask before the transaction: it is slow.
 */
export async function needWitness(user, medicineIds, body) {
  const { hospitalId } = user;
  if (!(await prisma.medicine.count({ where: { hospitalId, id: { in: medicineIds }, saleRule: 'CONTROLLED' } })) || !(await givesControlled(hospitalId))) return null;
  return askWitness(user, body, { roles: WITNESS_ROLES, missing: 'A colleague has to witness this with their own password' });
}

/**
 * Whether a medicine is controlled; if so, its row is locked until the transaction
 * ends, so that each line of the register continues the one before it. Always
 * before its batches, and several medicines in the order of their ids.
 */
export async function lockIfControlled(tx, medicineId) {
  const rows = await tx.$queryRaw`SELECT id FROM medicines WHERE id = ${medicineId} AND sale_rule = 'CONTROLLED' FOR NO KEY UPDATE`;
  return rows.length > 0;
}

/** The line for a movement that was just written. */
export async function writeInRegister(tx, user, medicineId, movementId, { patientId = null, prescribedById = null, receiverName = null, receiverIdNo = null, witnessId = null }) {
  const { _sum } = await tx.stockBatch.aggregate({ where: { medicineId }, _sum: { quantity: true } });
  await tx.controlledEntry.create({
    data: { hospitalId: user.hospitalId, medicineId, movementId, balance: _sum.quantity ?? 0, patientId, prescribedById, receiverName, receiverIdNo, witnessId, recordedById: user.id },
  });
}

/** Of these medicines the controlled ones, locked as by lockIfControlled(), with how many there are of each: `Map(id → quantity)`. */
export async function lockControlled(tx, medicineIds) {
  const rows = await tx.$queryRaw`SELECT id FROM medicines WHERE id = ANY(${[...new Set(medicineIds)]}::int[]) AND sale_rule = 'CONTROLLED' ORDER BY id FOR NO KEY UPDATE`;
  const ids = rows.map((row) => row.id);
  const sums = await tx.stockBatch.groupBy({ by: ['medicineId'], where: { medicineId: { in: ids } }, _sum: { quantity: true } });
  const there = new Map(sums.map((row) => [row.medicineId, row._sum.quantity ?? 0]));
  return new Map(ids.map((id) => [id, there.get(id) ?? 0]));
}

/** The lines for many movements that brought something in. `controlled` is what lockControlled() gave before them, and is counted on. */
export async function writeManyInRegister(tx, user, controlled, movements) {
  const lines = movements.filter(({ medicineId }) => controlled.has(medicineId)).map(({ id, medicineId, quantity }) => {
    const balance = controlled.get(medicineId) + quantity;
    controlled.set(medicineId, balance);
    return { hospitalId: user.hospitalId, medicineId, movementId: id, balance, recordedById: user.id };
  });
  if (lines.length) await tx.controlledEntry.createMany({ data: lines });
}

/** One medicine's register for a period: this month unless days are given. Oldest first, as on paper. */
export async function readRegister(hospitalId, medicineId, query) {
  const medicine = await findMedicine(hospitalId, medicineId);
  const today = localDay();
  const to = isDay(query.to) ? query.to : today;
  const from = isDay(query.from) && query.from <= to ? query.from : `${to.slice(0, 8)}01`;
  const { gte, lt } = betweenDays(from, to);
  const name = { select: { name: true } };
  const [rows, before, next, shelf, hospital] = await Promise.all([
    prisma.controlledEntry.findMany({
      where: { medicineId, createdAt: { gte, lt } },
      select: {
        id: true, balance: true, createdAt: true, receiverName: true, receiverIdNo: true,
        patient: { select: { id: true, patientNo: true, name: true } }, prescribedBy: name, witness: name, recordedBy: name,
        movement: { select: { change: true, quantity: true, reason: true, batch: { select: { batchNo: true } } } },
      },
      orderBy: { id: 'asc' },
      take: MAX_LINES + 1,
    }),
    prisma.controlledEntry.findFirst({ where: { medicineId, createdAt: { lt: gte } }, select: { balance: true }, orderBy: { id: 'desc' } }),
    prisma.controlledEntry.findFirst({ where: { medicineId, createdAt: { gte } }, select: { balance: true, movement: { select: { quantity: true } } }, orderBy: { id: 'asc' } }),
    prisma.stockBatch.aggregate({ where: { medicineId }, _sum: { quantity: true } }),
    prisma.hospital.findUnique({ where: { id: hospitalId }, select: { name: true } }),
  ]);
  const onShelf = shelf._sum.quantity ?? 0;
  return {
    medicine: { id: medicine.id, name: medicine.name, strength: medicine.strength, form: medicine.form, saleRule: medicine.saleRule },
    hospital: hospital.name,
    from,
    to,
    // Stock from before the register was begun shows up as what the first line started from.
    opening: before?.balance ?? (next ? next.balance - next.movement.quantity : onShelf),
    onShelf,
    isCut: rows.length > MAX_LINES,
    entries: rows.slice(0, MAX_LINES).map(({ movement: { batch, ...movement }, prescribedBy, witness, recordedBy, ...entry }) => ({
      ...entry, ...movement, batchNo: batch.batchNo, prescribedBy: prescribedBy?.name ?? null, witness: witness?.name ?? null, recordedBy: recordedBy.name,
    })),
  };
}
