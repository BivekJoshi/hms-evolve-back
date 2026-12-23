import { permissionsOf, rolesWith } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readId, readText, readWholeNumber } from '../../utils/readBody.js';
import { notify } from './notice.service.js';
import { readStoreLines, takeFromStore, usableOf } from './store.service.js';

/**
 * A ward or a department asks the general store for things. The store says how much of
 * it they get, gives it out, at once or in parts, and somebody else says that it came.
 * Nobody who only asks is told what anything costs or how much there is.
 */

const name = { select: { name: true } };
const person = { select: { id: true, name: true } };
const requestSelect = {
  id: true, requestNo: true, status: true, isUrgent: true, note: true, askedAt: true, decidedAt: true, answer: true,
  ward: name, department: name, askedBy: person, decidedBy: name,
  lines: { select: { id: true, itemId: true, asked: true, approved: true, given: true, item: { select: { name: true, unit: true } } }, orderBy: { id: 'asc' } },
  handovers: {
    select: {
      id: true, givenAt: true, receivedAt: true, receivedNote: true, givenBy: person, receivedBy: name,
      movements: { select: { requestLineId: true, quantity: true, batch: { select: { batchNo: true } } }, orderBy: { id: 'asc' } },
    },
    orderBy: { id: 'asc' },
  },
};

const OPEN = ['ASKED', 'APPROVED'];
const manages = (user) => permissionsOf(user.role).includes('store:manage');

function toRequest(user, { ward, department, decidedBy, lines, handovers, ...request }) {
  const nameOf = new Map(lines.map((line) => [line.id, line.item]));
  const isOpen = OPEN.includes(request.status);
  return {
    ...request,
    place: (ward ?? department).name,
    decidedBy: decidedBy?.name ?? null,
    canCancel: isOpen && !handovers.length && request.askedBy.id === user.id,
    canGive: isOpen && manages(user),
    lines: lines.map(({ item, ...line }) => ({ ...line, name: item.name, unit: item.unit })),
    handovers: handovers.map(({ givenBy, receivedBy, movements, ...handover }) => ({
      ...handover,
      givenBy: givenBy.name,
      receivedBy: receivedBy?.name ?? null,
      canReceive: !handover.receivedAt && givenBy.id !== user.id && permissionsOf(user.role).includes('store:ask'),
      things: movements.map(({ requestLineId, quantity, batch }) => ({ ...nameOf.get(requestLineId), quantity: -quantity, batchNo: batch.batchNo })),
    })),
  };
}

/** OPEN: not everything given yet. COMING: given out, and nobody has said that it came. CLOSED: the rest. */
const NOT_RECEIVED = { some: { receivedAt: null } };
const LISTS = {
  OPEN: { status: { in: OPEN } },
  COMING: { handovers: NOT_RECEIVED },
  CLOSED: { status: { notIn: OPEN }, NOT: { handovers: NOT_RECEIVED } },
};

/** Everyone who may ask sees every request, so that whoever is on duty can take it in. `mine=true` narrows it. */
export async function listRequests(user, query) {
  const list = Object.hasOwn(LISTS, query.list ?? '') ? query.list : 'OPEN';
  const mine = { hospitalId: user.hospitalId, ...(query.mine === 'true' ? { askedById: user.id } : {}) };
  const where = { ...mine, ...LISTS[list] };
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.storeRequest.count({ where }),
      find: (range) => prisma.storeRequest.findMany({ where, ...range, select: requestSelect, orderBy: list === 'OPEN' ? [{ isUrgent: 'desc' }, { id: 'asc' }] : { id: 'desc' } }),
    }),
    ...Object.values(LISTS).map((narrow) => prisma.storeRequest.count({ where: { ...mine, ...narrow } })),
  ]);
  return { list, ...page, rows: page.rows.map((row) => toRequest(user, row)), counts: Object.fromEntries(Object.keys(LISTS).map((key, i) => [key, counts[i]])) };
}

/** One request; for the store with how much there is of everything on it. */
export async function getRequest(user, id) {
  const row = await prisma.storeRequest.findFirst({ where: { id, hospitalId: user.hospitalId }, select: requestSelect });
  if (!row) throw ApiError.notFound('Request not found');
  const request = toRequest(user, row);
  if (!permissionsOf(user.role).includes('store:view')) return request;
  const usable = await usableOf(user.hospitalId, request.lines.map((line) => line.itemId));
  return { ...request, lines: request.lines.map((line) => ({ ...line, inStore: usable.get(line.itemId) })) };
}

/** What can be asked for, and for where. */
export async function readChoices(hospitalId) {
  const inUse = { where: { hospitalId, isActive: true }, orderBy: { name: 'asc' } };
  const [items, wards, departments] = await Promise.all([
    prisma.storeItem.findMany({ ...inUse, select: { id: true, name: true, unit: true, category: true } }),
    prisma.ward.findMany({ ...inUse, select: { id: true, name: true } }),
    prisma.department.findMany({ ...inUse, select: { id: true, name: true } }),
  ]);
  return { items, wards, departments };
}

