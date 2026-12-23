import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readDay, readId, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { fullName } from './medicine.service.js';
import { lineCost, lockOpenPurchase, medicineName, readLines, readMedicines, readUnitCost } from './purchase.service.js';
import { addToBatch, lockShelf } from './stock.service.js';
import { findSupplier } from './supplier.service.js';

/**
 * What suppliers bring: into stock, against the order if there was one, and onto
 * what is owed, all in one transaction. It books what arrived, not what was
 * ordered, and a delivery is final once entered.
 */

const name = { select: { name: true } };
const deliverySelect = {
  id: true, deliveryNo: true, invoiceNo: true, invoicedOn: true, discount: true, tax: true, total: true, overReason: true, isStore: true, createdAt: true,
  supplier: { select: { id: true, name: true } },
  order: { select: { id: true, orderNo: true } },
  createdBy: name,
};
const lineSelect = { id: true, quantity: true, freeQuantity: true, unitCost: true, amount: true, medicine: medicineName, batch: { select: { batchNo: true, expiresOn: true } } };

const storeLineSelect = { id: true, quantity: true, freeQuantity: true, unitCost: true, amount: true, item: { select: { id: true, name: true, unit: true } }, batch: { select: { batchNo: true, expiresOn: true } } };

const toDelivery = ({ createdBy, ...delivery }) => ({
  ...delivery,
  invoicedOn: fromDateColumn(delivery.invoicedOn),
  discount: Number(delivery.discount),
  tax: Number(delivery.tax),
  total: Number(delivery.total),
  createdBy: createdBy.name,
});

export async function listDeliveries(user, query) {
  const supplierId = Number(query.supplierId);
  const search = query.search?.toString().trim();
  const where = {
    hospitalId: user.hospitalId,
    ...(isId(supplierId) ? { supplierId } : {}),
    ...(search ? { OR: [{ invoiceNo: { contains: search, mode: 'insensitive' } }, { supplier: { name: { contains: search, mode: 'insensitive' } } }] } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.delivery.count({ where }),
    find: (range) => prisma.delivery.findMany({ where, ...range, select: deliverySelect, orderBy: { id: 'desc' } }),
  });
  return { ...page, rows: page.rows.map(toDelivery) };
}

/** With its lines: of a `medicine`, or if it `isStore` of an `item` of the general store. */
export async function getDelivery(user, id) {
  const delivery = await prisma.delivery.findFirst({
    where: { id, hospitalId: user.hospitalId },
    select: { ...deliverySelect, lines: { select: lineSelect, orderBy: { id: 'asc' } }, storeLines: { select: storeLineSelect, orderBy: { id: 'asc' } } },
  });
  if (!delivery) throw ApiError.notFound('Delivery not found');
  const { lines, storeLines, ...rest } = toDelivery(delivery);
  return {
    ...rest,
    lines: [...lines, ...storeLines].map(({ batch, ...line }) => ({ ...line, unitCost: Number(line.unitCost), amount: Number(line.amount), batchNo: batch.batchNo, expiresOn: fromDateColumn(batch.expiresOn) })),
  };
}

function readLine(line, hasOrder) {
  const quantity = readWholeNumber(line?.quantity ?? 0, 'Quantity', { min: 0, max: 1_000_000 });
  const freeQuantity = readWholeNumber(line?.freeQuantity || 0, 'Free quantity', { min: 0, max: 1_000_000 });
  if (!quantity && !freeQuantity) throw ApiError.badRequest('Enter how many came on every line');
  const expiresOn = readDay(line.expiresOn, 'The expiry date');
  if (expiresOn < localDay()) throw ApiError.badRequest('One of these batches has already expired. Send it back.');
  return {
    ...(hasOrder ? { purchaseLineId: readId(line.purchaseLineId, 'Choose the line of the order it belongs to') } : { medicineId: readId(line.medicineId, 'Choose a medicine on every line') }),
    batchNo: readText(line, 'batchNo', 'Batch number', { maxLength: 60, required: true }),
    expiresOn,
    quantity,
    freeQuantity,
    unitCost: readUnitCost(line),
  };
}

