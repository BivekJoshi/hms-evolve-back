import { ImagingStatus } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill } from '../../utils/billMath.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readId, readText } from '../../utils/readBody.js';
import { getBill, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { getPatient } from './patient.service.js';
import { addCharges, assertAccountOpen, assertAdmitted, cancelCharges, currentStaySelect, lockStay, whereNow } from './stayAccount.service.js';

/**
 * X-ray and scan orders. They travel like lab orders (labOrder.service.js): made
 * by a doctor or the front desk, paid before the pictures are taken or put on a
 * hospital stay's account. Pictures and reports are imagingWork.service.js.
 *
 * What each person sees is decided in toOrder(), the same three ways:
 *   'report'  everything: radiology, and the doctor
 *   'names'   what was ordered: the front desk, for orders it made itself
 *   'amounts' only how many and what they cost, for what a doctor ordered
 */

const MAX_STUDIES = 10;
const OPEN = ['UNPAID', 'WAITING', 'TAKEN'];

export const orderSelect = {
  id: true,
  appointmentId: true,
  admissionId: true,
  isUrgent: true,
  note: true,
  status: true,
  cancelReason: true,
  createdAt: true,
  doneAt: true,
  patient: { select: { id: true, patientNo: true, name: true, gender: true, phone: true, dateOfBirth: true, admissions: currentStaySelect } },
  orderedBy: { select: { name: true, role: true } },
  paidBill: { select: { id: true, billNo: true, total: true } },
  hospital: { select: { ...letterheadSelect, taxRules: { where: { isActive: true }, select: { name: true, ratePercent: true, appliesTo: true } } } },
  studies: {
    select: {
      id: true,
      name: true,
      kind: true,
      price: true,
      takenAt: true,
      takenNote: true,
      takenBy: { select: { name: true } },
      study: { select: { preparation: true } },
      reports: {
        select: { version: true, findings: true, impression: true, readBy: true, reason: true, createdAt: true, writtenBy: { select: { name: true } } },
        orderBy: { version: 'desc' },
      },
    },
    orderBy: { id: 'asc' },
  },
};

const linesOf = (studies) => studies.map((study) => ({ kind: 'IMAGING', description: study.name, quantity: 1, unitPrice: Number(study.price) }));

const toReport = ({ writtenBy, ...report }) => ({ ...report, writtenBy: writtenBy.name });

/** An order as far as `view` allows; see the top of this file. */
export function toOrder({ hospital, orderedBy, paidBill, studies, note, patient: { admissions, ...patient }, ...order }, view) {
  const base = {
    ...order,
    patient: { ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) },
    stay: whereNow(admissions),
    orderedBy: orderedBy.name,
    paidBill: paidBill && { ...paidBill, total: Number(paidBill.total) },
    studyCount: studies.length,
    amountDue: order.status === 'UNPAID' ? calculateBill(linesOf(studies), hospital.taxRules).total : 0,
  };
  if (view === 'amounts') return { ...base, studies: studies.map(({ id, price }) => ({ id, name: 'X-ray or scan', price: Number(price) })) };
  const named = studies.map(({ study, reports, takenBy, takenNote, ...item }) => ({ ...item, price: Number(item.price), preparation: study.preparation }));
  if (view === 'names') return { ...base, note, studies: named };
  return {
    ...base,
    note,
    // For the printed report.
    hospital: toLetterhead(hospital),
    studies: studies.map(({ takenBy, takenNote, reports }, i) => {
      const [report, ...replaced] = reports.map(toReport);
      return { ...named[i], takenBy: takenBy?.name ?? null, takenNote, report: report ?? null, replaced };
    }),
  };
}

function viewOf(user, order) {
  if (permissionsOf(user.role).includes('imaging:work')) return 'report';
  return permissionsOf(order.orderedBy.role).includes('consultation:write') ? 'amounts' : 'names';
}

export async function getImagingOrder(user, id) {
  const order = await prisma.imagingOrder.findFirst({ where: { id, hospitalId: user.hospitalId }, select: orderSelect });
  if (!order) throw notFound();
  return toOrder(order, viewOf(user, order));
}

