import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readDay, readId, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { fullName } from './medicine.service.js';
import { lockOpenPurchase, medicineName, readLines, readMedicines } from './purchase.service.js';
import { addToBatch } from './stock.service.js';
import { findSupplier } from './supplier.service.js';

/**
 * What suppliers bring: into stock, against the order if there was one, and onto
 * what is owed, all in one transaction. It books what arrived, not what was
 * ordered, and a delivery is final once entered.
 */

const name = { select: { name: true } };
const deliverySelect = {
  id: true, deliveryNo: true, invoiceNo: true, invoicedOn: true, discount: true, tax: true, total: true, overReason: true, createdAt: true,
  supplier: { select: { id: true, name: true } },
  order: { select: { id: true, orderNo: true } },
  createdBy: name,
};
const lineSelect = { id: true, quantity: true, freeQuantity: true, unitCost: true, amount: true, medicine: medicineName, batch: { select: { batchNo: true, expiresOn: true } } };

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

export async function getDelivery(user, id) {
  const delivery = await prisma.delivery.findFirst({
    where: { id, hospitalId: user.hospitalId },
    select: { ...deliverySelect, lines: { select: lineSelect, orderBy: { id: 'asc' } } },
  });
  if (!delivery) throw ApiError.notFound('Delivery not found');
  const { lines, ...rest } = toDelivery(delivery);
  return {
    ...rest,
    lines: lines.map(({ batch, ...line }) => ({ ...line, unitCost: Number(line.unitCost), amount: Number(line.amount), batchNo: batch.batchNo, expiresOn: fromDateColumn(batch.expiresOn) })),
  };
}

function readLine(line, hasOrder) {
  const quantity = readWholeNumber(line?.quantity ?? 0, 'Quantity', { min: 0, max: 1_000_000 });
  const freeQuantity = readWholeNumber(line.freeQuantity || 0, 'Free quantity', { min: 0, max: 1_000_000 });
  if (!quantity && !freeQuantity) throw ApiError.badRequest('Enter how many came on every line');
  const expiresOn = readDay(line.expiresOn, 'The expiry date');
  if (expiresOn < localDay()) throw ApiError.badRequest('One of these batches has already expired. Send it back.');
  return {
    ...(hasOrder ? { purchaseLineId: readId(line.purchaseLineId, 'Choose the line of the order it belongs to') } : { medicineId: readId(line.medicineId, 'Choose a medicine on every line') }),
    batchNo: readText(line, 'batchNo', 'Batch number', { maxLength: 60, required: true }),
    expiresOn,
    quantity,
    freeQuantity,
    unitCost: readPrice(line.unitCost ?? 0, 'Price'),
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

/** Take a delivery in. The same one sent twice (the same `requestKey`) is taken in once. */
export async function takeDelivery(user, body) {
  const { hospitalId } = user;
  const requestKey = readText(body, 'requestKey', 'The delivery key', { maxLength: 64, required: true });
  const orderId = body.orderId ? readId(body.orderId, 'Choose an order') : null;
  const invoiceNo = readText(body, 'invoiceNo', 'Invoice number', { maxLength: 60 });
  const invoicedOn = body.invoicedOn ? readDay(body.invoicedOn, 'The invoice date') : null;
  const discount = readPrice(body.discount || 0, 'Discount', 100_000_000);
  const tax = readPrice(body.tax || 0, 'Tax', 100_000_000);
  const overReason = readText(body, 'overReason', 'Why more came than was ordered', { maxLength: 255 });
  const read = readLines(body.lines).map((line) => readLine(line, Boolean(orderId)));
  const subtotal = read.reduce((sum, line) => sum + line.quantity * toPaisa(line.unitCost), 0);
  if (toPaisa(discount) > subtotal) throw ApiError.badRequest('The discount is more than the medicines cost');

  const supplierId = orderId ? null : (await findSupplier(hospitalId, readId(body.supplierId, 'Choose a supplier'))).id;
  if (!orderId) await readMedicines(hospitalId, read.map((line) => line.medicineId));

  const taken = () => prisma.delivery.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { id: true } });
  let delivery = await taken();
  if (!delivery) {
    try {
      delivery = await prisma.$transaction(async (tx) => {
        const order = orderId && (await lockOpenPurchase(tx, user, orderId));
        const { lines, isOver } = order ? await countOnOrder(tx, orderId, read, overReason) : { lines: read, isOver: false };
        const { lastDeliveryNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastDeliveryNo: { increment: 1 } }, select: { lastDeliveryNo: true } });
        const made = await tx.delivery.create({
          data: {
            hospitalId, deliveryNo: lastDeliveryNo, supplierId: order ? order.supplierId : supplierId, orderId, invoiceNo,
            invoicedOn: invoicedOn && toDateColumn(invoicedOn), discount, tax, total: toRupees(subtotal - toPaisa(discount) + toPaisa(tax)),
            overReason: isOver ? overReason : null, requestKey, createdById: user.id,
          },
          select: { id: true },
        });
        // The discount and tax are shared between the lines by what each cost, so that the
        // stock is worth what is owed for it. The running total is rounded, not each share.
        const costs = subtotal ? lines.map((line) => line.quantity * toPaisa(line.unitCost)) : lines.map((line) => line.quantity + line.freeQuantity);
        const sizes = costs.reduce((sum, cost) => sum + cost, 0);
        const upTo = (size) => Math.round(((subtotal - toPaisa(discount) + toPaisa(tax)) * size) / sizes);
        let before = 0;
        for (const [index, line] of lines.entries()) {
          line.value = toRupees(upTo(before + costs[index]) - upTo(before));
          before += costs[index];
        }
        // In the order every sale locks batches in, so that neither waits on the other.
        for (const line of lines.toSorted((a, b) => a.medicineId - b.medicineId || a.expiresOn.localeCompare(b.expiresOn) || a.batchNo.localeCompare(b.batchNo))) {
          const { medicineId, purchaseLineId, batchNo, expiresOn, quantity, freeQuantity, unitCost, value } = line;
          const amount = quantity * toPaisa(unitCost);
          const batchId = await addToBatch(tx, user, {
            medicineId, batchNo, expiresOn, quantity: quantity + freeQuantity,
            unitCost: toRupees(Math.round(amount / (quantity + freeQuantity))), // what each one really cost, the free ones counted
            value,
            reason: `Delivery ${lastDeliveryNo}`,
            deliveryId: made.id,
          });
          await tx.deliveryLine.create({ data: { deliveryId: made.id, purchaseLineId: purchaseLineId ?? null, medicineId, batchId, quantity, freeQuantity, unitCost, amount: toRupees(amount) } });
        }
        return made;
      });
    } catch (error) {
      if (error.code !== 'P2002') throw error;
      delivery = await taken();
      if (!delivery) throw ApiError.conflict(`Invoice ${invoiceNo} of this supplier is already entered.`, { code: 'INVOICE_EXISTS' });
    }
  }
  return getDelivery(user, delivery.id);
}
