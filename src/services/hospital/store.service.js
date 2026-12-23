import { StoreCategory } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { inPortions } from '../../utils/inPortions.js';
import { moveDay } from '../../utils/payMath.js';
import { readChoice, readDay, readFields, readFlag, readId, readText, readWholeNumber } from '../../utils/readBody.js';
import { addDelivery, deliverOnce, getDelivery, readInvoice, shareCost, subtotalOf } from './delivery.service.js';
import { lineCost, readUnitCost } from './purchase.service.js';
import { findSupplier } from './supplier.service.js';

/**
 * The general store: what is not a medicine. Every change of the stock goes through
 * move(), which writes the new quantity and the record explaining it together; the
 * database refuses one without the other, and less than nothing on the shelf.
 *
 * Whoever changes an item's stock locks the item first (lockItems, in the order of
 * their ids), so two people can't give out the same things. What suppliers bring is a
 * delivery like any other: owed to them, and in the books, by the same code.
 */

const EXPIRING_DAYS = 90;
const ALERT_LENGTH = 100;
const HISTORY_LENGTH = 200;
const MAX_QUANTITY = 1_000_000;
const MAX_LINES = 200;
const MAX_COUNTED = 1000;
const COUNT_TIME = { timeout: 20_000 };

const itemSelect = { id: true, name: true, unit: true, category: true, lowAt: true, place: true, note: true, isActive: true };

// -----------------------------------------------------------------------------
// Reading
// -----------------------------------------------------------------------------

/** What there is of each item: `usable` has not expired, `soonest` is the first expiry of what is there. */
async function readStock(hospitalId, ids = null) {
  const rows = await prisma.$queryRaw`
    SELECT i.id, i.is_active, i.low_at,
           COALESCE(SUM(b.quantity) FILTER (WHERE b.expires_on IS NULL OR b.expires_on >= ${localDay()}::date), 0)::int AS usable,
           COALESCE(SUM(b.quantity) FILTER (WHERE b.expires_on < ${localDay()}::date), 0)::int AS expired,
           COALESCE(SUM(b.value), 0)::text AS value,
           MIN(b.expires_on) FILTER (WHERE b.quantity > 0) AS soonest
    FROM store_items i LEFT JOIN store_batches b ON b.item_id = i.id
    WHERE i.hospital_id = ${hospitalId} AND (${ids === null}::boolean OR i.id = ANY(${ids ?? []}::int[])) GROUP BY i.id`;
  const soon = moveDay(localDay(), EXPIRING_DAYS);
  return new Map(rows.map((row) => {
    const soonest = fromDateColumn(row.soonest);
    return [row.id, { usable: row.usable, expired: row.expired, value: Number(row.value), soonest, isLow: row.is_active && row.usable <= row.low_at, isExpiring: Boolean(soonest) && soonest <= soon, isActive: row.is_active }];
  }));
}

const withStock = (stock) => (item) => {
  const { usable, expired, value, soonest, isLow, isExpiring } = stock.get(item.id);
  return { ...item, usable, expired, value, soonest, isLow, isExpiring };
};

/** What there is of these items for whoever gives them out. */
export async function usableOf(hospitalId, ids) {
  const stock = await readStock(hospitalId, ids);
  return new Map([...stock].map(([id, { usable }]) => [id, usable]));
}

const LISTS = {
  ALL: (stock) => stock.isActive,
  LOW: (stock) => stock.isLow,
  EXPIRING: (stock) => stock.isExpiring,
  OFF: (stock) => !stock.isActive,
};

/** One list with how many there are in each. LOW: at the lowest amount or under it. EXPIRING: within three months, or already. */
export async function listItems(hospitalId, query) {
  const list = Object.hasOwn(LISTS, query.list ?? '') ? query.list : 'ALL';
  const stock = await readStock(hospitalId);
  const idsOf = (name) => [...stock].filter(([, item]) => LISTS[name](item)).map(([id]) => id);
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : '';
  const contains = { contains: search, mode: 'insensitive' };
  const where = {
    hospitalId,
    id: { in: idsOf(list) },
    ...(Object.hasOwn(StoreCategory, query.category ?? '') ? { category: query.category } : {}),
    ...(search ? { OR: [{ name: contains }, { place: contains }] } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.storeItem.count({ where }),
    find: (range) => prisma.storeItem.findMany({ where, ...range, select: itemSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] }),
  });
  return { list, ...page, rows: page.rows.map(withStock(stock)), counts: Object.fromEntries(Object.keys(LISTS).map((name) => [name, idsOf(name).length])) };
}

