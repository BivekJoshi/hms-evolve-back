import { LabOrderStatus } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill } from '../../utils/billMath.js';
import { rangeFor } from '../../utils/labRange.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readId, readText } from '../../utils/readBody.js';
import { getBill, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { controlProblems } from './labControl.service.js';
import { partSelect } from './labTest.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { getPatient } from './patient.service.js';
import { outsideLabs, sendOutSelect, toSendOut } from './sendOut.service.js';
import { addCharges, assertAccountOpen, assertAdmitted, cancelCharges, currentStaySelect, lockStay, whereNow } from './stayAccount.service.js';

/**
 * Lab orders: made by a doctor during a visit, or by the front desk for someone
 * who came only for tests; paid before a sample is taken, or for an admitted
 * patient put on the stay's account. Samples and results are labWork.service.js.
 *
 * What each person sees of an order is decided in one place, toOrder():
 *   'lab'     tests, ranges and results: the laboratory, and the doctor
 *   'names'   tests but no results: the front desk, for orders it made itself
 *   'amounts' only how many tests and what they cost: the front desk and the
 *             admin, for what a doctor ordered
 */

const MAX_TESTS = 30;
const OPEN = ['UNPAID', 'WAITING', 'SAMPLED'];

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
  orderedById: true,
  patient: { select: { id: true, patientNo: true, name: true, gender: true, phone: true, dateOfBirth: true, admissions: currentStaySelect } },
  orderedBy: { select: { name: true, role: true } },
  paidBill: { select: { id: true, billNo: true, total: true } },
  hospital: { select: { ...letterheadSelect, taxRules: { where: { isActive: true }, select: { name: true, ratePercent: true, appliesTo: true } } } },
  samples: {
    select: {
      id: true,
      type: true,
      sampleNo: true,
      takenAt: true,
      rejectedAt: true,
      rejectReason: true,
      takenBy: { select: { name: true } },
    },
    orderBy: { id: 'asc' },
  },
  sendOuts: { select: sendOutSelect, orderBy: { id: 'desc' } },
  tests: {
    select: {
      id: true,
      testId: true,
      name: true,
      sample: true,
      price: true,
      test: { select: { parts: { select: partSelect, orderBy: { position: 'asc' } } } },
      reports: {
        select: {
          version: true,
          reason: true,
          controlReason: true,
          createdAt: true,
          enteredBy: { select: { name: true } },
          critical: { select: { id: true, status: true, answeredAt: true, toldName: true, answer: true, answeredBy: { select: { name: true } } } },
          results: {
            select: { position: true, name: true, unit: true, value: true, low: true, high: true, normalText: true, flag: true, isCritical: true },
            orderBy: { position: 'asc' },
          },
        },
        orderBy: { version: 'desc' },
      },
    },
    orderBy: { id: 'asc' },
  },
};

const linesOf = (tests) => tests.map((test) => ({ kind: 'LAB', description: test.name, quantity: 1, unitPrice: Number(test.price) }));

const toReport = ({ enteredBy, results, critical, ...report }) => ({
  ...report,
  enteredBy: enteredBy.name,
  critical: critical && { ...critical, answeredBy: critical.answeredBy?.name ?? null },
  results: results.map((result) => ({ ...result, low: result.low && Number(result.low), high: result.high && Number(result.high) })),
});

/** An order as far as `view` allows; see the top of this file. */
export function toOrder({ hospital, orderedBy, paidBill, tests, samples, sendOuts, note, patient: { admissions, ...patient }, orderedById, ...order }, view) {
  const person = { ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) };
  const base = {
    ...order,
    patient: person,
    // Which bed to go to for the sample, and whose account it can go on.
    stay: whereNow(admissions),
    orderedBy: orderedBy.name,
    paidBill: paidBill && { ...paidBill, total: Number(paidBill.total) },
    testCount: tests.length,
    amountDue: order.status === 'UNPAID' ? calculateBill(linesOf(tests), hospital.taxRules).total : 0,
  };
  if (view === 'amounts') return { ...base, tests: tests.map(({ id, price }) => ({ id, name: 'Lab test', price: Number(price) })) };
  if (view === 'names') return { ...base, note, tests: tests.map(({ id, name, sample, price }) => ({ id, name, sample, price: Number(price) })) };
  return {
    ...base,
    note,
    // For the printed report.
    hospital: toLetterhead(hospital),
    samples: samples.map(({ takenBy, ...sample }) => ({ ...sample, takenBy: takenBy.name })),
    sendOuts: sendOuts.map(toSendOut),
    tests: tests.map(({ test, reports, price, testId: _testId, ...item }) => {
      const [report, ...replaced] = reports.map(toReport);
      return {
        ...item,
        price: Number(price),
        // Who measured it, if that wasn't this lab.
        outsideLab: outsideLabs(sendOuts).get(item.id) ?? null,
        // For entering results: what to fill in, and what is normal for this patient.
        parts: test.parts.map((part) => ({
          position: part.position,
          name: part.name,
          unit: part.unit,
          isText: part.isText,
          normalText: part.normalText,
          criticalLow: part.criticalLow && Number(part.criticalLow),
          criticalHigh: part.criticalHigh && Number(part.criticalHigh),
          criticalText: part.criticalText,
          ...rangeFor(part, person),
        })),
        report: report ?? null,
        replaced,
      };
    }),
  };
}