async function readPlace(hospitalId, body) {
  const where = (id) => ({ where: { id, hospitalId, isActive: true } });
  if (body.wardId) {
    const wardId = readId(body.wardId, 'Choose a ward');
    if (await prisma.ward.count(where(wardId))) return { wardId };
  } else if (body.departmentId) {
    const departmentId = readId(body.departmentId, 'Choose a department');
    if (await prisma.department.count(where(departmentId))) return { departmentId };
  }
  throw ApiError.badRequest('Choose the ward or department it is for');
}

/** Ask: `{ wardId | departmentId, lines: [{ itemId, quantity }], note, isUrgent, requestKey }`. Sent twice, it is asked once. */
export async function askStore(user, body) {
  const { hospitalId } = user;
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const lines = readStoreLines(body.lines).map((line) => ({
    itemId: readId(line?.itemId, 'Choose an item on every line'),
    asked: readWholeNumber(line.quantity, 'Quantity', { min: 1, max: 100_000 }),
  }));
  const itemIds = lines.map((line) => line.itemId);
  if (new Set(itemIds).size !== itemIds.length) throw ApiError.badRequest('The same item is on two lines');
  const data = {
    hospitalId, requestKey, askedById: user.id,
    note: readText(body, 'note', 'Note', { maxLength: 255 }),
    isUrgent: body.isUrgent === true,
    ...(await readPlace(hospitalId, body)),
  };
  if ((await prisma.storeItem.count({ where: { id: { in: itemIds }, hospitalId, isActive: true } })) !== itemIds.length) throw ApiError.badRequest('One of these items is not in the store any more');

  const made = () => prisma.storeRequest.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { id: true } });
  const before = await made();
  if (before) return before.id;
  let request;
  try {
    request = await prisma.$transaction(async (tx) => {
      const { lastStoreRequestNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastStoreRequestNo: { increment: 1 } }, select: { lastStoreRequestNo: true } });
      return tx.storeRequest.create({ data: { ...data, requestNo: lastStoreRequestNo, lines: { create: lines } }, select: { id: true, requestNo: true, isUrgent: true, ward: name, department: name } });
    });
  } catch (error) {
    const winner = error.code === 'P2002' ? await made() : null;
    if (!winner) throw error;
    return winner.id;
  }
  await notify(user, {
    roles: rolesWith('store:manage'), page: 'STORE_REQUEST', targetId: request.id, isUrgent: request.isUrgent,
    text: `${(request.ward ?? request.department).name} asks the store for ${lines.length === 1 ? 'something' : `${lines.length} things`}${request.isUrgent ? ', at once' : ''}`,
  });
  return request.id;
}

