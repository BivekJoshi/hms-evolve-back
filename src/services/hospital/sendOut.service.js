import { SendOutStatus } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readComingDay, readFlag, readId, readText } from '../../utils/readBody.js';

/**
 * Samples another laboratory measures. What it answers is entered like any result;
 * once every test that was sent has one, it counts as back.
 */

// -----------------------------------------------------------------------------
// The other laboratories
// -----------------------------------------------------------------------------

const labSelect = { id: true, name: true, phone: true, address: true, isActive: true };

export const listOutsideLabs = (hospitalId) => prisma.outsideLab.findMany({ where: { hospitalId }, select: labSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });

async function readLab(hospitalId, body, exceptId) {
  const name = readText(body, 'name', 'Name', { maxLength: 160, required: true });
  const taken = await prisma.outsideLab.count({ where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  if (taken) throw ApiError.conflict('There is already a laboratory with this name');
  return { name, phone: readText(body, 'phone', 'Phone', { maxLength: 50 }), address: readText(body, 'address', 'Address', { maxLength: 255 }) };
}

export async function createOutsideLab(hospitalId, body) {
  return prisma.outsideLab.create({ data: { hospitalId, ...(await readLab(hospitalId, body)) }, select: labSelect });
}

/** Change its details, or stop or start using it. */
export async function updateOutsideLab(hospitalId, id, body) {
  if (!(await prisma.outsideLab.count({ where: { id, hospitalId } }))) throw ApiError.notFound('Laboratory not found');
  const data = body.name === undefined ? { isActive: readFlag(body.isActive, 'isActive') } : await readLab(hospitalId, body, id);
  return prisma.outsideLab.update({ where: { id }, data, select: labSelect });
}

// -----------------------------------------------------------------------------
// What was sent
// -----------------------------------------------------------------------------

export const sendOutSelect = {
  id: true,
  status: true,
  expectedOn: true,
  carrier: true,
  reference: true,
  createdAt: true,
  closedAt: true,
  cancelReason: true,
  lab: { select: { name: true, phone: true } },
  sentBy: { select: { name: true } },
  tests: { select: { orderTestId: true, orderTest: { select: { name: true } } }, orderBy: { id: 'asc' } },
};

export function toSendOut({ sentBy, tests, expectedOn, ...sendOut }) {
  const day = fromDateColumn(expectedOn);
  return {
    ...sendOut,
    expectedOn: day,
    isLate: sendOut.status === 'SENT' && day !== null && day < localDay(),
    sentBy: sentBy.name,
    tests: tests.map((test) => ({ id: test.orderTestId, name: test.orderTest.name })),
  };
}

/** `Map(the test on the order → the laboratory it went to)`, for those not called back. */
export const outsideLabs = (sendOuts) =>
  new Map(sendOuts.filter((sendOut) => sendOut.status !== 'CANCELLED').flatMap((sendOut) => sendOut.tests.map(({ orderTestId }) => [orderTestId, sendOut.lab.name])));

/** What is away, the longest awaited first; or what came back or was called back, newest first. */
export async function listSendOuts(hospitalId, query) {
  const status = Object.hasOwn(SendOutStatus, query.list ?? '') ? query.list : 'SENT';
  const where = { hospitalId, status };
  const page = await paginate(query, {
    count: () => prisma.sendOut.count({ where }),
    find: (range) =>
      prisma.sendOut.findMany({
        where, ...range,
        select: { ...sendOutSelect, order: { select: { id: true, patient: { select: { id: true, patientNo: true, name: true } } } } },
        orderBy: status === 'SENT' ? [{ expectedOn: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }] : { id: 'desc' },
      }),
  });
  return { ...page, list: status, rows: page.rows.map(({ order, ...sendOut }) => ({ ...toSendOut(sendOut), orderId: order.id, patient: order.patient })) };
}

/**
 * Send some of an order's tests: `{ labId, testIds, expectedOn?, carrier?, reference?,
 * requestKey }`. `order` is locked by the caller (labWork.service.js), and `tests`
 * on it are those of the order, with their reports.
 */
export async function writeSendOut(tx, user, order, body) {
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  if (await tx.sendOut.count({ where: { hospitalId: user.hospitalId, requestKey } })) return;
  const lab = await tx.outsideLab.findFirst({ where: { id: readId(body.labId, 'Choose the laboratory'), hospitalId: user.hospitalId, isActive: true }, select: { id: true } });
  if (!lab) throw ApiError.badRequest('Choose the laboratory');
  const ids = [...new Set(Array.isArray(body.testIds) ? body.testIds : [])];
  if (!ids.length || !ids.every(isId)) throw ApiError.badRequest('Choose which tests to send');
  const inUse = new Set(order.samples.map((sample) => sample.type));
  const away = outsideLabs(order.sendOuts);
  for (const id of ids) {
    const test = order.tests.find((row) => row.id === id);
    if (!test) throw ApiError.badRequest('This test is not on the order. Open it again.');
    if (!inUse.has(test.sample)) throw ApiError.conflict(`Take the sample for ${test.name} first.`, { code: 'NO_SAMPLE' });
    if (test.reports.length) throw ApiError.conflict(`${test.name} already has results.`, { code: 'HAS_RESULTS' });
    if (away.has(id)) throw ApiError.conflict(`${test.name} is already at ${away.get(id)}.`, { code: 'SENT_OUT' });
  }
  const expectedOn = readComingDay(body, 'expectedOn', 'The day it is expected back');
  await tx.sendOut.create({
    data: {
      hospitalId: user.hospitalId, orderId: order.id, labId: lab.id, requestKey, sentById: user.id,
      expectedOn: expectedOn && toDateColumn(expectedOn),
      carrier: readText(body, 'carrier', 'Who takes it', { maxLength: 120 }),
      reference: readText(body, 'reference', 'Their number', { maxLength: 100 }),
      tests: { create: ids.map((orderTestId) => ({ orderTestId })) },
    },
  });
}

/** Results came in: whatever has all of its own is back. */
export async function closeSendOuts(tx, user, order, reported) {
  const back = order.sendOuts.filter((sendOut) => sendOut.status === 'SENT' && sendOut.tests.every(({ orderTestId }) => reported.has(orderTestId)));
  if (back.length) await tx.sendOut.updateMany({ where: { id: { in: back.map(({ id }) => id) } }, data: { status: 'BACK', closedAt: new Date(), closedById: user.id } });
}