/** Match the lines to the locked order, count them on it, and refuse more than was ordered unless someone says why. */
async function countOnOrder(tx, orderId, lines, overReason) {
  const ordered = await tx.purchaseLine.findMany({ where: { orderId }, select: { id: true, medicineId: true, quantity: true, received: true, medicine: { select: { name: true, strength: true } } } });
  const came = new Map();
  for (const { purchaseLineId, quantity } of lines) came.set(purchaseLineId, (came.get(purchaseLineId) ?? 0) + quantity);
  let isOver = false;
  for (const [id, quantity] of came) {
    const line = ordered.find((item) => item.id === id);
    if (!line) throw ApiError.badRequest('One of these lines is not on the order');
    line.received += quantity;
    if (quantity && line.received > line.quantity) {
      isOver = true;
      if (!overReason) throw ApiError.conflict(`That is ${line.received - line.quantity} more ${fullName(line.medicine)} than was ordered. Say why to take them in.`, { code: 'MORE_THAN_ORDERED' });
    }
    await tx.purchaseLine.update({ where: { id }, data: { received: line.received } });
  }
  await tx.purchaseOrder.update({ where: { id: orderId }, data: { status: ordered.every((line) => line.received >= line.quantity) ? 'RECEIVED' : 'PART_RECEIVED' } });
  const medicineOf = new Map(ordered.map((line) => [line.id, line.medicineId]));
  return { isOver, lines: lines.map((line) => ({ ...line, medicineId: medicineOf.get(line.purchaseLineId) })) };
}

/** What is on the supplier's invoice, whatever it is for. */
export function readInvoice(body) {
  return {
    requestKey: readText(body, 'requestKey', 'The delivery key', { maxLength: 64, required: true }),
    invoiceNo: readText(body, 'invoiceNo', 'Invoice number', { maxLength: 60 }),
    invoicedOn: body.invoicedOn ? readDay(body.invoicedOn, 'The invoice date') : null,
    discount: readPrice(body.discount || 0, 'Discount', 100_000_000),
    tax: readPrice(body.tax || 0, 'Tax', 100_000_000),
  };
}

/** What the lines cost together, before the discount and tax, in paisa. */
export function subtotalOf(lines, { discount }, what) {
  const subtotal = lines.reduce((sum, line) => sum + lineCost(line), 0);
  if (toPaisa(discount) > subtotal) throw ApiError.badRequest(`The discount is more than the ${what} cost`);
  return subtotal;
}

/**
 * Give every line its `value`. The discount and tax are shared between the lines by what
 * each cost, so that the stock is worth what is owed for it. The running total is
 * rounded, not each share.
 */
export function shareCost(lines, { discount, tax }, subtotal) {
  const costs = subtotal ? lines.map(lineCost) : lines.map((line) => line.quantity + line.freeQuantity);
  const sizes = costs.reduce((sum, cost) => sum + cost, 0);
  const upTo = (size) => Math.round(((subtotal - toPaisa(discount) + toPaisa(tax)) * size) / sizes);
  let before = 0;
  for (const [index, line] of lines.entries()) {
    line.value = toRupees(upTo(before + costs[index]) - upTo(before));
    before += costs[index];
  }
}

/** The same invoice typed "s-1" and "S-1" would be owed twice. Run with the hospital locked. One sent twice (the same key) is left to the database. */
async function assertNewInvoice(tx, supplierId, { invoiceNo, requestKey }) {
  if (!invoiceNo) return;
  // In SQL: Prisma's `insensitive` reads \, _ and % in it as a pattern.
  const alike = await tx.$queryRaw`SELECT id FROM deliveries WHERE supplier_id = ${supplierId} AND lower(invoice_no) = lower(${invoiceNo}) AND request_key <> ${requestKey} LIMIT 1`;
  if (alike.length) throw invoiceExists(invoiceNo);
}