const batchSelect = { id: true, batchNo: true, expiresOn: true, quantity: true, value: true };
const toBatch = (batch) => {
  const expiresOn = fromDateColumn(batch.expiresOn);
  return { ...batch, value: Number(batch.value), expiresOn, isExpired: Boolean(expiresOn) && expiresOn < localDay() };
};
const soonestFirst = [{ expiresOn: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }];

/** An item with what is on the shelf, and everything that changed it, newest first. */
export async function getItem(hospitalId, id) {
  const item = await prisma.storeItem.findFirst({ where: { id, hospitalId }, select: { ...itemSelect, batches: { where: { quantity: { gt: 0 } }, select: batchSelect, orderBy: soonestFirst } } });
  if (!item) throw ApiError.notFound('Not found in the store');
  const [stock, movements] = await Promise.all([
    readStock(hospitalId, [id]),
    prisma.storeMovement.findMany({
      where: { batch: { itemId: id } },
      select: {
        id: true, change: true, quantity: true, balance: true, value: true, reason: true, createdAt: true,
        batch: { select: { batchNo: true, expiresOn: true } },
        createdBy: { select: { name: true } },
        delivery: { select: { id: true, deliveryNo: true, supplier: { select: { name: true } } } },
        handover: { select: { request: { select: { id: true, requestNo: true, ward: { select: { name: true } }, department: { select: { name: true } } } } } },
        returned: { select: { quantity: true } },
      },
      orderBy: { id: 'desc' },
      take: HISTORY_LENGTH,
    }),
  ]);
  const { batches, ...rest } = item;
  return {
    ...withStock(stock)(rest),
    batches: batches.map(toBatch),
    movements: movements.map(({ batch, createdBy, delivery, handover, returned, ...movement }) => ({
      ...movement,
      value: Number(movement.value),
      batchNo: batch.batchNo,
      expiresOn: fromDateColumn(batch.expiresOn),
      createdBy: createdBy.name,
      delivery: delivery && { id: delivery.id, deliveryNo: delivery.deliveryNo, supplier: delivery.supplier.name },
      request: handover && { id: handover.request.id, requestNo: handover.request.requestNo, place: (handover.request.ward ?? handover.request.department).name },
      /** How many of those given out may still come back. */
      canReturn: movement.change === 'ISSUED' ? -movement.quantity - returned.reduce((sum, row) => sum + row.quantity, 0) : 0,
    })),
  };
}

/** Every batch on the shelf in the order one walks past them, to count. */
export async function readShelf(hospitalId, query) {
  const rows = await prisma.storeBatch.findMany({
    where: { hospitalId, quantity: { gt: 0 }, item: Object.hasOwn(StoreCategory, query.category ?? '') ? { category: query.category } : {} },
    select: { id: true, batchNo: true, expiresOn: true, quantity: true, item: { select: { id: true, name: true, unit: true, category: true, place: true } } },
    orderBy: [{ item: { place: { sort: 'asc', nulls: 'last' } } }, { item: { name: 'asc' } }, ...soonestFirst],
    take: MAX_COUNTED,
  });
  return rows.map(({ expiresOn, ...row }) => ({ ...row, expiresOn: fromDateColumn(expiresOn) }));
}

/** What needs attention: items running low, and batches expired or about to. */
export async function storeAlerts(hospitalId) {
  const stock = await readStock(hospitalId);
  const soon = toDateColumn(moveDay(localDay(), EXPIRING_DAYS));
  const [low, expiring] = await Promise.all([
    prisma.storeItem.findMany({ where: { id: { in: [...stock].filter(([, item]) => item.isLow).map(([id]) => id) } }, select: itemSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: ALERT_LENGTH }),
    prisma.storeBatch.findMany({
      where: { hospitalId, quantity: { gt: 0 }, expiresOn: { lte: soon } },
      select: { id: true, batchNo: true, expiresOn: true, quantity: true, value: true, item: { select: { id: true, name: true, unit: true } } },
      orderBy: soonestFirst,
      take: ALERT_LENGTH,
    }),
  ]);
  return { low: low.map(withStock(stock)), expiring: expiring.map(toBatch) };
}

