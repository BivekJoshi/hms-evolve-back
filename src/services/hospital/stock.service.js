import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { readDay, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { findMedicine, fullName, getMedicine, medicineSelect, withAvailable } from './medicine.service.js';

/**
 * Stock, batch by batch. Every change goes through move(), which writes the new
 * quantity and the record explaining it together; the database refuses one
 * without the other, and refuses less than nothing on the shelf.
 */

const EXPIRING_DAYS = 90;
const ALERT_LENGTH = 100;
const MAX_QUANTITY = 1_000_000;

/** Change a batch the transaction has locked. */
async function move(tx, user, batch, { change, quantity, reason = null, requestKey = null }) {
  const balance = batch.quantity + quantity;
  await tx.stockBatch.update({ where: { id: batch.id }, data: { quantity: balance } });
  await tx.stockMovement.create({
    data: { hospitalId: user.hospitalId, batchId: batch.id, change, quantity, balance, reason, requestKey, createdById: user.id },
  });
}

/** A delivery. `requestKey` makes the same one sent twice count once. */
export async function receiveStock(user, body) {
  const medicine = await findMedicine(user.hospitalId, Number(body.medicineId) || 0);
  const batchNo = readText(body, 'batchNo', 'Batch number', { maxLength: 60, required: true });
  const expiresOn = readDay(body.expiresOn, 'The expiry date');
  if (expiresOn < localDay()) throw ApiError.badRequest('This batch has already expired');
  const quantity = readWholeNumber(body.quantity, 'Quantity', { min: 1, max: MAX_QUANTITY });
  const unitCost = body.unitCost === undefined || body.unitCost === null || body.unitCost === '' ? null : readPrice(body.unitCost, 'Cost');
  const requestKey = readText(body, 'requestKey', 'The delivery key', { maxLength: 64, required: true });

  const alreadyReceived = () =>
    prisma.stockMovement.findUnique({ where: { hospitalId_requestKey: { hospitalId: user.hospitalId, requestKey } }, select: { id: true } });
  if (!(await alreadyReceived())) {
    const key = { medicineId: medicine.id, batchNo, expiresOn: toDateColumn(expiresOn) };
    try {
      await prisma.$transaction(async (tx) => {
        // More of a batch that is already here adds to it.
        const { id } = await tx.stockBatch.upsert({
          where: { medicineId_batchNo_expiresOn: key },
          create: { ...key, hospitalId: user.hospitalId, quantity: 0, unitCost },
          update: unitCost === null ? {} : { unitCost },
          select: { id: true },
        });
        const [batch] = await tx.$queryRaw`SELECT id, quantity FROM stock_batches WHERE id = ${id} FOR UPDATE`;
        await move(tx, user, batch, { change: 'RECEIVED', quantity, requestKey });
      });
    } catch (error) {
      if (error.code !== 'P2002' || !(await alreadyReceived())) throw error;
    }
  }
  return getMedicine(user.hospitalId, medicine.id);
}

/** Lock one of this hospital's batches and change it. `decide(batch)` says how. */
async function changeBatch(user, batchId, decide) {
  const medicineId = await prisma.$transaction(async (tx) => {
    const [batch] = await tx.$queryRaw`
      SELECT id, quantity, medicine_id FROM stock_batches WHERE id = ${batchId} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
    if (!batch) throw ApiError.notFound('Batch not found');
    await move(tx, user, batch, decide(batch));
    return batch.medicine_id;
  });
  return getMedicine(user.hospitalId, medicineId);
}

/**
 * The shelf was counted and the number is different. `expected` is the number on
 * the screen: if someone sold from this batch while it was being counted, the
 * count is out of date and has to be done again.
 */
export function correctStock(user, batchId, body) {
  const counted = readWholeNumber(body.counted, 'The count', { min: 0, max: MAX_QUANTITY });
  const expected = readWholeNumber(body.expected, 'The number on the screen', { min: 0, max: MAX_QUANTITY });
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  return changeBatch(user, batchId, (batch) => {
    if (batch.quantity !== expected) {
      throw ApiError.conflict(`This batch changed while you were counting: the system now has ${batch.quantity}. Count again.`, { code: 'STOCK_CHANGED' });
    }
    if (counted === batch.quantity) throw ApiError.badRequest('That is the number already on record');
    return { change: 'CORRECTED', quantity: counted - batch.quantity, reason };
  });
}

/** Damaged, expired or lost. */
export function writeOffStock(user, batchId, body) {
  const quantity = readWholeNumber(body.quantity, 'Quantity', { min: 1, max: MAX_QUANTITY });
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  return changeBatch(user, batchId, (batch) => {
    if (quantity > batch.quantity) throw ApiError.conflict(`Only ${batch.quantity} are left in this batch.`, { code: 'OUT_OF_STOCK' });
    return { change: 'WRITTEN_OFF', quantity: -quantity, reason };
  });
}

/**
 * Take medicines off the shelf: the batch that expires first goes first, and one
 * that has expired never does. `wanted` is `[{ medicine, quantity, ...rest }]`;
 * the answer is one entry per batch used, with `batchId` and the `rest`.
 *
 * Batches are locked in one order (by medicine, then expiry), so two sales of the
 * same medicines can't wait on each other.
 */
export async function takeFromStock(tx, user, wanted) {
  const ids = [...new Set(wanted.map(({ medicine }) => medicine.id))].sort((a, b) => a - b);
  const shelf = new Map();
  for (const id of ids) {
    shelf.set(id, await tx.$queryRaw`
      SELECT id, quantity FROM stock_batches
      WHERE medicine_id = ${id} AND quantity > 0 AND expires_on >= ${localDay()}::date
      ORDER BY expires_on, id FOR UPDATE`);
  }

  const taken = [];
  for (const { medicine, quantity, ...rest } of wanted) {
    const batches = shelf.get(medicine.id);
    const left = batches.reduce((sum, batch) => sum + batch.quantity, 0);
    if (left < quantity) {
      throw ApiError.conflict(left ? `Only ${left} of ${fullName(medicine)} left.` : `${fullName(medicine)} is out of stock.`, { code: 'OUT_OF_STOCK' });
    }
    let missing = quantity;
    for (const batch of batches) {
      const amount = Math.min(missing, batch.quantity);
      if (!amount) continue;
      await move(tx, user, batch, { change: 'GIVEN_OUT', quantity: -amount });
      batch.quantity -= amount;
      missing -= amount;
      taken.push({ ...rest, medicineId: medicine.id, batchId: batch.id, quantity: amount });
    }
  }
  return taken;
}

/** Put returned medicines back in the batches they came from. */
export async function putBack(tx, user, lines, reason) {
  for (const { batchId, quantity } of [...lines].sort((a, b) => a.medicineId - b.medicineId || a.batchId - b.batchId)) {
    const [batch] = await tx.$queryRaw`SELECT id, quantity FROM stock_batches WHERE id = ${batchId} FOR UPDATE`;
    await move(tx, user, batch, { change: 'RETURNED', quantity, reason });
  }
}

/** What needs attention: medicines running low, and batches expired or about to. */
export async function stockAlerts(hospitalId) {
  const soon = toDateColumn(localDay(new Date(Date.now() + EXPIRING_DAYS * 24 * 60 * 60 * 1000)));
  const [lowIds, batches] = await Promise.all([
    prisma.$queryRaw`
      SELECT m.id FROM medicines m
      LEFT JOIN stock_batches b ON b.medicine_id = m.id AND b.expires_on >= ${localDay()}::date
      WHERE m.hospital_id = ${hospitalId} AND m.is_active
      GROUP BY m.id HAVING COALESCE(SUM(b.quantity), 0) <= m.low_stock_at
      ORDER BY m.name, m.id LIMIT ${ALERT_LENGTH}`,
    prisma.stockBatch.findMany({
      where: { hospitalId, quantity: { gt: 0 }, expiresOn: { lte: soon } },
      select: { id: true, batchNo: true, expiresOn: true, quantity: true, medicine: { select: { id: true, name: true, strength: true } } },
      orderBy: [{ expiresOn: 'asc' }, { id: 'asc' }],
      take: ALERT_LENGTH,
    }),
  ]);
  const low = await prisma.medicine.findMany({ where: { id: { in: lowIds.map((row) => row.id) } }, select: medicineSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  const today = localDay();
  return {
    low: await withAvailable(low),
    expiring: batches.map((batch) => {
      const expiresOn = fromDateColumn(batch.expiresOn);
      return { ...batch, expiresOn, isExpired: expiresOn < today };
    }),
  };
}