const invoiceExists = (invoiceNo) => ApiError.conflict(`Invoice ${invoiceNo} of this supplier is already entered.`, { code: 'INVOICE_EXISTS' });

/** The delivery itself, with its number: from here on it is owed to the supplier and in the books (ledger.service.js). */
export async function addDelivery(tx, user, { invoicedOn, ...invoice }, subtotal, more) {
  const { hospitalId } = user;
  const { lastDeliveryNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastDeliveryNo: { increment: 1 } }, select: { lastDeliveryNo: true } });
  await assertNewInvoice(tx, more.supplierId, invoice);
  return tx.delivery.create({
    data: {
      ...invoice, ...more, hospitalId, deliveryNo: lastDeliveryNo, invoicedOn: invoicedOn && toDateColumn(invoicedOn),
      total: toRupees(subtotal - toPaisa(invoice.discount) + toPaisa(invoice.tax)), createdById: user.id,
    },
    select: { id: true, deliveryNo: true },
  });
}

/** Run `write` in a transaction and give the delivery it makes. Sent twice, it is made once; an invoice entered before is refused. */
export async function deliverOnce(user, { requestKey, invoiceNo }, write) {
  const taken = () => prisma.delivery.findUnique({ where: { hospitalId_requestKey: { hospitalId: user.hospitalId, requestKey } }, select: { id: true } });
  const before = await taken();
  if (before) return before;
  try {
    return await prisma.$transaction(write);
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    const delivery = await taken();
    if (!delivery) throw invoiceExists(invoiceNo);
    return delivery;
  }
}

/** Take a delivery of medicines in. The same one sent twice (the same `requestKey`) is taken in once. */
export async function takeDelivery(user, body) {
  const { hospitalId } = user;
  const orderId = body.orderId ? readId(body.orderId, 'Choose an order') : null;
  const invoice = readInvoice(body);
  const overReason = readText(body, 'overReason', 'Why more came than was ordered', { maxLength: 255 });
  const read = readLines(body.lines).map((line) => readLine(line, Boolean(orderId)));
  const subtotal = subtotalOf(read, invoice, 'medicines');

  const supplierId = orderId ? null : (await findSupplier(hospitalId, readId(body.supplierId, 'Choose a supplier'))).id;
  if (!orderId) await readMedicines(hospitalId, read.map((line) => line.medicineId));

  const delivery = await deliverOnce(user, invoice, async (tx) => {
    const order = orderId && (await lockOpenPurchase(tx, user, orderId));
    const { lines, isOver } = order ? await countOnOrder(tx, orderId, read, overReason) : { lines: read, isOver: false };
    await lockShelf(tx, lines.map((line) => line.medicineId));
    const made = await addDelivery(tx, user, invoice, subtotal, { supplierId: order ? order.supplierId : supplierId, orderId, overReason: isOver ? overReason : null });
    shareCost(lines, invoice, subtotal);
    for (const line of lines.toSorted((a, b) => a.medicineId - b.medicineId || a.expiresOn.localeCompare(b.expiresOn) || a.batchNo.localeCompare(b.batchNo))) {
      const { medicineId, purchaseLineId, batchNo, expiresOn, quantity, freeQuantity, unitCost, value } = line;
      const amount = lineCost(line);
      const batchId = await addToBatch(tx, user, {
        medicineId, batchNo, expiresOn, quantity: quantity + freeQuantity,
        unitCost: toRupees(Math.round(amount / (quantity + freeQuantity))), // what each one really cost, the free ones counted
        value,
        reason: `Delivery ${made.deliveryNo}`,
        deliveryId: made.id,
      });
      await tx.deliveryLine.create({ data: { deliveryId: made.id, purchaseLineId: purchaseLineId ?? null, medicineId, batchId, quantity, freeQuantity, unitCost, amount: toRupees(amount) } });
    }
    return made;
  });
  return getDelivery(user, delivery.id);
}
