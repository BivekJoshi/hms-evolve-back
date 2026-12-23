import { ImagingStatus } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill } from '../../utils/billMath.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { beforeSelect, orderedBefore, sayBefore } from '../../utils/orderedBefore.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readId, readText, saidAnyway } from '../../utils/readBody.js';
import { tellOfUndone } from './appointment.service.js';
import { getBill, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { getPatient, searchPatients } from './patient.service.js';
import { assertAlive } from './patientBooking.service.js';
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

export const MAX_STUDIES = 10;
const OPEN = ['UNPAID', 'WAITING', 'TAKEN'];
const STANDS = { UNPAID: 'not paid yet', WAITING: 'waiting for the pictures', TAKEN: 'waiting for the report' };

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
  payLater: true,
  paidBill: { select: { id: true, billNo: true, total: true } },
  laterBill: { select: { id: true, billNo: true, total: true } },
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
        select: { version: true, findings: true, impression: true, readBy: true, readById: true, reason: true, createdAt: true, writtenBy: { select: { name: true } } },
        orderBy: { version: 'desc' },
      },
    },
    orderBy: { id: 'asc' },
  },
};

/** Ordered in an emergency, and not paid or on a stay's account yet: it is done all the same. */
export const owedNow = { payLater: true, paidBillId: null, laterBillId: null, admissionId: null, status: { not: 'CANCELLED' } };
const isOwed = ({ payLater, paidBill, paidBillId, laterBillId, admissionId, status }) => payLater && !paidBill && !paidBillId && !laterBillId && !admissionId && status !== 'CANCELLED';
const isPayable = (order) => order.status === 'UNPAID' || isOwed(order);

export const linesOf = (studies) => studies.map((study) => ({ kind: 'IMAGING', description: study.name, quantity: 1, unitPrice: Number(study.price) }));

/** The same for examinations of an order there is: each line knows its own, so that whoever reports it can get their share. */
export const orderedLinesOf = (studies) => linesOf(studies).map((line, index) => ({ ...line, orderStudyId: studies[index].id }));

const toReport = ({ writtenBy, ...report }) => ({ ...report, writtenBy: writtenBy.name });

