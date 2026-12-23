import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { isDay, onDay } from '../../utils/localTime.js';
import { orderedBefore } from '../../utils/orderedBefore.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readId, saidAnyway } from '../../utils/readBody.js';
import { getBill, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { getImagingOrder, linesOf as imagingLines, orderSelect as imagingSelect, prepareImagingOrder, toOrder as toImagingOrder } from './imagingOrder.service.js';
import { getLabOrder, linesOf as labLines, orderSelect as labSelect, prepareLabOrder, toOrder as toLabOrder } from './labOrder.service.js';
import { readLetterhead } from './letterhead.service.js';
import { findPackage } from './package.service.js';
import { getPatient, searchPatients, toPatient } from './patient.service.js';
import { patientsOf } from './patientAccess.service.js';
import { assertAlive } from './patientBooking.service.js';

/**
 * Check-up packages that were sold. A sale is an ordinary bill with an ordinary laboratory
 * and radiology order, made and paid in one transaction; from then on each goes its own
 * way, a refund included. The sale only remembers that they belong together.
 */

// -----------------------------------------------------------------------------
// Selling one
// -----------------------------------------------------------------------------

/** All parts at today's list prices, and the difference to the package's price as the discount. */
async function prepareSale(user, item, patientId, body) {
  const idsOf = (kind) => item.parts.filter((part) => part.kind === kind).map((part) => part.id);
  const [testIds, studyIds] = [idsOf('LAB'), idsOf('IMAGING')];
  const more = { note: `Package: ${item.name}`, anyway: body.anyway };
  const [lab, imaging] = await Promise.all([
    testIds.length ? prepareLabOrder(user, { patientId }, { testIds, ...more }) : null,
    studyIds.length ? prepareImagingOrder(user, { patientId }, { studyIds, ...more }) : null,
  ]);
  const bill = await prepareBill(user, {
    patientId,
    payment: { ...body.payment, services: item.parts.filter((part) => part.kind === 'SERVICE').map((part) => ({ serviceId: part.id, quantity: part.quantity })) },
    otherLines: [...labLines(lab?.tests ?? []), ...imagingLines(imaging?.studies ?? [])],
    // If the parts cost less today than the package, that is what the patient pays.
    discountOf: (subtotal) => {
      const discount = toRupees(Math.max(0, toPaisa(subtotal) - toPaisa(item.price)));
      return { discount, discountReason: discount > 0 ? item.name : null, insuranceId: null };
    },
  });
  return { lab, imaging, bill };
}

/** The bill was worked out before the examinations were ordered: each of its lines gets its own. */
async function withExaminations(tx, bill, orderId) {
  const ordered = await tx.imagingOrderStudy.findMany({ where: { orderId }, select: { id: true, name: true } });
  const lines = bill.data.lines.create.map((line) => (line.kind === 'IMAGING' ? { ...line, orderStudyId: ordered.find((study) => study.name === line.description).id } : line));
  return { ...bill, data: { ...bill.data, lines: { create: lines } } };
}

/** The bill of this payment is there already: it has to be this sale, and not one that was sent before it. */
async function assertSameSale(billId, { patientId, packageId }) {
  const sale = await prisma.packageSale.findUnique({ where: { billId }, select: { patientId: true, packageId: true, name: true, patient: { select: { name: true } } } });
  if (sale?.patientId === patientId && sale.packageId === packageId) return;
  throw ApiError.conflict(`${sale ? `The payment before went through: ${sale.name} for ${sale.patient.name}` : 'This payment was already used for another bill'}. Close this and start again.`, { code: 'ALREADY_SENT' });
}

/**
 * Sell a package: `{ patientId, packageId, seenAt, payment, anyway }`. `seenAt` is the
 * package's `updatedAt` as the desk saw it: the price can be the same and what is in it not.
 */
export async function sellPackage(user, body) {
  const patientId = readId(body.patientId, 'Choose a patient');
  const packageId = readId(body.packageId, 'Choose a package');
  const payment = body.payment && typeof body.payment === 'object' ? body.payment : {};
  const bill = await oncePerPayment(user, payment, {
    repeated: async (earlier) => {
      await assertSameSale(earlier.id, { patientId, packageId });
      return getBill(user, earlier.id);
    },
    write: async () => {
      if (Number(payment.discount) > 0 || payment.insuranceId) throw ApiError.badRequest('A package already has its price. No other discount goes with it.');
      if (payment.services?.length) throw ApiError.badRequest('Put other services on a bill of their own');
      const [patient, item] = await Promise.all([getPatient(user.hospitalId, patientId), findPackage(user.hospitalId, packageId)]);
      if (!item.isActive) throw ApiError.conflict(`${item.name} is no longer sold.`, { code: 'PACKAGE_CHANGED' });
      if (!item.canSell) throw ApiError.conflict(`${item.name} can't be sold: ${item.notInUse.join(', ')} ${item.notInUse.length > 1 ? 'are' : 'is'} no longer in use. An admin has to change the package first.`, { code: 'PACKAGE_CHANGED' });
      if (body.seenAt !== item.updatedAt.toISOString()) throw ApiError.conflict(`${item.name} has just been changed. Look at what is in it now.`, { code: 'PACKAGE_CHANGED' });

      const sale = await prepareSale(user, item, patient.id, { ...body, payment });
      const id = await prisma.$transaction(async (tx) => {
        await startBill(tx, sale.bill);
        await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patient.id} FOR NO KEY UPDATE`;
        await assertAlive(tx, patient.id);
        if (!saidAnyway(body, 'ALREADY_ORDERED')) {
          // Both at once: whoever says "anyway" to it has read all of it.
          const before = [...((await sale.lab?.before(tx)) ?? []), ...((await sale.imaging?.before(tx)) ?? [])];
          if (before.length) throw orderedBefore(before);
        }
        const labOrderId = (await sale.lab?.write(tx)) ?? null;
        const imagingOrderId = (await sale.imaging?.write(tx)) ?? null;
        const billId = await issueBill(tx, imagingOrderId ? await withExaminations(tx, sale.bill, imagingOrderId) : sale.bill);
        const paid = { paidBillId: billId, status: 'WAITING' };
        if (labOrderId) await tx.labOrder.update({ where: { id: labOrderId }, data: paid });
        if (imagingOrderId) await tx.imagingOrder.update({ where: { id: imagingOrderId }, data: paid });
        await tx.packageSale.create({
          data: { hospitalId: user.hospitalId, packageId, patientId: patient.id, name: item.name, note: item.note, billId, labOrderId, imagingOrderId, soldById: user.id },
        });
        return billId;
      });
      return getBill(user, id);
    },
  });
  return { bill, sale: await getSale(user, bill.package.id) };
}

// -----------------------------------------------------------------------------
// What was sold
// -----------------------------------------------------------------------------

const can = (user, code) => permissionsOf(user.role).includes(code);
const isDoctor = (user) => can(user, 'consultation:write');
/** The laboratory follows its part of a package, radiology its own; doctors and the desk both. */
const seesLab = (user) => can(user, 'lab:view') || isDoctor(user);
const seesImaging = (user) => can(user, 'imaging:view') || isDoctor(user);

function visibleTo(user) {
  if (isDoctor(user)) return { hospitalId: user.hospitalId, patient: patientsOf(user) };
  if (!seesImaging(user)) return { hospitalId: user.hospitalId, labOrderId: { not: null } };
  if (!seesLab(user)) return { hospitalId: user.hospitalId, imagingOrderId: { not: null } };
  return { hospitalId: user.hospitalId };
}

const reported = { _count: { select: { reports: true } } };
const saleSelect = {
  id: true,
  name: true,
  note: true,
  createdAt: true,
  patient: { select: { id: true, patientNo: true, name: true, gender: true, phone: true, dateOfBirth: true, diedAt: true } },
  soldBy: { select: { name: true } },
  bill: { select: { id: true, billNo: true, total: true, refund: { select: { createdAt: true } } } },
  labOrder: { select: { id: true, status: true, tests: { select: reported } } },
  imagingOrder: { select: { id: true, status: true, studies: { select: { takenAt: true, ...reported } } } },
};

/** How far one order is: how many of what was ordered have a report. */
const toProgress = (order, items) => order && { id: order.id, status: order.status, count: items.length, ready: items.filter((item) => item._count.reports > 0).length };

/** How far the whole package is. What was cancelled is not waited for. */
function statusOf(refund, labOrder, imagingOrder) {
  if (refund) return 'REFUNDED';
  const orders = [labOrder, imagingOrder].filter(Boolean);
  const open = orders.filter((order) => order.status !== 'CANCELLED');
  if (!orders.length) return 'NOTHING_TO_WAIT_FOR';
  if (!open.length) return 'CANCELLED';
  if (open.every((order) => order.status === 'DONE')) return 'READY';
  const hasStarted = open.some((order) => order.status !== 'WAITING' || order.studies?.some((study) => study.takenAt || study._count.reports) || order.tests?.some((test) => test._count.reports));
  return hasStarted ? 'STARTED' : 'WAITING';
}

/** Never what was ordered or found: that is only in getSale(), for whom the orders themselves show it to. */
function toSale(user, { patient, soldBy, bill, labOrder, imagingOrder, ...sale }) {
  return {
    ...sale,
    patient: toPatient(patient),
    soldBy: soldBy.name,
    status: statusOf(bill.refund, labOrder, imagingOrder),
    bill: can(user, 'bill:view') ? { id: bill.id, billNo: bill.billNo, total: Number(bill.total) } : null,
    lab: seesLab(user) ? toProgress(labOrder, labOrder?.tests ?? []) : null,
    imaging: seesImaging(user) ? toProgress(imagingOrder, imagingOrder?.studies ?? []) : null,
    // The paper of somebody who sees only their half has to say so.
    isWhole: (!labOrder || seesLab(user)) && (!imagingOrder || seesImaging(user)),
  };
}

/** Newest first, by day, by patient (`patientId`) and by a patient's name, phone or number (`search`). */
export async function listSales(user, query) {
  const patientId = Number(query.patientId);
  const where = {
    AND: [
      visibleTo(user),
      { patient: searchPatients(query) },
      ...(isDay(query.day) ? [{ createdAt: onDay(query.day) }] : []),
      ...(query.patientId ? [{ patientId: isId(patientId) ? patientId : 0 }] : []),
    ],
  };
  const page = await paginate(query, {
    count: () => prisma.packageSale.count({ where }),
    find: (range) => prisma.packageSale.findMany({ where, ...range, select: saleSelect, orderBy: { id: 'desc' } }),
  });
  return { ...page, rows: page.rows.map((sale) => toSale(user, sale)) };
}

/**
 * One sale with its orders, for the paper with everything on it. Each order as this person
 * sees it anyway: doctors with the results, as in the patient's record; the laboratory and
 * radiology their own; the desk only names.
 */
export async function getSale(user, id) {
  const sale = await prisma.packageSale.findFirst({ where: { AND: [visibleTo(user), { id }] }, select: saleSelect });
  if (!sale) throw ApiError.notFound('Package not found');
  const asDoctor = (table, select, toOrder, view) => async (orderId) => toOrder(await prisma[table].findUnique({ where: { id: orderId }, select }), view);
  const readLab = isDoctor(user) ? asDoctor('labOrder', labSelect, toLabOrder, 'lab') : (orderId) => getLabOrder(user, orderId);
  const readImaging = isDoctor(user) ? asDoctor('imagingOrder', imagingSelect, toImagingOrder, 'report') : (orderId) => getImagingOrder(user, orderId);
  const [labOrder, imagingOrder, hospital] = await Promise.all([
    sale.labOrder && seesLab(user) ? readLab(sale.labOrder.id) : null,
    sale.imagingOrder && seesImaging(user) ? readImaging(sale.imagingOrder.id) : null,
    readLetterhead(user.hospitalId),
  ]);
  return { ...toSale(user, sale), labOrder, imagingOrder, hospital };
}
