import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { isCritical, judge, rangeFor, readNumber } from '../../utils/labRange.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { isId, readText } from '../../utils/readBody.js';
import { answeredBy, raiseCritical, sum } from './criticalResult.service.js';
import { controlProblems } from './labControl.service.js';
import { getLabOrder } from './labOrder.service.js';
import { partSelect } from './labTest.service.js';
import { answerSelect, notify, tellAnswer } from './notice.service.js';
import { closeSendOuts, outsideLabs, writeSendOut } from './sendOut.service.js';

/**
 * The lab's own work: samples and results. Every change locks the order first,
 * so two people at the bench can't take the same sample or enter one result twice.
 */

async function lockOrder(tx, user, id) {
  await tx.$queryRaw`SELECT id FROM lab_orders WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
  const order = await tx.labOrder.findFirst({
    where: { id, hospitalId: user.hospitalId },
    select: {
      ...answerSelect,
      status: true,
      patient: { select: { name: true, gender: true, dateOfBirth: true } },
      samples: { where: { rejectedAt: null }, select: { id: true, type: true } },
      sendOuts: { where: { status: { not: 'CANCELLED' } }, select: { id: true, status: true, lab: { select: { name: true } }, tests: { select: { orderTestId: true } } } },
      tests: {
        select: {
          id: true,
          testId: true,
          name: true,
          sample: true,
          test: { select: { parts: { select: partSelect, orderBy: { position: 'asc' } } } },
          reports: { select: { version: true, results: { select: { position: true, value: true } } }, orderBy: { version: 'desc' }, take: 1 },
        },
        orderBy: { id: 'asc' },
      },
    },
  });
  if (!order) throw ApiError.notFound('Lab order not found');
  if (order.status === 'CANCELLED') throw ApiError.conflict('This order was cancelled.', { code: 'CANCELLED' });
  if (order.status === 'UNPAID') throw ApiError.conflict('These tests have not been paid for yet.', { code: 'PAYMENT_REQUIRED' });
  return order;
}

/** Every kind of sample taken means the bench has what it needs; every test reported, that it is done. */
function progress(order, inUse, reported) {
  if (order.tests.every((test) => reported.has(test.id))) return 'DONE';
  return order.tests.every((test) => inUse.has(test.sample)) ? 'SAMPLED' : 'WAITING';
}

const reportedTests = (order) => new Set(order.tests.filter((test) => test.reports.length).map((test) => test.id));

/** Record the samples still missing, or only the `types` taken now. Each gets the hospital's next number. */
export async function takeSamples(user, id, body) {
  await prisma.$transaction(async (tx) => {
    const order = await lockOrder(tx, user, id);
    const inUse = new Set(order.samples.map((sample) => sample.type));
    const missing = [...new Set(order.tests.map((test) => test.sample))].filter((type) => !inUse.has(type));
    const taken = body.types === undefined ? missing : missing.filter((type) => Array.isArray(body.types) && body.types.includes(type));
    if (!missing.length) throw ApiError.conflict('The samples were already taken.', { code: 'ALREADY_SAMPLED' });
    if (!taken.length) throw ApiError.badRequest('Choose which sample you took');

    const { lastSampleNo } = await tx.hospital.update({
      where: { id: user.hospitalId },
      data: { lastSampleNo: { increment: taken.length } },
      select: { lastSampleNo: true },
    });
    await tx.labSample.createMany({
      data: taken.map((type, i) => ({ hospitalId: user.hospitalId, orderId: id, type, sampleNo: lastSampleNo - taken.length + 1 + i, takenById: user.id })),
    });
    await tx.labOrder.update({ where: { id }, data: { status: progress(order, new Set([...inUse, ...taken]), reportedTests(order)) } });
  });
  return getLabOrder(user, id);
}

/** A sample that can't be used. The order waits for another, and those who can see to that are told. */
export async function rejectSample(user, sampleId, body) {
  const rejectReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const sample = await prisma.labSample.findFirst({ where: { id: sampleId, hospitalId: user.hospitalId }, select: { orderId: true, type: true } });
  if (!sample) throw ApiError.notFound('Sample not found');

  const order = await prisma.$transaction(async (tx) => {
    const order = await lockOrder(tx, user, sample.orderId);
    if (!order.samples.some((row) => row.id === sampleId)) throw ApiError.conflict('This sample was already rejected.', { code: 'REJECTED' });
    if (order.tests.some((test) => test.sample === sample.type && test.reports.length)) {
      throw ApiError.conflict('Results were already entered from this sample. Correct the results instead.', { code: 'HAS_RESULTS' });
    }
    const away = order.sendOuts.find((item) => item.status === 'SENT' && item.tests.some(({ orderTestId }) => order.tests.some((test) => test.id === orderTestId && test.sample === sample.type)));
    if (away) throw ApiError.conflict(`This sample is at ${away.lab.name}. Cancel that first.`, { code: 'SENT_OUT' });
    await tx.labSample.update({ where: { id: sampleId }, data: { rejectedAt: new Date(), rejectedById: user.id, rejectReason } });
    await tx.labOrder.update({ where: { id: order.id }, data: { status: 'WAITING' } });
    return order;
  });
  const text = `A new sample is needed from ${order.patient.name}. The last one can't be used: ${rejectReason}`;
  await tellAnswer(user, order, 'LAB', { text });
  if (order.admissionId) {
    const nurses = await prisma.patientNurse.findMany({ where: { admissionId: order.admissionId, endedAt: null }, select: { nurseId: true } });
    await notify(user, { to: nurses.map(({ nurseId }) => nurseId), text, page: 'STAY', targetId: order.admissionId });
  }
  return getLabOrder(user, sample.orderId);
}