/** An order as far as `view` allows; see the top of this file. */
export function toOrder({ hospital, orderedBy, paidBill: ownBill, laterBill, studies, note, patient: { admissions, ...patient }, ...order }, view) {
  const paidBill = ownBill ?? laterBill;
  const base = {
    ...order,
    patient: { ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) },
    stay: whereNow(admissions),
    orderedBy: orderedBy.name,
    paidBill: paidBill && { ...paidBill, total: Number(paidBill.total) },
    studyCount: studies.length,
    isOwed: isOwed({ ...order, paidBill }),
    amountDue: isPayable({ ...order, paidBill }) ? calculateBill(linesOf(studies), hospital.taxRules).total : 0,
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

/**
 * Orders by status and patient. Open ones: urgent first, then whoever has
 * waited longest. Finished and unpaid ones: latest first (see listLabOrders).
 */
export async function listImagingOrders(user, query) {
  const status = Object.hasOwn(ImagingStatus, query.status ?? '') ? query.status : null;
  const where = { hospitalId: user.hospitalId, patient: searchPatients(query) };
  const shown = { ...where, ...(status ? { status } : {}) };
  const isInWork = OPEN.includes(status) && status !== 'UNPAID';

  const [page, groups] = await Promise.all([
    paginate(query, {
      count: () => prisma.imagingOrder.count({ where: shown }),
      find: (range) =>
        prisma.imagingOrder.findMany({
          where: shown,
          ...range,
          select: orderSelect,
          orderBy: isInWork ? [{ isUrgent: 'desc' }, { id: 'asc' }] : [{ id: 'desc' }],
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

/** Check an order of examinations: `{ studies, before, write }`, as prepareLabOrder() does for tests. */
export async function prepareImagingOrder(user, { patientId, appointmentId = null, admissionId = null }, body) {
  const ids = [...new Set(Array.isArray(body.studyIds) ? body.studyIds : [])];
  if (!ids.length || !ids.every(isId)) throw ApiError.badRequest('Choose at least one examination');
  if (ids.length > MAX_STUDIES) throw ApiError.badRequest(`Order at most ${MAX_STUDIES} examinations at once`);
  const note = readText(body, 'note', 'The note for radiology', { maxLength: 500 });

  const studies = await prisma.imagingStudy.findMany({ where: { id: { in: ids }, hospitalId: user.hospitalId, isActive: true }, orderBy: { name: 'asc' } });
  if (studies.length !== ids.length) throw ApiError.badRequest('An examination is no longer offered. Choose again.');
  const isFree = studies.every((study) => Number(study.price) === 0);

  const before = async (tx) =>
    sayBefore(
      await tx.imagingOrderStudy.findMany({
        where: { studyId: { in: ids }, order: { patientId, status: { in: OPEN } }, reports: { none: {} } },
        select: beforeSelect,
        orderBy: { id: 'asc' },
      }),
      STANDS,
    );
  const write = async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`; // two clicks, or two people, take turns
    await assertAlive(tx, patientId);
    if (admissionId) assertAdmitted(await lockStay(tx, user, admissionId));
    // In an emergency the work comes first and the bill after.
    const payLater = !isFree && !admissionId && Boolean(appointmentId && (await tx.emergencyVisit.count({ where: { appointmentId } })));
    if (!saidAnyway(body, 'ALREADY_ORDERED')) {
      const pending = await before(tx);
      if (pending.length) throw orderedBefore(pending);
    }
    const { id, studies: ordered } = await tx.imagingOrder.create({
      data: {
        hospitalId: user.hospitalId,
        patientId,
        appointmentId,
        admissionId,
        orderedById: user.id,
        isUrgent: body.isUrgent === true,
        note,
        status: isFree || admissionId || payLater ? 'WAITING' : 'UNPAID',
        payLater,
        studies: { create: studies.map(({ id: studyId, name, kind, price }) => ({ studyId, name, kind, price })) },
      },
      select: { id: true, studies: { select: { id: true, name: true, price: true }, orderBy: { id: 'asc' } } },
    });
    if (admissionId) await addCharges(tx, user, admissionId, orderedLinesOf(ordered), { imagingOrderId: id });
    return id;
  };
  return { studies, before, write };
}

/** Order examinations for a patient; one still to be done is asked about first (orderedBefore). With `admissionId` they go on that stay's account, unpaid. */
export async function createImagingOrder(user, about, body) {
  const { write } = await prepareImagingOrder(user, about, body);
  return prisma.$transaction(write);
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
      if (!isPayable(order)) throw notPayable(order);
      const prepared = await prepareBill(user, {
        patientId: order.patientId,
        appointmentId: order.appointmentId,
        otherLines: orderedLinesOf(order.studies),
        payment,
      });
      const billId = await prisma.$transaction(async (tx) => {
        await startBill(tx, prepared);
        const now = await lockForPayment(tx, id);
        const newId = await issueBill(tx, prepared);
        await tx.imagingOrder.update({ where: { id }, data: { paidBillId: newId, status: now.status === 'UNPAID' ? 'WAITING' : now.status } });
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
    const now = await lockForPayment(tx, id);
    await tx.imagingOrder.update({ where: { id }, data: { admissionId: stay.id, status: now.status === 'UNPAID' ? 'WAITING' : now.status } });
    await addCharges(tx, user, stay.id, orderedLinesOf(order.studies), { imagingOrderId: id });
  });
  return getImagingOrder(user, id);
}

export const notFound = () => ApiError.notFound('Radiology order not found');

/** Lock it, and see that there is something to pay. */
async function lockForPayment(tx, id) {
  await tx.$queryRaw`SELECT id FROM imaging_orders WHERE id = ${id} FOR UPDATE`;
  const now = await tx.imagingOrder.findUnique({ where: { id }, select: { status: true, payLater: true, admissionId: true, paidBillId: true, laterBillId: true } });
  if (!isPayable(now)) throw notPayable(now);
  return now;
}

const notPayable = ({ status }) =>
  ApiError.conflict(status === 'CANCELLED' ? 'This order was cancelled.' : 'This order has already been paid for.', { code: 'NOT_PAYABLE' });

/** Cancel before any picture is taken. A doctor can cancel only their own orders. What was paid is refunded separately. */
export async function cancelImagingOrder(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const own = permissionsOf(user.role).includes('consultation:write') ? { orderedById: user.id } : {};
  const where = { id, hospitalId: user.hospitalId, ...own };
  const found = await prisma.imagingOrder.findFirst({ where, select: { admissionId: true, patient: { select: { name: true } }, paidBill: { select: { id: true, billNo: true } } } });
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
  if (found.paidBill) await tellOfUndone(user, found.patient.name, found.paidBill, 'examinations');
}