/** Orders by status and patient. Open ones: urgent first, then whoever has waited longest. Finished ones: latest first. */
export async function listImagingOrders(user, query) {
  const status = Object.hasOwn(ImagingStatus, query.status ?? '') ? query.status : null;
  const search = query.search?.toString().trim();
  const number = Number(search);
  const where = {
    hospitalId: user.hospitalId,
    ...(search
      ? {
          patient: {
            OR: [{ name: { contains: search, mode: 'insensitive' } }, { phone: { contains: search } }, ...(isId(number) ? [{ patientNo: number }] : [])],
          },
        }
      : {}),
  };
  const shown = { ...where, ...(status ? { status } : {}) };

  const [page, groups] = await Promise.all([
    paginate(query, {
      count: () => prisma.imagingOrder.count({ where: shown }),
      find: (range) =>
        prisma.imagingOrder.findMany({
          where: shown,
          ...range,
          select: orderSelect,
          orderBy: OPEN.includes(status) ? [{ isUrgent: 'desc' }, { id: 'asc' }] : [{ id: 'desc' }],
        }),
    }),
    prisma.imagingOrder.groupBy({ by: ['status'], where, _count: { _all: true } }),
  ]);
  return {
    ...page,
    // A list needs no reports, whoever is looking.
    rows: page.rows.map((order) => toOrder(order, viewOf(user, order) === 'amounts' ? 'amounts' : 'names')),
    counts: Object.fromEntries(groups.map((group) => [group.status, group._count._all])),
  };
}

/** A patient's orders as the doctor reads them: all of one visit or stay (`here`), and finished ones from any other time. */
export async function readForDoctor(hospitalId, patientId, here) {
  const orders = await prisma.imagingOrder.findMany({
    where: { hospitalId, patientId, status: { not: 'CANCELLED' }, OR: [here, { status: 'DONE' }] },
    select: orderSelect,
    orderBy: { id: 'desc' },
    take: 20,
  });
  return orders.map((order) => toOrder(order, 'report'));
}

// -----------------------------------------------------------------------------
// Ordering, paying, cancelling
// -----------------------------------------------------------------------------