/** Samples that another laboratory measures (sendOut.service.js). */
export async function sendAway(user, id, body) {
  await prisma.$transaction(async (tx) => writeSendOut(tx, user, await lockOrder(tx, user, id), body));
  return getLabOrder(user, id);
}

/** It didn't go after all, or the other laboratory couldn't do it: these tests are ours again. */
export async function callBack(user, sendOutId, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const sendOut = await prisma.sendOut.findFirst({ where: { id: sendOutId, hospitalId: user.hospitalId }, select: { orderId: true } });
  if (!sendOut) throw ApiError.notFound('Nothing was sent under this number');
  await prisma.$transaction(async (tx) => {
    const order = await lockOrder(tx, user, sendOut.orderId);
    const now = order.sendOuts.find((item) => item.id === sendOutId);
    if (now?.status !== 'SENT') throw ApiError.conflict(now ? 'The results are already back.' : 'This was already cancelled.', { code: 'CLOSED' });
    if (now.tests.some(({ orderTestId }) => order.tests.some((test) => test.id === orderTestId && test.reports.length))) throw ApiError.conflict('Some of its results are already in.', { code: 'HAS_RESULTS' });
    await tx.sendOut.update({ where: { id: sendOutId }, data: { status: 'CANCELLED', cancelReason, closedAt: new Date(), closedById: user.id } });
  });
  return getLabOrder(user, sendOut.orderId);
}

/** The values typed for one test as result rows, judged against this patient's ranges. Parts left blank were not measured. */
function readResults(test, values, patient) {
  const rows = test.test.parts.flatMap((part) => {
    const typed = values[part.position];
    if (typed !== undefined && typed !== null && typeof typed !== 'string') throw ApiError.badRequest(`${part.name} must be text`);
    const text = (typed ?? '').trim();
    if (!text) return [];
    if (text.length > 255) throw ApiError.badRequest(`${part.name} must be 255 characters or fewer`);
    const number = part.isText ? null : readNumber(text);
    if (!part.isText && !number) throw ApiError.badRequest(`${part.name} must be a number, such as 12.5 or <0.1`);

    const value = number ? number.text : text;
    const range = rangeFor(part, patient);
    const { position, name, unit, isText, normalText } = part;
    return [{ position, name, unit, value, ...range, normalText, flag: judge(value, { isText, normalText, ...range }), isCritical: isCritical(value, part) }];
  });
  if (!rows.length) throw ApiError.badRequest(`Enter at least one result for ${test.name}`);
  return rows;
}

const sameValues = (report, rows) =>
  report.results.length === rows.length && rows.every((row) => report.results.some((old) => old.position === row.position && old.value === row.value));

/**
 * Enter results, of one test or several; the doctor sees them at once. `tests` is
 * `[{ id, values: { 1: "12.5" }, version?, reason? }]`, keyed by part. A test that
 * already has results gets a new report: that needs the `version` being replaced
 * and a reason. Sending the same values again changes nothing.
 *
 * While the control of a test is off or hasn't been run, `controlReason` says why
 * its results can be trusted all the same. A critical result is told at once.
 */