/** A request that is still open, locked until the transaction ends. */
async function lockOpen(tx, user, id) {
  await tx.$queryRaw`SELECT id FROM store_requests WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
  const request = await tx.storeRequest.findFirst({
    where: { id, hospitalId: user.hospitalId },
    select: { status: true, requestNo: true, askedById: true, lines: { select: { id: true, itemId: true, asked: true, approved: true, given: true, item: name } }, _count: { select: { handovers: true } } },
  });
  if (!request) throw ApiError.notFound('Request not found');
  if (!OPEN.includes(request.status)) throw ApiError.conflict('This request is already closed.', { code: 'REQUEST_CLOSED' });
  return request;
}

/** `lines: [{ lineId, quantity }]` as `Map(lineId → quantity)`. Every line has to be on the request. */
function readQuantities(body, request) {
  const quantities = new Map();
  for (const line of readStoreLines(body.lines)) {
    const lineId = readId(line?.lineId, 'One of these lines is not on the request');
    if (!request.lines.some((item) => item.id === lineId)) throw ApiError.badRequest('One of these lines is not on the request');
    quantities.set(lineId, readWholeNumber(line.quantity, 'Quantity', { min: 0, max: 100_000 }));
  }
  return quantities;
}

const decided = (user) => ({ decidedById: user.id, decidedAt: new Date() });
const tellAsker = (user, request, id, text) => notify(user, { to: [request.askedById], text: `Request ${request.requestNo} to the store: ${text}`, page: 'STORE_REQUEST', targetId: id });

/** Say how much of each they will get, before it is given out. Lines left out get all that was asked for. */
export async function approveRequest(user, id, body) {
  const request = await prisma.$transaction(async (tx) => {
    const found = await lockOpen(tx, user, id);
    const quantities = readQuantities(body, found);
    let total = 0;
    for (const line of found.lines) {
      const approved = quantities.get(line.id) ?? line.asked;
      if (approved > line.asked) throw ApiError.badRequest(`Only ${line.asked} of ${line.item.name} were asked for`);
      if (approved < line.given) throw ApiError.badRequest(`${line.given} of ${line.item.name} were already given`);
      total += approved;
      await tx.storeRequestLine.update({ where: { id: line.id }, data: { approved } });
    }
    if (!total) throw ApiError.badRequest('To give nothing, refuse the request');
    const isAllGiven = found.lines.every((line) => line.given >= (quantities.get(line.id) ?? line.asked));
    await tx.storeRequest.update({ where: { id }, data: { status: isAllGiven ? 'GIVEN' : 'APPROVED', ...decided(user) } });
    return found;
  });
  await tellAsker(user, request, id, 'approved');
  return id;
}

/**
 * Give things out: `{ lines: [{ lineId, quantity }], isLast, answer, requestKey }`. All that
 * was asked for counts as approved if nobody has said how much. With `isLast` the
 * rest is not coming.
 */
export async function giveOut(user, id, body) {
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const answer = readText(body, 'answer', 'The answer', { maxLength: 255 });
  const isLast = body.isLast === true;
  const request = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM store_requests WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
    if (await tx.storeHandover.count({ where: { requestId: id, requestKey, request: { hospitalId: user.hospitalId } } })) return null; // sent twice
    const found = await lockOpen(tx, user, id);
    const quantities = readQuantities(body, found);
    const wanted = [];
    let isDone = true;
    for (const line of found.lines) {
      const quantity = quantities.get(line.id) ?? 0;
      const most = line.approved ?? line.asked;
      const given = line.given + quantity;
      if (given > most) throw ApiError.badRequest(`At most ${most - line.given} of ${line.item.name} can be given`);
      if (quantity) wanted.push({ itemId: line.itemId, requestLineId: line.id, quantity });
      if (given < most) isDone = false;
      await tx.storeRequestLine.update({ where: { id: line.id }, data: { given, approved: isLast ? given : most } });
    }
    if (!wanted.length) throw ApiError.badRequest('Enter how many are given');
    const handover = await tx.storeHandover.create({ data: { requestId: id, requestKey, givenById: user.id }, select: { id: true } });
    await takeFromStore(tx, user, handover.id, wanted);
    await tx.storeRequest.update({ where: { id }, data: { status: isDone || isLast ? 'GIVEN' : 'APPROVED', ...decided(user), ...(answer ? { answer } : {}) } });
    return { ...found, isAll: isDone };
  });
  if (request) await tellAsker(user, request, id, request.isAll ? 'given out. Say when it has come.' : `part of it is given out${isLast ? ', the rest is not coming' : ''}. Say when it has come.`);
  return id;
}

/** Nothing, or nothing more, is given: with a reason. */
export async function refuseRequest(user, id, body) {
  const answer = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const request = await prisma.$transaction(async (tx) => {
    const found = await lockOpen(tx, user, id);
    const hasSome = found._count.handovers > 0;
    if (hasSome) for (const { id: lineId, given } of found.lines) await tx.storeRequestLine.update({ where: { id: lineId }, data: { approved: given } });
    await tx.storeRequest.update({ where: { id }, data: { status: hasSome ? 'GIVEN' : 'REFUSED', answer, ...decided(user) } });
    return { ...found, hasSome };
  });
  await tellAsker(user, request, id, `${request.hasSome ? 'the rest is not coming' : 'refused'}. ${answer}`);
  return id;
}

/** Whoever asked doesn't need it any more, and has got nothing of it yet. */
export async function cancelRequest(user, id) {
  await prisma.$transaction(async (tx) => {
    const request = await lockOpen(tx, user, id);
    if (request.askedById !== user.id) throw ApiError.forbidden('Only the person who asked can cancel it');
    if (request._count.handovers) throw ApiError.conflict('Some of it has already been given out.', { code: 'ALREADY_GIVEN' });
    await tx.storeRequest.update({ where: { id }, data: { status: 'CANCELLED' } });
  });
  return id;
}

/** It came: said by somebody else than who gave it out. `note` is for what was wrong; the store is told. */
export async function receiveHandover(user, id, body) {
  const receivedNote = readText(body, 'note', 'Note', { maxLength: 255 });
  const handover = await prisma.storeHandover.findFirst({ where: { id, request: { hospitalId: user.hospitalId } }, select: { requestId: true, givenById: true, request: { select: { requestNo: true } } } });
  if (!handover) throw ApiError.notFound('Request not found');
  if (handover.givenById === user.id) throw ApiError.conflict('Somebody else has to say that it came: you gave it out.', { code: 'OWN_HANDOVER' });
  const { count } = await prisma.storeHandover.updateMany({ where: { id, receivedAt: null }, data: { receivedAt: new Date(), receivedById: user.id, receivedNote } });
  if (!count) throw ApiError.conflict('Somebody has already said that it came.', { code: 'ALREADY_RECEIVED' });
  if (receivedNote) await notify(user, { to: [handover.givenById], text: `Request ${handover.request.requestNo}, something was wrong: ${receivedNote}`, page: 'STORE_REQUEST', targetId: handover.requestId });
  return handover.requestId;
}
