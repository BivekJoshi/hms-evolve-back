import { LabOrderStatus } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill } from '../../utils/billMath.js';
import { rangeFor } from '../../utils/labRange.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { beforeSelect, orderedBefore, sayBefore } from '../../utils/orderedBefore.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readId, readText, saidAnyway } from '../../utils/readBody.js';
import { tellOfUndone } from './appointment.service.js';
import { getBill, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { controlProblems } from './labControl.service.js';
import { partSelect } from './labTest.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { getPatient, searchPatients } from './patient.service.js';
import { assertAlive } from './patientBooking.service.js';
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

export const MAX_TESTS = 30;
const OPEN = ['UNPAID', 'WAITING', 'SAMPLED'];
const STANDS = { UNPAID: 'not paid yet', WAITING: 'waiting for the sample', SAMPLED: 'waiting for the results' };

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
  payLater: true,
  paidBill: { select: { id: true, billNo: true, total: true } },
  laterBill: { select: { id: true, billNo: true, total: true } },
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

/** Ordered in an emergency, and not paid or on a stay's account yet: it is done all the same. */
export const owedNow = { payLater: true, paidBillId: null, laterBillId: null, admissionId: null, status: { not: 'CANCELLED' } };
const isOwed = ({ payLater, paidBill, paidBillId, laterBillId, admissionId, status }) => payLater && !paidBill && !paidBillId && !laterBillId && !admissionId && status !== 'CANCELLED';
const isPayable = (order) => order.status === 'UNPAID' || isOwed(order);

export const linesOf = (tests) => tests.map((test) => ({ kind: 'LAB', description: test.name, quantity: 1, unitPrice: Number(test.price) }));

const toReport = ({ enteredBy, results, critical, ...report }) => ({
  ...report,
  enteredBy: enteredBy.name,
  critical: critical && { ...critical, answeredBy: critical.answeredBy?.name ?? null },
  results: results.map((result) => ({ ...result, low: result.low && Number(result.low), high: result.high && Number(result.high) })),
});

/** An order as far as `view` allows; see the top of this file. */
export function toOrder({ hospital, orderedBy, paidBill: ownBill, laterBill, tests, samples, sendOuts, note, patient: { admissions, ...patient }, orderedById, ...order }, view) {
  const person = { ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) };
  const paidBill = ownBill ?? laterBill;
  const base = {
    ...order,
    patient: person,
    // Which bed to go to for the sample, and whose account it can go on.
    stay: whereNow(admissions),
    orderedBy: orderedBy.name,
    paidBill: paidBill && { ...paidBill, total: Number(paidBill.total) },
    testCount: tests.length,
    isOwed: isOwed({ ...order, paidBill }),
    amountDue: isPayable({ ...order, paidBill }) ? calculateBill(linesOf(tests), hospital.taxRules).total : 0,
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
 * whoever has waited longest. Finished ones: latest first, and unpaid ones as
 * well: some are never paid, and would stand before today's patients for ever.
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
            { patient: searchPatients(query) },
            ...(isId(number) ? [{ samples: { some: { sampleNo: number } } }] : []),
          ],
        }
      : {}),
  };
  const shown = { ...where, ...(status ? { status } : {}) };
  const isInWork = OPEN.includes(status) && status !== 'UNPAID';

  const [page, groups] = await Promise.all([
    paginate(query, {
      count: () => prisma.labOrder.count({ where: shown }),
      find: (range) =>
        prisma.labOrder.findMany({
          where: shown,
          ...range,
          select: orderSelect,
          orderBy: isInWork ? [{ isUrgent: 'desc' }, { id: 'asc' }] : [{ id: 'desc' }],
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
 * Check an order of tests. `write(tx)` then makes it, so that a larger transaction can
 * include it, such as the sale of a package. `tests` are what it is made of, at today's prices,
 * and `before(tx)` says which of them are on their way already.
 */
export async function prepareLabOrder(user, { patientId, appointmentId = null, admissionId = null, isTaken = false }, body) {
  const ids = [...new Set(Array.isArray(body.testIds) ? body.testIds : [])];
  if (!ids.length || !ids.every(isId)) throw ApiError.badRequest('Choose at least one test');
  if (ids.length > MAX_TESTS) throw ApiError.badRequest(`Order at most ${MAX_TESTS} tests at once`);
  const note = readText(body, 'note', 'The note for the lab', { maxLength: 255 });

  const tests = await prisma.labTest.findMany({ where: { id: { in: ids }, hospitalId: user.hospitalId, isActive: true }, orderBy: { name: 'asc' } });
  if (tests.length !== ids.length) throw ApiError.badRequest('A test is no longer offered. Choose again.');
  const isFree = tests.every((test) => Number(test.price) === 0);

  const before = async (tx) =>
    sayBefore(
      await tx.labOrderTest.findMany({
        where: { testId: { in: ids }, order: { patientId, status: { in: OPEN } }, reports: { none: {} } },
        select: beforeSelect,
        orderBy: { id: 'asc' },
      }),
      STANDS,
    );
  const write = async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`; // two clicks, or two people, take turns
    if (!isTaken) await assertAlive(tx, patientId); // what theatre took out is still examined
    if (admissionId) assertAdmitted(await lockStay(tx, user, admissionId));
    // In an emergency the work comes first and the bill after.
    const payLater = !isFree && !admissionId && Boolean(appointmentId && (await tx.emergencyVisit.count({ where: { appointmentId } })));
    if (!saidAnyway(body, 'ALREADY_ORDERED')) {
      const pending = await before(tx);
      if (pending.length) throw orderedBefore(pending);
    }
    const created = await tx.labOrder.create({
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
        tests: { create: tests.map(({ id, name, sample, price }) => ({ testId: id, name, sample, price })) },
      },
      select: { id: true },
    });
    if (admissionId) await addCharges(tx, user, admissionId, linesOf(tests), { labOrderId: created.id });
    return created.id;
  };
  return { tests, before, write };
}

/**
 * Order tests for a patient. One that is already on its way for them is asked about
 * first (orderedBefore). With `admissionId` they go on that stay's account, unpaid.
 */
export async function createLabOrder(user, about, body) {
  const { write } = await prepareLabOrder(user, about, body);
  return prisma.$transaction(write);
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
      if (!isPayable(order)) throw notPayable(order);
      const prepared = await prepareBill(user, {
        patientId: order.patientId,
        appointmentId: order.appointmentId,
        otherLines: linesOf(order.tests),
        payment,
      });
      const billId = await prisma.$transaction(async (tx) => {
        await startBill(tx, prepared);
        const now = await lockForPayment(tx, id);
        const newId = await issueBill(tx, prepared);
        await tx.labOrder.update({ where: { id }, data: { paidBillId: newId, status: now.status === 'UNPAID' ? 'WAITING' : now.status } });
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
    const now = await lockForPayment(tx, id);
    await tx.labOrder.update({ where: { id }, data: { admissionId: stay.id, status: now.status === 'UNPAID' ? 'WAITING' : now.status } });
    await addCharges(tx, user, stay.id, linesOf(order.tests), { labOrderId: id });
  });
  return getLabOrder(user, id);
}

/** Lock it, and see that there is something to pay. */
async function lockForPayment(tx, id) {
  await tx.$queryRaw`SELECT id FROM lab_orders WHERE id = ${id} FOR UPDATE`;
  const now = await tx.labOrder.findUnique({ where: { id }, select: { status: true, payLater: true, admissionId: true, paidBillId: true, laterBillId: true } });
  if (!isPayable(now)) throw notPayable(now);
  return now;
}

const notPayable = ({ status }) =>
  ApiError.conflict(status === 'CANCELLED' ? 'This order was cancelled.' : 'These tests have already been paid for.', { code: 'NOT_PAYABLE' });

/** Cancel before the lab has started. A doctor can cancel only their own orders. What was paid is refunded separately. */
export async function cancelLabOrder(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const own = permissionsOf(user.role).includes('consultation:write') ? { orderedById: user.id } : {};
  const where = { id, hospitalId: user.hospitalId, ...own };
  const found = await prisma.labOrder.findFirst({ where, select: { admissionId: true, patient: { select: { name: true } }, paidBill: { select: { id: true, billNo: true } } } });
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
  if (found.paidBill) await tellOfUndone(user, found.patient.name, found.paidBill, 'laboratory tests');
}