function viewOf(user, order) {
  if (permissionsOf(user.role).includes('lab:work')) return 'lab';
  return permissionsOf(order.orderedBy.role).includes('consultation:write') ? 'amounts' : 'names';
}

export async function getLabOrder(user, id) {
  const order = await prisma.labOrder.findFirst({ where: { id, hospitalId: user.hospitalId }, select: orderSelect });
  if (!order) throw ApiError.notFound('Lab order not found');
  const view = viewOf(user, order);
  const shown = toOrder(order, view);
  if (view !== 'lab' || !['WAITING', 'SAMPLED', 'DONE'].includes(order.status)) return shown;
  // What to put right before measuring (labControl.service.js).
  const problems = await controlProblems(prisma, user.hospitalId, order.tests.map((test) => test.testId));
  return { ...shown, tests: shown.tests.map((test, i) => ({ ...test, controlProblem: test.outsideLab ? null : (problems.get(order.tests[i].testId) ?? null) })) };
}

/**
 * Orders by status and patient or sample number. Open ones: urgent first, then
 * whoever has waited longest. Finished ones: latest first.
 */
export async function listLabOrders(user, query) {
  const status = Object.hasOwn(LabOrderStatus, query.status ?? '') ? query.status : null;
  const search = query.search?.toString().trim();
  const number = Number(search);
  const where = {
    hospitalId: user.hospitalId,
    ...(search
      ? {
          OR: [
            { patient: { name: { contains: search, mode: 'insensitive' } } },
            { patient: { phone: { contains: search } } },
            ...(isId(number) ? [{ patient: { patientNo: number } }, { samples: { some: { sampleNo: number } } }] : []),
          ],
        }
      : {}),
  };
  const shown = { ...where, ...(status ? { status } : {}) };
  const isOpen = OPEN.includes(status);

  const [page, groups] = await Promise.all([
    paginate(query, {
      count: () => prisma.labOrder.count({ where: shown }),
      find: (range) =>
        prisma.labOrder.findMany({
          where: shown,
          ...range,
          select: orderSelect,
          orderBy: isOpen ? [{ isUrgent: 'desc' }, { id: 'asc' }] : [{ id: 'desc' }],
        }),
    }),
    prisma.labOrder.groupBy({ by: ['status'], where, _count: { _all: true } }),
  ]);
  return {
    ...page,
    // A list needs no results, whoever is looking.
    rows: page.rows.map((order) => toOrder(order, viewOf(user, order) === 'amounts' ? 'amounts' : 'names')),
    counts: Object.fromEntries(groups.map((group) => [group.status, group._count._all])),
  };
}

// -----------------------------------------------------------------------------
// Ordering, paying, cancelling
// -----------------------------------------------------------------------------

/**
 * Order tests for a patient. One that is already on its way for them is refused,
 * not done twice. With `admissionId` they go on that stay's account, unpaid.
 */
