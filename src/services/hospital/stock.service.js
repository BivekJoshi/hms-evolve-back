import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { inPortions } from '../../utils/inPortions.js';
import { readDay, readFields, readId, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { lockControlled, lockIfControlled, needWitness, writeInRegister, writeManyInRegister } from './controlled.service.js';
import { findMedicine, fullName, getMedicine, medicineSelect, withAvailable } from './medicine.service.js';
import { lineCost } from './purchase.service.js';

/**
 * Stock, batch by batch. Every change goes through move(), which writes the new
 * quantity and the record explaining it together; the database refuses one
 * without the other, and refuses less than nothing on the shelf.
 */

const EXPIRING_DAYS = 90;
const ALERT_LENGTH = 100;
const MAX_QUANTITY = 1_000_000;

/** A batch as it is now, locked until the transaction ends. */
async function lockBatch(tx, id) {
  const [batch] = await tx.$queryRaw`SELECT id, quantity, held, medicine_id, value, unit_cost FROM stock_batches WHERE id = ${id} FOR UPDATE`;
  return batch;
}

/** One of this hospital's batches, locked, with whether its medicine is controlled. */
export async function lockOwnBatch(tx, user, id) {
  const found = await tx.stockBatch.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { medicineId: true } });
  if (!found) throw ApiError.notFound('Batch not found');
  const isControlled = await lockIfControlled(tx, found.medicineId);
  return { ...(await lockBatch(tx, id)), isControlled };
}

/** What `quantity` of a batch cost. The last ones take what is left, so a batch that is empty is worth nothing. */
function costOf(batch, quantity) {
  if (quantity === batch.quantity) return Number(batch.value);
  if (!batch.quantity) return toRupees(toPaisa(batch.unit_cost ?? 0) * quantity);
  return toRupees(Math.round((toPaisa(batch.value) * quantity) / batch.quantity));
}

/**
 * Change a batch the transaction has locked. `value` is what those coming or going
 * cost, in the same direction. `register` is for a controlled medicine, whose row
 * the caller locked before its batches: who gets it, and who watched.
 */
async function move(tx, user, batch, { change, quantity, value, reason = null, requestKey = null, deliveryId = null, register = null }) {
  const balance = batch.quantity + quantity;
  batch.value = toRupees(toPaisa(batch.value) + toPaisa(value));
  await tx.stockBatch.update({ where: { id: batch.id }, data: { quantity: balance, value: batch.value } });
  const movement = await tx.stockMovement.create({
    data: { hospitalId: user.hospitalId, batchId: batch.id, change, quantity, balance, value, reason, requestKey, deliveryId, createdById: user.id },
    select: { id: true },
  });
  if (register) await writeInRegister(tx, user, batch.medicine_id, movement.id, register);
  return movement.id;
}

/** Put some of a locked batch aside, or with a negative number no longer. */
export async function hold(tx, batch, quantity) {
  batch.held += quantity;
  await tx.stockBatch.update({ where: { id: batch.id }, data: { held: batch.held } });
}

/** What was put aside leaves the stock for good. `user` is who put it aside. Gives the movement's id. */
export async function takeHeld(tx, user, batch, { quantity, reason, witnessId }) {
  await hold(tx, batch, -quantity);
  return move(tx, user, batch, { change: 'WRITTEN_OFF', quantity: -quantity, value: -costOf(batch, quantity), reason, register: batch.isControlled ? { witnessId } : null });
}

/** Put medicines into their batch, which is made if it is new. `value` is what they cost altogether. Gives the batch's id. */
export async function addToBatch(tx, user, { medicineId, batchNo, expiresOn, quantity, unitCost, value, reason, requestKey, deliveryId }) {
  const isControlled = await lockIfControlled(tx, medicineId);
  const key = { medicineId, batchNo, expiresOn: toDateColumn(expiresOn) };
  const { id } = await tx.stockBatch.upsert({
    where: { medicineId_batchNo_expiresOn: key },
    create: { ...key, hospitalId: user.hospitalId, quantity: 0, unitCost },
    update: unitCost === null ? {} : { unitCost },
    select: { id: true },
  });
  const batch = await lockBatch(tx, id);
  await move(tx, user, batch, { change: 'RECEIVED', quantity, value: value ?? toRupees(toPaisa(unitCost ?? batch.unit_cost ?? 0) * quantity), reason, requestKey, deliveryId, register: isControlled ? {} : null });
  return id;
}