export async function saveResults(user, id, body) {
  if (!Array.isArray(body.tests) || !body.tests.length || !body.tests.every((item) => isId(item?.id) && item.values && typeof item.values === 'object')) {
    throw ApiError.badRequest('Enter the results first');
  }

  const controlReason = readText(body, 'controlReason', 'The reason', { maxLength: 255 });

  const news = await prisma.$transaction(async (tx) => {
    const order = await lockOrder(tx, user, id);
    const inUse = new Set(order.samples.map((sample) => sample.type));
    const reported = reportedTests(order);
    let isCorrected = false;
    const critical = [];
    const toldAgain = [];
    const outside = outsideLabs(order.sendOuts);
    const problems = await controlProblems(tx, user.hospitalId, order.tests.filter((test) => !outside.has(test.id)).map((test) => test.testId));
    const patient = { ...order.patient, dateOfBirth: fromDateColumn(order.patient.dateOfBirth) };

    for (const item of body.tests) {
      const test = order.tests.find((row) => row.id === item.id);
      if (!test) throw ApiError.badRequest('This test is not on the order. Open it again.');
      if (!inUse.has(test.sample)) throw ApiError.conflict(`Take the sample for ${test.name} first.`, { code: 'NO_SAMPLE' });

      const rows = readResults(test, item.values, patient);
      const [latest] = test.reports;
      if (latest && sameValues(latest, rows)) continue;
      const reason = readText(item, 'reason', 'Reason', { maxLength: 255 });
      if (latest && item.version !== latest.version) {
        throw ApiError.conflict(`Someone else has entered results for ${test.name}. Open the order again.`, { code: 'CHANGED_ELSEWHERE' });
      }
      if (latest && !reason) throw ApiError.badRequest(`Write why the results of ${test.name} are corrected`);

      const problem = outside.has(test.id) ? null : problems.get(test.testId);
      if (problem && !controlReason) throw ApiError.conflict(`${test.name}: ${problem}`, { code: 'CONTROL_NEEDED' });

      const { id: reportId } = await tx.labReport.create({
        data: {
          orderTestId: test.id,
          version: (latest?.version ?? 0) + 1,
          reason: latest ? reason : null,
          controlReason: problem ? controlReason : null,
          enteredById: user.id,
          results: { create: rows },
        },
        select: { id: true },
      });
      const raised = await raiseCritical(tx, user, order, { reportId, orderTestId: test.id, rows });
      if (raised) critical.push(raised);
      else if (latest) toldAgain.push(...(await answeredBy(tx, test.id)).map((doctorId) => ({ doctorId, summary: sum(rows) })));
      reported.add(test.id);
      isCorrected ||= Boolean(latest);
    }

    await closeSendOuts(tx, user, order, reported);
    const status = progress(order, inUse, reported);
    await tx.labOrder.update({ where: { id }, data: { status, ...(status === 'DONE' && order.status !== 'DONE' ? { doneAt: new Date() } : {}) } });
    const isReady = status === 'DONE' && order.status !== 'DONE';
    return { order, critical, toldAgain, text: isReady || isCorrected ? `Lab results of ${order.patient.name} ${isReady ? 'are ready' : 'were corrected'}` : null };
  });
  if (news.critical.length) {
    const urgent = { text: `Critical: ${news.order.patient.name}, ${news.critical.map((item) => item.summary).join(', ')}`, isUrgent: true };
    if (news.critical[0].doctorId) await tellAnswer(user, news.order, 'LAB', urgent);
    // Without a doctor of their own there is no page of the patient that every doctor may open.
    else await notify(user, { ...urgent, roles: ['DOCTOR'], page: 'CRITICAL' });
  } else if (news.text) await tellAnswer(user, news.order, 'LAB', { text: news.text });
  // Whoever acted on the wrong result, if it is not the doctor who hears of it anyway.
  for (const { doctorId, summary } of news.toldAgain) {
    if (doctorId !== news.order.orderedById) await notify(user, { to: [doctorId], text: `Corrected: ${news.order.patient.name}, ${summary}. You answered the critical result before.`, page: 'CRITICAL', isUrgent: true });
  }
  return getLabOrder(user, id);
}
