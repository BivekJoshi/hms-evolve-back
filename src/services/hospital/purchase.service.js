import { PurchaseStatus } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toRupees } from '../../utils/billMath.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readId, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { readLetterhead } from './letterhead.service.js';
import { findSupplier } from './supplier.service.js';

/** Orders to suppliers. What comes in for them is delivery.service.js, which also moves the status. */

const MAX_LINES = 200;
const OPEN = ['ORDERED', 'PART_RECEIVED'];

/** Invoices price a box, and stock is counted in tablets: a box of 100 for 123.45 is 1.2345 for one. */
const PARTS_OF_A_RUPEE = 10_000;

export function readUnitCost({ unitCost }) {
  readPrice(unitCost ?? 0, 'Price');
  return Math.round(Number(unitCost ?? 0) * PARTS_OF_A_RUPEE) / PARTS_OF_A_RUPEE;
}

/** What a line comes to, in whole paisa. */
export const lineCost = ({ quantity, unitCost }) => Math.round((quantity * Math.round(Number(unitCost) * PARTS_OF_A_RUPEE)) / 100);

const name = { select: { name: true } };
export const medicineName = { select: { id: true, name: true, strength: true, form: true } };

const orderSelect = {
  id: true, orderNo: true, status: true, note: true, closeReason: true, createdAt: true, closedAt: true,
  supplier: { select: { id: true, name: true, phone: true, email: true, address: true, panVat: true } },
  createdBy: name,
  closedBy: name,
  lines: { select: { id: true, quantity: true, unitCost: true, received: true, medicine: medicineName }, orderBy: { id: 'asc' } },
};

function toOrder({ createdBy, closedBy, lines, ...order }) {
  return {
    ...order,
    createdBy: createdBy.name,
    closedBy: closedBy?.name ?? null,
    total: toRupees(lines.reduce((sum, line) => sum + lineCost(line), 0)),
    lines: lines.map((line) => ({ ...line, unitCost: Number(line.unitCost) })),
  };
}

/** `status` is one status, or OPEN for everything still expected. */
export async function listPurchases(user, query) {
  const supplierId = Number(query.supplierId);
  const filter = { hospitalId: user.hospitalId, ...(isId(supplierId) ? { supplierId } : {}) };
  const status = query.status === 'OPEN' ? { in: OPEN } : Object.hasOwn(PurchaseStatus, query.status ?? '') ? query.status : undefined;
  const where = { ...filter, ...(status ? { status } : {}) };
  const [page, groups] = await Promise.all([
    paginate(query, {
      count: () => prisma.purchaseOrder.count({ where }),
      find: (range) => prisma.purchaseOrder.findMany({ where, ...range, select: orderSelect, orderBy: { id: 'desc' } }),
    }),
    prisma.purchaseOrder.groupBy({ by: ['status'], where: filter, _count: { _all: true } }),
  ]);
  return { ...page, rows: page.rows.map(toOrder), counts: Object.fromEntries(groups.map((group) => [group.status, group._count._all])) };
}

export async function getPurchase(user, id) {
  const [order, hospital] = await Promise.all([
    prisma.purchaseOrder.findFirst({
      where: { id, hospitalId: user.hospitalId },
      select: { ...orderSelect, deliveries: { select: { id: true, deliveryNo: true, invoiceNo: true, total: true, createdAt: true }, orderBy: { id: 'asc' } } },
    }),
    readLetterhead(user.hospitalId),
  ]);
  if (!order) throw ApiError.notFound('Order not found');
  return {
    ...toOrder(order),
    deliveries: order.deliveries.map((delivery) => ({ ...delivery, total: Number(delivery.total) })),
    hospital,
  };
}

/** Active medicines of this hospital, by id. Used for orders and for deliveries. */
export async function readMedicines(hospitalId, ids) {
  const medicines = await prisma.medicine.findMany({ where: { id: { in: ids }, hospitalId }, select: { id: true, name: true, strength: true } });
  if (medicines.length !== new Set(ids).size) throw ApiError.badRequest('One of these medicines is not on your list');
  return new Map(medicines.map((medicine) => [medicine.id, medicine]));
}

export function readLines(raw) {
  if (!Array.isArray(raw) || !raw.length) throw ApiError.badRequest('Add at least one medicine');
  if (raw.length > MAX_LINES) throw ApiError.badRequest(`Use at most ${MAX_LINES} lines`);
  return raw;
}

/** The same order sent twice (the same `requestKey`) is made once. */
export async function createPurchase(user, body) {
  const { hospitalId } = user;
  const requestKey = readText(body, 'requestKey', 'The order key', { maxLength: 64, required: true });
  const note = readText(body, 'note', 'Note', { maxLength: 255 });
  const supplierId = readId(body.supplierId, 'Choose a supplier');
  const lines = readLines(body.lines).map((line) => ({
    medicineId: readId(line?.medicineId, 'Choose a medicine on every line'),
    quantity: readWholeNumber(line.quantity, 'Quantity', { min: 1, max: 1_000_000 }),
    unitCost: readUnitCost(line),
  }));
  if (new Set(lines.map((line) => line.medicineId)).size !== lines.length) throw ApiError.badRequest('The same medicine is on two lines');
  const [supplier] = await Promise.all([findSupplier(hospitalId, supplierId), readMedicines(hospitalId, lines.map((line) => line.medicineId))]);
  if (!supplier.isActive) throw ApiError.badRequest(`${supplier.name} is turned off`);

  const made = () => prisma.purchaseOrder.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { id: true } });
  let order = await made();
  if (!order) {
    try {
      order = await prisma.$transaction(async (tx) => {
        const { lastPurchaseNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastPurchaseNo: { increment: 1 } }, select: { lastPurchaseNo: true } });
        return tx.purchaseOrder.create({ data: { hospitalId, orderNo: lastPurchaseNo, supplierId, note, requestKey, createdById: user.id, lines: { create: lines } }, select: { id: true } });
      });
    } catch (error) {
      order = error.code === 'P2002' ? await made() : null;
      if (!order) throw error;
    }
  }
  return getPurchase(user, order.id);
}

/** Lock an order that still expects something. */
export async function lockOpenPurchase(tx, user, id) {
  const [order] = await tx.$queryRaw`SELECT id, status, supplier_id AS "supplierId", order_no AS "orderNo" FROM purchase_orders WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
  if (!order) throw ApiError.notFound('Order not found');
  if (!OPEN.includes(order.status)) throw ApiError.conflict('This order is already finished.', { code: 'ORDER_FINISHED' });
  return order;
}

/** Nothing more is expected. Cancelled if nothing came, closed if only part did. */
export async function closePurchase(user, id, body) {
  const closeReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await prisma.$transaction(async (tx) => {
    const { status } = await lockOpenPurchase(tx, user, id);
    await tx.purchaseOrder.update({
      where: { id },
      data: { status: status === 'ORDERED' ? 'CANCELLED' : 'CLOSED', closeReason, closedAt: new Date(), closedById: user.id },
    });
  });
  return getPurchase(user, id);
}