export const STOCK_FIELDS = {
  batchNo: (body) => readText(body, 'batchNo', 'Batch number', { maxLength: 60, required: true }),
  expiresOn: (body) => {
    const expiresOn = readDay(body.expiresOn, 'The expiry date');
    if (expiresOn < localDay()) throw ApiError.badRequest('This batch has already expired');
    return expiresOn;
  },
  quantity: (body) => readWholeNumber(body.quantity, 'Quantity', { min: 1, max: MAX_QUANTITY }),
  unitCost: (body) => (body.unitCost === undefined || body.unitCost === null || body.unitCost === '' ? null : readPrice(body.unitCost, 'Cost')),
};

/** The same as addToBatch() for many batches at once, none of which is there yet: `[{ medicineId, batchNo, expiresOn, quantity, unitCost }]`. The cost of one may be finer than a paisa, as in a delivery. */
export async function addNewBatches(tx, user, lines, reason) {
  const { hospitalId } = user;
  const controlled = await lockControlled(tx, lines.map((line) => line.medicineId));
  await inPortions(lines, async (portion) => {
    const batches = await tx.stockBatch.createManyAndReturn({
      data: portion.map((line) => ({
        hospitalId, medicineId: line.medicineId, batchNo: line.batchNo, expiresOn: toDateColumn(line.expiresOn),
        quantity: line.quantity, unitCost: line.unitCost === null ? null : toRupees(toPaisa(line.unitCost)), value: toRupees(lineCost(line)),
      })),
      select: { id: true, medicineId: true, quantity: true, value: true },
    });
    const movements = await tx.stockMovement.createManyAndReturn({
      data: batches.map(({ id, quantity, value }) => ({ hospitalId, batchId: id, change: 'RECEIVED', quantity, balance: quantity, value, reason, createdById: user.id })),
      select: { id: true, batchId: true, quantity: true },
    });
    const medicineOf = new Map(batches.map((batch) => [batch.id, batch.medicineId]));
    await writeManyInRegister(tx, user, controlled, movements.map((movement) => ({ ...movement, medicineId: medicineOf.get(movement.batchId) })));
  });
}

/** Stock that came without a supplier's invoice, such as what was on the shelf at the start. Deliveries are delivery.service.js. `requestKey` makes the same one sent twice count once. */
export async function receiveStock(user, body) {
  const medicine = await findMedicine(user.hospitalId, readId(Number(body.medicineId), 'Choose a medicine'));
  const { batchNo, expiresOn, quantity, unitCost } = readFields(STOCK_FIELDS, body);
  const requestKey = readText(body, 'requestKey', 'The delivery key', { maxLength: 64, required: true });

  const alreadyReceived = () =>
    prisma.stockMovement.findUnique({ where: { hospitalId_requestKey: { hospitalId: user.hospitalId, requestKey } }, select: { id: true } });
  if (!(await alreadyReceived())) {
    try {
      await prisma.$transaction((tx) => addToBatch(tx, user, { medicineId: medicine.id, batchNo, expiresOn, quantity, unitCost, requestKey }));
    } catch (error) {
      if (error.code !== 'P2002' || !(await alreadyReceived())) throw error;
    }
  }
  return getMedicine(user.hospitalId, medicine.id);
}

/**
 * The shelf was counted and the number is different. `expected` is the number on
 * the screen: if someone sold from this batch while it was being counted, the
 * count is out of date and has to be done again.
 */
export async function correctStock(user, batchId, body) {
  const counted = readWholeNumber(body.counted, 'The count', { min: 0, max: MAX_QUANTITY });
  const expected = readWholeNumber(body.expected, 'The number on the screen', { min: 0, max: MAX_QUANTITY });
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const found = await prisma.stockBatch.findFirst({ where: { id: batchId, hospitalId: user.hospitalId }, select: { medicineId: true } });
  if (!found) throw ApiError.notFound('Batch not found');
  const witnessId = await needWitness(user, [found.medicineId], body);

  await prisma.$transaction(async (tx) => {
    const batch = await lockOwnBatch(tx, user, batchId);
    if (batch.quantity !== expected) {
      throw ApiError.conflict(`This batch changed while you were counting: the system now has ${batch.quantity}. Count again.`, { code: 'STOCK_CHANGED' });
    }
    if (counted === batch.quantity) throw ApiError.badRequest('That is the number already on record');
    if (counted < batch.held) {
      throw ApiError.conflict(`${batch.held} of this batch are put aside to be written off. Count them too, or settle the write-off first.`, { code: 'PUT_ASIDE' });
    }
    const quantity = counted - batch.quantity;
    await move(tx, user, batch, { change: 'CORRECTED', quantity, value: Math.sign(quantity) * costOf(batch, Math.abs(quantity)), reason, register: batch.isControlled ? { witnessId } : null });
  });
  return getMedicine(user.hospitalId, found.medicineId);
}