export async function createLabOrder(user, { patientId, appointmentId = null, admissionId = null }, body) {
  const ids = [...new Set(Array.isArray(body.testIds) ? body.testIds : [])];
  if (!ids.length || !ids.every(isId)) throw ApiError.badRequest('Choose at least one test');
  if (ids.length > MAX_TESTS) throw ApiError.badRequest(`Order at most ${MAX_TESTS} tests at once`);
  const note = readText(body, 'note', 'The note for the lab', { maxLength: 255 });

  const tests = await prisma.labTest.findMany({ where: { id: { in: ids }, hospitalId: user.hospitalId, isActive: true }, orderBy: { name: 'asc' } });
  if (tests.length !== ids.length) throw ApiError.badRequest('A test is no longer offered. Choose again.');
  const isFree = tests.every((test) => Number(test.price) === 0);

  const order = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`; // two clicks, or two people, take turns
    if (admissionId) assertAdmitted(await lockStay(tx, user, admissionId));
    const pending = await tx.labOrderTest.findFirst({
      where: { testId: { in: ids }, order: { patientId, status: { in: OPEN } }, reports: { none: {} } },
      select: { name: true },
    });
    if (pending) throw ApiError.conflict(`${pending.name} is already ordered for this patient.`, { code: 'ALREADY_ORDERED' });
    const created = await tx.labOrder.create({
      data: {
        hospitalId: user.hospitalId,
        patientId,
        appointmentId,
        admissionId,
        orderedById: user.id,
        isUrgent: body.isUrgent === true,
        note,
        status: isFree || admissionId ? 'WAITING' : 'UNPAID',
        tests: { create: tests.map(({ id, name, sample, price }) => ({ testId: id, name, sample, price })) },
      },
      select: { id: true },
    });
    if (admissionId) await addCharges(tx, user, admissionId, linesOf(tests), { labOrderId: created.id });
    return created;
  });
  return order.id;
}

/** The front desk's own order, for someone who came only for tests. */
export async function orderAtDesk(user, body) {
  const patient = await getPatient(user.hospitalId, readId(body.patientId, 'Choose a patient'));
  return getLabOrder(user, await createLabOrder(user, { patientId: patient.id }, body));
}

/** Take the payment. From then on the lab may take a sample. */
export async function payLabOrder(user, id, payment) {
  const bill = await oncePerPayment(user, payment, {
    repeated: (earlier) => earlier,
    write: async () => {
      const order = await prisma.labOrder.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { ...orderSelect, patientId: true } });
      if (!order) throw ApiError.notFound('Lab order not found');
      if (order.status !== 'UNPAID') throw notPayable(order);
      const prepared = await prepareBill(user, {
        patientId: order.patientId,
        appointmentId: order.appointmentId,
        otherLines: linesOf(order.tests),
        payment,
      });
      const billId = await prisma.$transaction(async (tx) => {
        await startBill(tx, prepared);
        const [now] = await tx.$queryRaw`SELECT status FROM lab_orders WHERE id = ${id} FOR UPDATE`;
        if (now.status !== 'UNPAID') throw notPayable(now);
        const newId = await issueBill(tx, prepared);
        await tx.labOrder.update({ where: { id }, data: { paidBillId: newId, status: 'WAITING' } });
        return newId;
      });
      return getBill(user, billId);
    },
  });
  return { bill, order: await getLabOrder(user, id) };
}

/** Tests ordered before the patient was admitted: pay for them with the stay instead. */
export async function putOnStay(user, id) {
  const order = await prisma.labOrder.findFirst({ where: { id, hospitalId: user.hospitalId }, select: orderSelect });
  if (!order) throw ApiError.notFound('Lab order not found');
  const stay = whereNow(order.patient.admissions);
  if (!stay) throw ApiError.conflict('This patient is not admitted, so the tests are paid for now.', { code: 'NOT_ADMITTED' });
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, stay.id));
    const [now] = await tx.$queryRaw`SELECT status FROM lab_orders WHERE id = ${id} FOR UPDATE`;
    if (now.status !== 'UNPAID') throw notPayable(now);
    await tx.labOrder.update({ where: { id }, data: { admissionId: stay.id, status: 'WAITING' } });
    await addCharges(tx, user, stay.id, linesOf(order.tests), { labOrderId: id });
  });
  return getLabOrder(user, id);
}

const notPayable = ({ status }) =>
  ApiError.conflict(status === 'CANCELLED' ? 'This order was cancelled.' : 'These tests have already been paid for.', { code: 'NOT_PAYABLE' });

/** Cancel before the lab has started. A doctor can cancel only their own orders. What was paid is refunded separately. */
export async function cancelLabOrder(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const own = permissionsOf(user.role).includes('consultation:write') ? { orderedById: user.id } : {};
  const where = { id, hospitalId: user.hospitalId, ...own };
  const found = await prisma.labOrder.findFirst({ where, select: { admissionId: true } });
  if (!found) throw ApiError.notFound('Lab order not found');
  await prisma.$transaction(async (tx) => {
    if (found.admissionId) assertAccountOpen(await lockStay(tx, user, found.admissionId));
    await tx.$queryRaw`SELECT id FROM lab_orders WHERE id = ${id} FOR UPDATE`;
    const order = await tx.labOrder.findFirst({
      where,
      select: { status: true, admissionId: true, samples: { where: { rejectedAt: null }, select: { id: true } }, tests: { select: { reports: { select: { id: true } } } } },
    });
    if (order.admissionId !== found.admissionId) throw ApiError.conflict('This order has just changed. Try again.', { code: 'CHANGED' });
    if (order.status === 'CANCELLED') throw ApiError.conflict('This order is already cancelled.', { code: 'CANCELLED' });
    if (order.samples.length || order.tests.some((test) => test.reports.length)) {
      throw ApiError.conflict('The lab has already started on this order.', { code: 'LAB_WORKING' });
    }
    await tx.labOrder.update({ where: { id }, data: { status: 'CANCELLED', cancelReason } });
    await cancelCharges(tx, user, { labOrderId: id }, cancelReason);
  });
}