// -----------------------------------------------------------------------------
// The items
// -----------------------------------------------------------------------------

export const ITEM_FIELDS = {
  name: (body) => readText(body, 'name', 'The name', { maxLength: 160, required: true }),
  unit: (body) => readText(body, 'unit', 'The unit', { maxLength: 30, required: true }),
  category: (body) => readChoice(body.category, Object.values(StoreCategory), 'Choose a category'),
  lowAt: (body) => readWholeNumber(body.lowAt || 0, 'The lowest amount to keep', { min: 0, max: MAX_QUANTITY }),
  place: (body) => readText(body, 'place', 'Where it lies', { maxLength: 120 }),
  note: (body) => readText(body, 'note', 'Note', { maxLength: 255 }),
};

async function readItem(hospitalId, body, exceptId) {
  const data = readFields(ITEM_FIELDS, body);
  const taken = await prisma.storeItem.findFirst({ where: { hospitalId, name: { equals: data.name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  if (taken) throw ApiError.conflict('There is already an item with this name');
  return data;
}

export async function addItem(user, body) {
  const { id } = await prisma.storeItem.create({ data: { ...(await readItem(user.hospitalId, body)), hospitalId: user.hospitalId, createdById: user.id }, select: { id: true } });
  return id;
}

/** Change an item, or only `isActive`. One that is still on the shelf can't be turned off. */
export async function changeItem(user, id, body) {
  const { hospitalId } = user;
  if (!(await prisma.storeItem.count({ where: { id, hospitalId } }))) throw ApiError.notFound('Not found in the store');
  if (body.name !== undefined) {
    await prisma.storeItem.update({ where: { id }, data: await readItem(hospitalId, body, id) });
    return id;
  }
  const isActive = readFlag(body.isActive, 'isActive');
  await prisma.$transaction(async (tx) => {
    await lockItems(tx, hospitalId, [id]);
    if (!isActive && (await tx.storeBatch.count({ where: { itemId: id, quantity: { gt: 0 } } }))) {
      throw ApiError.conflict('There is still some of it on the shelf.', { code: 'STILL_IN_STOCK' });
    }
    await tx.storeItem.update({ where: { id }, data: { isActive } });
  });
  return id;
}

// -----------------------------------------------------------------------------
// The stock
// -----------------------------------------------------------------------------

/** Lock these items until the transaction ends. Gives `Map(id → { id, name, unit })`; all have to be this hospital's and in use. */
async function lockItems(tx, hospitalId, ids, { inUse = false } = {}) {
  const wanted = [...new Set(ids)];
  const items = await tx.$queryRaw`SELECT id, name, unit, is_active AS "isActive" FROM store_items WHERE id = ANY(${wanted}::int[]) AND hospital_id = ${hospitalId} ORDER BY id FOR NO KEY UPDATE`;
  if (items.length !== wanted.length || (inUse && items.some((item) => !item.isActive))) throw ApiError.badRequest('One of these items is not in the store any more');
  return new Map(items.map((item) => [item.id, item]));
}

/** What `quantity` of a batch cost. The last ones take what is left, so a batch that is empty is worth nothing. */
function costOf(batch, quantity) {
  if (quantity === batch.quantity) return Number(batch.value);
  if (!batch.quantity) return 0;
  return toRupees(Math.round((toPaisa(batch.value) * quantity) / batch.quantity));
}

/** Change a batch whose item the transaction has locked. `value` goes in the same direction as `quantity`. */
async function move(tx, user, batch, { quantity, value, ...movement }) {
  batch.quantity += quantity;
  batch.value = toRupees(toPaisa(batch.value) + toPaisa(value));
  if (quantity || value) await tx.storeBatch.update({ where: { id: batch.id }, data: { quantity: batch.quantity, value: batch.value } });
  await tx.storeMovement.create({ data: { ...movement, hospitalId: user.hospitalId, batchId: batch.id, quantity, balance: batch.quantity, value, createdById: user.id } });
}

/** Put things into their batch, which is made if it is new. Gives the batch's id. */
async function addToBatch(tx, user, { itemId, batchNo, expiresOn, ...received }) {
  const key = { itemId, batchNo, expiresOn: expiresOn && toDateColumn(expiresOn) };
  const batch =
    (await tx.storeBatch.findFirst({ where: key, select: batchSelect })) ??
    (await tx.storeBatch.create({ data: { ...key, hospitalId: user.hospitalId }, select: batchSelect }));
  await move(tx, user, batch, { ...received, change: 'RECEIVED' });
  return batch.id;
}

const BATCH_FIELDS = {
  expiresOn: (line) => {
    const expiresOn = line.expiresOn ? readDay(line.expiresOn, 'The expiry date') : null;
    if (expiresOn && expiresOn < localDay()) throw ApiError.badRequest('One of these has already expired. Send it back.');
    return expiresOn;
  },
  batchNo: (line) => readText(line, 'batchNo', 'Batch number', { maxLength: 60 }),
};
const readBatch = (line) => readFields(BATCH_FIELDS, line);

/** What came without an invoice. */
export const PUT_IN_FIELDS = {
  ...BATCH_FIELDS,
  quantity: (body) => readWholeNumber(body.quantity, 'Quantity', { min: 1, max: MAX_QUANTITY }),
  unitCost: (body) => readUnitCost({ unitCost: body.unitCost || 0 }),
};

function readDeliveryLine(line) {
  const itemId = readId(line?.itemId, 'Choose an item on every line');
  const quantity = readWholeNumber(line.quantity || 0, 'Quantity', { min: 0, max: MAX_QUANTITY });
  const freeQuantity = readWholeNumber(line.freeQuantity || 0, 'Free quantity', { min: 0, max: MAX_QUANTITY });
  if (!quantity && !freeQuantity) throw ApiError.badRequest('Enter how many came on every line');
  return { itemId, ...readBatch(line), quantity, freeQuantity, unitCost: readUnitCost(line) };
}

/** Lines of a request, a delivery or a count. */
export function readStoreLines(raw, max = MAX_LINES) {
  if (!Array.isArray(raw) || !raw.length) throw ApiError.badRequest('Add at least one item');
  if (raw.length > max) throw ApiError.badRequest(`Use at most ${max} lines`);
  return raw;
}

/** What a supplier brought for the store. It is a delivery like one of medicines (delivery.service.js), with other lines. */
export async function takeGoods(user, body) {
  const { hospitalId } = user;
  const invoice = readInvoice(body);
  const lines = readStoreLines(body.lines).map(readDeliveryLine);
  const subtotal = subtotalOf(lines, invoice, 'goods');
  const { id: supplierId } = await findSupplier(hospitalId, readId(body.supplierId, 'Choose a supplier'));

  const delivery = await deliverOnce(user, invoice, async (tx) => {
    const made = await addDelivery(tx, user, invoice, subtotal, { supplierId, isStore: true });
    await lockItems(tx, hospitalId, lines.map((line) => line.itemId), { inUse: true });
    shareCost(lines, invoice, subtotal);
    for (const { itemId, batchNo, expiresOn, quantity, freeQuantity, unitCost, value } of lines) {
      const batchId = await addToBatch(tx, user, { itemId, batchNo, expiresOn, quantity: quantity + freeQuantity, value, deliveryId: made.id });
      await tx.storeDeliveryLine.create({ data: { deliveryId: made.id, itemId, batchId, quantity, freeQuantity, unitCost, amount: toRupees(lineCost({ quantity, unitCost })) } });
    }
    return made;
  });
  return getDelivery(user, delivery.id);
}

const readKey = (body) => readText(body, 'requestKey', 'The request key', { maxLength: 50, required: true });

/** Run `write` in a transaction, unless a movement with this key is there already. */
async function moveOnce(user, requestKey, write, options) {
  const isDone = () => prisma.storeMovement.count({ where: { hospitalId: user.hospitalId, requestKey } });
  if (await isDone()) return;
  try {
    await prisma.$transaction(write, options);
  } catch (error) {
    if (!(await isDone())) throw error;
  }
}

/** Things that came without a supplier's invoice, such as what was on the shelf at the start. */
export async function putIn(user, itemId, body) {
  const { quantity, unitCost, ...batch } = readFields(PUT_IN_FIELDS, body);
  const reason = readText(body, 'reason', 'Where it came from', { maxLength: 255 });
  const requestKey = readKey(body);
  await findItem(user, itemId);
  await moveOnce(user, requestKey, async (tx) => {
    await lockItems(tx, user.hospitalId, [itemId], { inUse: true });
    await addToBatch(tx, user, { ...batch, itemId, quantity, value: toRupees(lineCost({ quantity, unitCost })), reason, requestKey });
  });
  return itemId;
}

async function findItem(user, id) {
  if (!(await prisma.storeItem.count({ where: { id, hospitalId: user.hospitalId } }))) throw ApiError.notFound('Not found in the store');
}

/** Lock the items with these names until the transaction ends, for somebody who adds batches to several. */
export async function lockItemsByName(tx, hospitalId, names) {
  await tx.$queryRaw`SELECT id FROM store_items WHERE hospital_id = ${hospitalId} AND lower(name) IN (SELECT lower(unnest(${names}::text[]))) ORDER BY id FOR NO KEY UPDATE`;
}

/** The same as putIn() for many batches at once, none of which is there yet: `[{ itemId, batchNo, expiresOn, quantity, unitCost }]`. Their items are new or locked. */
export async function putInMany(tx, user, lines, reason) {
  const { hospitalId } = user;
  const worth = ({ quantity, unitCost }) => toRupees(lineCost({ quantity, unitCost }));
  await inPortions(lines, async (portion) => {
    const batches = await tx.storeBatch.createManyAndReturn({
      data: portion.map((line) => ({ hospitalId, itemId: line.itemId, batchNo: line.batchNo, expiresOn: line.expiresOn && toDateColumn(line.expiresOn), quantity: line.quantity, value: worth(line) })),
      select: { id: true, quantity: true, value: true },
    });
    await tx.storeMovement.createMany({
      data: batches.map(({ id, quantity, value }) => ({ hospitalId, batchId: id, change: 'RECEIVED', quantity, balance: quantity, value, reason, createdById: user.id })),
    });
  });
}

/** Broken, spoilt or expired: it leaves the store for good. */
export async function throwAway(user, batchId, body) {
  const quantity = readWholeNumber(body.quantity, 'Quantity', { min: 1, max: MAX_QUANTITY });
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const requestKey = readKey(body);
  const found = await prisma.storeBatch.findFirst({ where: { id: batchId, hospitalId: user.hospitalId }, select: { itemId: true } });
  if (!found) throw ApiError.notFound('Not found in the store');
  await moveOnce(user, requestKey, async (tx) => {
    await lockItems(tx, user.hospitalId, [found.itemId]);
    const batch = await tx.storeBatch.findUnique({ where: { id: batchId }, select: batchSelect });
    if (batch.quantity < quantity) throw ApiError.conflict(`Only ${batch.quantity} left.`, { code: 'OUT_OF_STOCK' });
    await move(tx, user, batch, { change: 'THROWN_AWAY', quantity: -quantity, value: -costOf(batch, quantity), reason, requestKey });
  });
  return found.itemId;
}

/**
 * The shelf was counted: `{ lines: [{ batchId, counted, expected, reason }], requestKey }`.
 * `expected` is the number on the screen: if something was given out meanwhile, the
 * count is out of date and has to be done again. What was right is written down as well.
 * Gives how many lines were different.
 */
export async function countShelf(user, body) {
  const { hospitalId } = user;
  const requestKey = readKey(body);
  const lines = readStoreLines(body.lines, MAX_COUNTED).map((line) => {
    const counted = readWholeNumber(line?.counted ?? NaN, 'The count', { min: 0, max: MAX_QUANTITY });
    const expected = readWholeNumber(line.expected ?? NaN, 'The number on the screen', { min: 0, max: MAX_QUANTITY });
    return { batchId: readId(line.batchId, 'Count again'), counted, expected, reason: readText(line, 'reason', 'Why the number is different', { maxLength: 255, required: counted !== expected }) };
  });
  const ids = lines.map((line) => line.batchId);
  if (new Set(ids).size !== ids.length) throw ApiError.badRequest('One of these was counted twice');
  const known = await prisma.storeBatch.findMany({ where: { id: { in: ids }, hospitalId }, select: { itemId: true } });
  if (known.length !== ids.length) throw ApiError.notFound('Not found in the store');

  const keyOf = (batchId) => `${requestKey}:${batchId}`;
  await moveOnce(user, keyOf(ids[0]), async (tx) => {
    const items = await lockItems(tx, hospitalId, known.map((batch) => batch.itemId));
    const batches = new Map((await tx.storeBatch.findMany({ where: { id: { in: ids } }, select: { ...batchSelect, itemId: true } })).map((batch) => [batch.id, batch]));
    const right = []; // most of a shelf: written in one go, or a long count would run out of time
    for (const { batchId, counted, expected, reason } of lines) {
      const batch = batches.get(batchId);
      if (batch.quantity !== expected) {
        throw ApiError.conflict(`${items.get(batch.itemId).name} changed while you were counting: the system now has ${batch.quantity}. Count it again.`, { code: 'STOCK_CHANGED' });
      }
      const quantity = counted - expected;
      if (!quantity) right.push({ hospitalId, batchId, change: 'COUNTED', quantity, balance: counted, reason, requestKey: keyOf(batchId), createdById: user.id });
      else await move(tx, user, batch, { change: 'COUNTED', quantity, value: Math.sign(quantity) * costOf(batch, Math.abs(quantity)), reason, requestKey: keyOf(batchId) });
    }
    await tx.storeMovement.createMany({ data: right });
  }, COUNT_TIME);
  return lines.filter((line) => line.counted !== line.expected).length;
}

/**
 * Take things off the shelf for a handover: what expires first goes first, and what has
 * expired never does. `wanted` is `[{ itemId, requestLineId, quantity }]`.
 */
export async function takeFromStore(tx, user, handoverId, wanted) {
  const items = await lockItems(tx, user.hospitalId, wanted.map((line) => line.itemId));
  for (const { itemId, requestLineId, quantity } of wanted) {
    const batches = await tx.storeBatch.findMany({
      where: { itemId, quantity: { gt: 0 }, OR: [{ expiresOn: null }, { expiresOn: { gte: toDateColumn(localDay()) } }] },
      select: batchSelect,
      orderBy: soonestFirst,
    });
    const left = batches.reduce((sum, batch) => sum + batch.quantity, 0);
    if (left < quantity) {
      const { name } = items.get(itemId);
      throw ApiError.conflict(left ? `Only ${left} of ${name} left.` : `There is no ${name} left.`, { code: 'OUT_OF_STOCK' });
    }
    let missing = quantity;
    for (const batch of batches) {
      const amount = Math.min(missing, batch.quantity);
      if (!amount) break;
      await move(tx, user, batch, { change: 'ISSUED', quantity: -amount, value: -costOf(batch, amount), handoverId, requestLineId });
      missing -= amount;
    }
  }
}

/** Something given out came back unused: into the batch it came from, for what it had cost. */
export async function takeBack(user, movementId, body) {
  const quantity = readWholeNumber(body.quantity, 'Quantity', { min: 1, max: MAX_QUANTITY });
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const requestKey = readKey(body);
  const issued = await prisma.storeMovement.findFirst({ where: { id: movementId, hospitalId: user.hospitalId, change: 'ISSUED' }, select: { quantity: true, value: true, batchId: true, batch: { select: { itemId: true } } } });
  if (!issued) throw ApiError.notFound('Not found in the store');
  await moveOnce(user, requestKey, async (tx) => {
    await lockItems(tx, user.hospitalId, [issued.batch.itemId], { inUse: true }); // or it would lie there unseen
    const { _sum: back } = await tx.storeMovement.aggregate({ where: { returnsId: movementId }, _sum: { quantity: true, value: true } });
    const out = { quantity: -issued.quantity - (back.quantity ?? 0), value: toRupees(-toPaisa(issued.value) - toPaisa(back.value ?? 0)) };
    if (quantity > out.quantity) throw ApiError.conflict(out.quantity ? `Only ${out.quantity} of these can still come back.` : 'All of it has already come back.', { code: 'TOO_MANY_BACK' });
    const batch = await tx.storeBatch.findUnique({ where: { id: issued.batchId }, select: batchSelect });
    await move(tx, user, batch, { change: 'RETURNED', quantity, value: costOf(out, quantity), reason, returnsId: movementId, requestKey });
  });
  return issued.batch.itemId;
}