/**
 * What there is to give out of these medicines, locked until the transaction ends:
 * `shelf` has the batches of each, `controlled` says which are controlled. Whoever
 * changes several batches calls this first, and before taking the hospital's next
 * number. Everyone locks in this one order (by medicine, then expiry), so a sale, a
 * delivery and a return of the same medicines can't wait on each other.
 */
export async function lockShelf(tx, medicineIds) {
  const shelf = new Map();
  const controlled = new Set();
  for (const id of [...new Set(medicineIds)].sort((a, b) => a - b)) {
    if (await lockIfControlled(tx, id)) controlled.add(id);
    shelf.set(id, await tx.$queryRaw`
      SELECT id, quantity, held, medicine_id, value, unit_cost FROM stock_batches
      WHERE medicine_id = ${id} AND quantity > held AND expires_on >= ${localDay()}::date
      ORDER BY expires_on, id FOR UPDATE`);
  }
  return { shelf, controlled };
}

/**
 * Take medicines off the shelf: the batch that expires first goes first, and one
 * that has expired or is put aside never does. `wanted` is `[{ medicine, quantity, ...rest }]`;
 * the answer is one entry per batch used, with `batchId`, its `cost` and the `rest`.
 *
 * `register` is what the register of controlled medicines needs to know.
 */
export async function takeFromStock(tx, user, wanted, register = {}) {
  const { shelf, controlled } = await lockShelf(tx, wanted.map(({ medicine }) => medicine.id));
  const taken = [];
  for (const { medicine, quantity, ...rest } of wanted) {
    const batches = shelf.get(medicine.id);
    const left = batches.reduce((sum, batch) => sum + batch.quantity - batch.held, 0);
    if (left < quantity) {
      throw ApiError.conflict(left ? `Only ${left} of ${fullName(medicine)} left.` : `${fullName(medicine)} is out of stock.`, { code: 'OUT_OF_STOCK' });
    }
    let missing = quantity;
    for (const batch of batches) {
      const amount = Math.min(missing, batch.quantity - batch.held);
      if (!amount) continue;
      const cost = costOf(batch, amount);
      await move(tx, user, batch, { change: 'GIVEN_OUT', quantity: -amount, value: -cost, register: controlled.has(medicine.id) ? register : null });
      batch.quantity -= amount;
      missing -= amount;
      taken.push({ ...rest, medicineId: medicine.id, batchId: batch.id, quantity: amount, cost });
    }
  }
  return taken;
}

/** Put returned medicines back in the batches they came from, for what they cost when they went out. */
export async function putBack(tx, user, lines, reason, register = {}) {
  await lockShelf(tx, lines.map((line) => line.medicineId));
  for (const { medicineId, batchId, quantity, cost } of [...lines].sort((a, b) => a.medicineId - b.medicineId || a.batchId - b.batchId)) {
    const isControlled = await lockIfControlled(tx, medicineId);
    await move(tx, user, await lockBatch(tx, batchId), { change: 'RETURNED', quantity, value: Number(cost), reason, register: isControlled ? register : null });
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
      GROUP BY m.id HAVING COALESCE(SUM(b.quantity - b.held), 0) <= m.low_stock_at
      ORDER BY m.name, m.id LIMIT ${ALERT_LENGTH}`,
    prisma.stockBatch.findMany({
      where: { hospitalId, quantity: { gt: prisma.stockBatch.fields.held }, expiresOn: { lte: soon } },
      select: { id: true, batchNo: true, expiresOn: true, quantity: true, held: true, medicine: { select: { id: true, name: true, strength: true } } },
      orderBy: [{ expiresOn: 'asc' }, { id: 'asc' }],
      take: ALERT_LENGTH,
    }),
  ]);
  const low = await prisma.medicine.findMany({ where: { id: { in: lowIds.map((row) => row.id) } }, select: medicineSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  const today = localDay();
  return {
    low: await withAvailable(low),
    expiring: batches.map(({ held, ...batch }) => {
      const expiresOn = fromDateColumn(batch.expiresOn);
      return { ...batch, quantity: batch.quantity - held, expiresOn, isExpired: expiresOn < today };
    }),
  };
}
