import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { readMethod } from '../../utils/paymentMethod.js';
import { readChoice, readDay, readEmail, readFields, readFlag, readPrice, readText } from '../../utils/readBody.js';
import { assertBooksOpen } from './ledger.service.js';

/** Who medicines are bought from, what is owed to each, and paying them. */

const HISTORY_LENGTH = 200;

const supplierSelect = { id: true, name: true, contact: true, phone: true, email: true, address: true, panVat: true, isActive: true };
const name = { select: { name: true } };

/** Suppliers with what is owed to each: deliveries less payments and credits. Below zero, they were paid in advance. */
async function withOwed(suppliers) {
  const supplierId = { in: suppliers.map((supplier) => supplier.id) };
  const [delivered, paid] = await Promise.all([
    prisma.delivery.groupBy({ by: ['supplierId'], where: { supplierId }, _sum: { total: true } }),
    prisma.supplierPayment.groupBy({ by: ['supplierId'], where: { supplierId, cancelledAt: null }, _sum: { amount: true } }),
  ]);
  const owed = new Map(delivered.map((row) => [row.supplierId, toPaisa(row._sum.total)]));
  for (const row of paid) owed.set(row.supplierId, (owed.get(row.supplierId) ?? 0) - toPaisa(row._sum.amount));
  return suppliers.map((supplier) => ({ ...supplier, owed: toRupees(owed.get(supplier.id) ?? 0) }));
}

export async function listSuppliers(hospitalId, query) {
  const search = query.search?.toString().trim();
  const where = {
    hospitalId,
    ...(query.active === 'true' ? { isActive: true } : {}),
    ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.supplier.count({ where }),
    find: (range) => prisma.supplier.findMany({ where, ...range, select: supplierSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }] }),
  });
  return { ...page, rows: await withOwed(page.rows) };
}

export async function findSupplier(hospitalId, id, message = 'Supplier not found') {
  const supplier = await prisma.supplier.findFirst({ where: { id, hospitalId }, select: supplierSelect });
  if (!supplier) throw ApiError.notFound(message);
  return supplier;
}

export const SUPPLIER_FIELDS = {
  name: (body) => readText(body, 'name', 'Name', { maxLength: 200, required: true }),
  contact: (body) => readText(body, 'contact', 'Contact person', { maxLength: 120 }),
  phone: (body) => readText(body, 'phone', 'Phone', { maxLength: 50 }),
  email: (body) => readText(body, 'email', 'Email', { maxLength: 255 }) && readEmail(body),
  address: (body) => readText(body, 'address', 'Address', { maxLength: 255 }),
  panVat: (body) => readText(body, 'panVat', 'PAN or VAT number', { maxLength: 30 }),
};

async function readSupplier(hospitalId, body, exceptId) {
  const data = readFields(SUPPLIER_FIELDS, body);
  const taken = await prisma.supplier.findFirst({
    where: { hospitalId, name: { equals: data.name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('There is already a supplier with this name');
  return data;
}

export async function createSupplier(hospitalId, body) {
  const data = await readSupplier(hospitalId, body);
  return { ...(await prisma.supplier.create({ data: { ...data, hospitalId }, select: supplierSelect })), owed: 0 };
}

/** Change a supplier, or only `isActive`. */
export async function updateSupplier(hospitalId, id, body) {
  await findSupplier(hospitalId, id);
  const data = body.name === undefined ? { isActive: readFlag(body.isActive, 'isActive') } : await readSupplier(hospitalId, body, id);
  const [supplier] = await withOwed([await prisma.supplier.update({ where: { id }, data, select: supplierSelect })]);
  return supplier;
}

/** A supplier with everything that changed what is owed, newest first. */
export async function getSupplier(hospitalId, id) {
  const [supplier] = await withOwed([await findSupplier(hospitalId, id)]);
  const latest = { orderBy: { id: 'desc' }, take: HISTORY_LENGTH };
  const [deliveries, payments] = await Promise.all([
    prisma.delivery.findMany({
      where: { supplierId: id },
      select: { id: true, deliveryNo: true, invoiceNo: true, invoicedOn: true, total: true, createdAt: true, createdBy: name },
      ...latest,
    }),
    prisma.supplierPayment.findMany({
      where: { supplierId: id },
      select: { id: true, kind: true, amount: true, method: true, reference: true, paidOn: true, note: true, createdAt: true, createdBy: name, cancelledAt: true, cancelReason: true, cancelledBy: name },
      ...latest,
    }),
  ]);
  return {
    ...supplier,
    deliveries: deliveries.map(({ createdBy, ...row }) => ({ ...row, total: Number(row.total), invoicedOn: fromDateColumn(row.invoicedOn), createdBy: createdBy.name })),
    payments: payments.map(({ createdBy, cancelledBy, ...row }) => ({ ...row, amount: Number(row.amount), paidOn: fromDateColumn(row.paidOn), createdBy: createdBy.name, cancelledBy: cancelledBy?.name ?? null })),
  };
}

/** Pay a supplier, or write down a credit they gave. The same one sent twice counts once. */
export async function paySupplier(user, supplierId, body) {
  await findSupplier(user.hospitalId, supplierId);
  const kind = readChoice(body.kind ?? 'PAID', ['PAID', 'CREDIT'], 'Choose whether this is a payment or a credit');
  const amount = readPrice(body.amount, 'The amount', 100_000_000);
  if (!amount) throw ApiError.badRequest('Enter the amount');
  const paidOn = readDay(body.paidOn ?? localDay(), 'The date');
  if (paidOn > localDay()) throw ApiError.badRequest("The date can't be in the future");
  const requestKey = readText(body, 'requestKey', 'The payment key', { maxLength: 64, required: true });
  const data = {
    hospitalId: user.hospitalId,
    supplierId,
    kind,
    amount,
    method: kind === 'PAID' ? readMethod(body.method) : null,
    reference: readText(body, 'reference', 'Reference', { maxLength: 100 }),
    paidOn: toDateColumn(paidOn),
    note: readText(body, 'note', 'Note', { maxLength: 255, required: kind === 'CREDIT' }),
    requestKey,
    createdById: user.id,
  };
  await prisma.$transaction(async (tx) => {
    await assertBooksOpen(tx, user.hospitalId, paidOn);
    await tx.supplierPayment.createMany({ data: [data], skipDuplicates: true });
  });
  return getSupplier(user.hospitalId, supplierId);
}

/** A payment entered by mistake: it stays to be seen, and counts for nothing. */
export async function cancelSupplierPayment(user, supplierId, paymentId, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const { count } = await prisma.supplierPayment.updateMany({
    where: { id: paymentId, supplierId, hospitalId: user.hospitalId, cancelledAt: null },
    data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason },
  });
  if (!count) throw ApiError.notFound('This payment was not found, or is already cancelled');
  return getSupplier(user.hospitalId, supplierId);
}