/** Order examinations for a patient. With `admissionId` they go on that stay's account, unpaid. */
export async function createImagingOrder(user, { patientId, appointmentId = null, admissionId = null }, body) {
  const ids = [...new Set(Array.isArray(body.studyIds) ? body.studyIds : [])];
  if (!ids.length || !ids.every(isId)) throw ApiError.badRequest('Choose at least one examination');
  if (ids.length > MAX_STUDIES) throw ApiError.badRequest(`Order at most ${MAX_STUDIES} examinations at once`);
  const note = readText(body, 'note', 'The note for radiology', { maxLength: 500 });

  const studies = await prisma.imagingStudy.findMany({ where: { id: { in: ids }, hospitalId: user.hospitalId, isActive: true }, orderBy: { name: 'asc' } });
  if (studies.length !== ids.length) throw ApiError.badRequest('An examination is no longer offered. Choose again.');
  const isFree = studies.every((study) => Number(study.price) === 0);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`; // two clicks, or two people, take turns
    if (admissionId) assertAdmitted(await lockStay(tx, user, admissionId));
    const pending = await tx.imagingOrderStudy.findFirst({
      where: { studyId: { in: ids }, order: { patientId, status: { in: OPEN } }, reports: { none: {} } },
      select: { name: true },
    });
    if (pending) throw ApiError.conflict(`${pending.name} is already ordered for this patient.`, { code: 'ALREADY_ORDERED' });
    const { id } = await tx.imagingOrder.create({
      data: {
        hospitalId: user.hospitalId,
        patientId,
        appointmentId,
        admissionId,
        orderedById: user.id,
        isUrgent: body.isUrgent === true,
        note,
        status: isFree || admissionId ? 'WAITING' : 'UNPAID',
        studies: { create: studies.map(({ id: studyId, name, kind, price }) => ({ studyId, name, kind, price })) },
      },
      select: { id: true },
    });
    if (admissionId) await addCharges(tx, user, admissionId, linesOf(studies), { imagingOrderId: id });
    return id;
  });
}

/** The front desk's own order, for someone sent from elsewhere. */
export async function orderAtDesk(user, body) {
  const patient = await getPatient(user.hospitalId, readId(body.patientId, 'Choose a patient'));
  return getImagingOrder(user, await createImagingOrder(user, { patientId: patient.id }, body));
}

/** Take the payment. From then on radiology may take the pictures. */
export async function payImagingOrder(user, id, payment) {
  const bill = await oncePerPayment(user, payment, {
    repeated: (earlier) => earlier,
    write: async () => {
      const order = await prisma.imagingOrder.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { ...orderSelect, patientId: true } });
      if (!order) throw notFound();
      if (order.status !== 'UNPAID') throw notPayable(order);
      const prepared = await prepareBill(user, {
        patientId: order.patientId,
        appointmentId: order.appointmentId,
        otherLines: linesOf(order.studies),
        payment,
      });
      const billId = await prisma.$transaction(async (tx) => {
        await startBill(tx, prepared);
        const [now] = await tx.$queryRaw`SELECT status FROM imaging_orders WHERE id = ${id} FOR UPDATE`;
        if (now.status !== 'UNPAID') throw notPayable(now);
        const newId = await issueBill(tx, prepared);
        await tx.imagingOrder.update({ where: { id }, data: { paidBillId: newId, status: 'WAITING' } });
        return newId;
      });
      return getBill(user, billId);
    },
  });
  return { bill, order: await getImagingOrder(user, id) };
}

/** Ordered before the patient was admitted: pay for it with the stay instead. */
export async function putImagingOnStay(user, id) {
  const order = await prisma.imagingOrder.findFirst({ where: { id, hospitalId: user.hospitalId }, select: orderSelect });
  if (!order) throw notFound();
  const stay = whereNow(order.patient.admissions);
  if (!stay) throw ApiError.conflict('This patient is not admitted, so this is paid for now.', { code: 'NOT_ADMITTED' });
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, stay.id));
    const [now] = await tx.$queryRaw`SELECT status FROM imaging_orders WHERE id = ${id} FOR UPDATE`;
    if (now.status !== 'UNPAID') throw notPayable(now);
    await tx.imagingOrder.update({ where: { id }, data: { admissionId: stay.id, status: 'WAITING' } });
    await addCharges(tx, user, stay.id, linesOf(order.studies), { imagingOrderId: id });
  });
  return getImagingOrder(user, id);
}

export const notFound = () => ApiError.notFound('Radiology order not found');

const notPayable = ({ status }) =>
  ApiError.conflict(status === 'CANCELLED' ? 'This order was cancelled.' : 'This order has already been paid for.', { code: 'NOT_PAYABLE' });

/** Cancel before any picture is taken. A doctor can cancel only their own orders. What was paid is refunded separately. */
export async function cancelImagingOrder(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const own = permissionsOf(user.role).includes('consultation:write') ? { orderedById: user.id } : {};
  const where = { id, hospitalId: user.hospitalId, ...own };
  const found = await prisma.imagingOrder.findFirst({ where, select: { admissionId: true } });
  if (!found) throw notFound();
  await prisma.$transaction(async (tx) => {
    if (found.admissionId) assertAccountOpen(await lockStay(tx, user, found.admissionId));
    await tx.$queryRaw`SELECT id FROM imaging_orders WHERE id = ${id} FOR UPDATE`;
    const order = await tx.imagingOrder.findFirst({ where, select: { status: true, admissionId: true, studies: { select: { takenAt: true } } } });
    if (order.admissionId !== found.admissionId) throw ApiError.conflict('This order has just changed. Try again.', { code: 'CHANGED' });
    if (order.status === 'CANCELLED') throw ApiError.conflict('This order is already cancelled.', { code: 'CANCELLED' });
    if (order.studies.some((study) => study.takenAt)) throw ApiError.conflict('Radiology has already started on this order.', { code: 'RADIOLOGY_WORKING' });
    await tx.imagingOrder.update({ where: { id }, data: { status: 'CANCELLED', cancelReason } });
    await cancelCharges(tx, user, { imagingOrderId: id }, cancelReason);
  });
}
