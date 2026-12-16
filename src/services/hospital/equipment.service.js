import { EquipmentEventKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { moveDay, moveMonths } from '../../utils/payMath.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readDay, readPastDay, readText, readWholeNumber } from '../../utils/readBody.js';
import { notify } from './notice.service.js';

/**
 * The hospital's machines and instruments: what there is, when each is due for a
 * service or a calibration, and what happened to it. Anyone may say that something is
 * broken. The next dates follow from the work that is written down.
 */

const NOTICE_DAYS = 30;
const LISTS = ['IN_USE', 'DUE', 'BROKEN', 'RETIRED'];
const DATES = ['boughtOn', 'warrantyUntil', 'nextServiceOn', 'nextCalibrationOn'];

const equipmentSelect = {
  id: true, name: true, maker: true, model: true, serialNo: true, place: true, boughtOn: true, warrantyUntil: true,
  serviceEvery: true, calibrateEvery: true, nextServiceOn: true, nextCalibrationOn: true, note: true, status: true,
};

/** `dueOn` is the nearer of the two dates; `state` says how that stands today: OK, SOON (within a month) or LATE. */
function toEquipment(row) {
  const dates = Object.fromEntries(DATES.map((field) => [field, fromDateColumn(row[field])]));
  const today = localDay();
  const dueOn = row.status === 'RETIRED' ? null : ([dates.nextServiceOn, dates.nextCalibrationOn].filter(Boolean).sort()[0] ?? null);
  let state = 'OK';
  if (dueOn && dueOn < today) state = 'LATE';
  else if (dueOn && dueOn <= moveDay(today, NOTICE_DAYS)) state = 'SOON';
  return { ...row, ...dates, dueOn, state };
}

/** One list, with how many there are in each. DUE are those with a service or calibration within a month, broken ones too. */
export async function listEquipment(hospitalId, query) {
  const list = LISTS.includes(query.list) ? query.list : 'IN_USE';
  const soon = { lte: toDateColumn(moveDay(localDay(), NOTICE_DAYS)) };
  const of = {
    IN_USE: { status: 'IN_USE' },
    DUE: { status: { not: 'RETIRED' }, OR: [{ nextServiceOn: soon }, { nextCalibrationOn: soon }] },
    BROKEN: { status: 'BROKEN' },
    RETIRED: { status: 'RETIRED' },
  };
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : '';
  const contains = { contains: search, mode: 'insensitive' };
  const where = { AND: [{ hospitalId }, of[list], search ? { OR: [{ name: contains }, { maker: contains }, { model: contains }, { serialNo: contains }, { place: contains }] } : {}] };
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.equipment.count({ where }),
      find: (range) => prisma.equipment.findMany({ where, select: equipmentSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...range }),
    }),
    ...LISTS.map((key) => prisma.equipment.count({ where: { hospitalId, ...of[key] } })),
  ]);
  return { list, ...page, rows: page.rows.map(toEquipment), counts: Object.fromEntries(LISTS.map((key, i) => [key, counts[i]])) };
}

export async function getEquipment(hospitalId, id) {
  const row = await prisma.equipment.findFirst({
    where: { id, hospitalId },
    select: {
      ...equipmentSelect,
      events: { select: { id: true, kind: true, day: true, doneBy: true, note: true, createdAt: true, createdBy: { select: { name: true } } }, orderBy: [{ day: 'desc' }, { id: 'desc' }] },
    },
  });
  if (!row) throw ApiError.notFound('Not found in the register');
  return { ...toEquipment(row), events: row.events.map(({ createdBy, day, ...event }) => ({ ...event, day: fromDateColumn(day), createdBy: createdBy.name })) };
}

const readMonths = (raw, label) => (raw === undefined || raw === null || raw === '' ? null : readWholeNumber(raw, label, { min: 1, max: 120 }));
const asColumn = (day) => (day ? toDateColumn(day) : null);

/**
 * The details, with the next dates as they were typed. A date that isn't given is
 * counted from the day it was bought, or from today.
 */
function readEquipment(body) {
  const boughtOn = readPastDay(body, 'boughtOn', 'The day it was bought');
  const serviceEvery = readMonths(body.serviceEvery, 'Months between services');
  const calibrateEvery = readMonths(body.calibrateEvery, 'Months between calibrations');
  const next = (raw, every, label) => (raw ? readDay(raw, label) : every && moveMonths(boughtOn ?? localDay(), every));
  return {
    name: readText(body, 'name', 'The name', { maxLength: 160, required: true }),
    maker: readText(body, 'maker', 'The maker', { maxLength: 120 }),
    model: readText(body, 'model', 'The model', { maxLength: 120 }),
    serialNo: readText(body, 'serialNo', 'The serial number', { maxLength: 80 }),
    place: readText(body, 'place', 'Where it stands', { maxLength: 120 }),
    note: readText(body, 'note', 'Note', { maxLength: 500 }),
    boughtOn: asColumn(boughtOn),
    warrantyUntil: body.warrantyUntil ? toDateColumn(readDay(body.warrantyUntil, 'The end of the warranty')) : null,
    serviceEvery,
    calibrateEvery,
    nextServiceOn: asColumn(next(body.nextServiceOn, serviceEvery, 'The next service')),
    nextCalibrationOn: asColumn(next(body.nextCalibrationOn, calibrateEvery, 'The next calibration')),
  };
}

export async function addEquipment(user, body) {
  const { id } = await prisma.equipment.create({ data: { ...readEquipment(body), hospitalId: user.hospitalId, createdById: user.id }, select: { id: true } });
  return id;
}

export async function changeEquipment(user, id, body) {
  const data = readEquipment(body);
  const { count } = await prisma.equipment.updateMany({ where: { id, hospitalId: user.hospitalId }, data });
  if (!count) throw ApiError.notFound('Not found in the register');
  return id;
}

/** What each event changes. A service or calibration moves its next date; it doesn't mend what is broken. */
const CHANGES = {
  SERVICE: ({ serviceEvery }, day) => ({ nextServiceOn: serviceEvery ? toDateColumn(moveMonths(day, serviceEvery)) : null }),
  CALIBRATION: ({ calibrateEvery }, day) => ({ nextCalibrationOn: calibrateEvery ? toDateColumn(moveMonths(day, calibrateEvery)) : null }),
  FAULT: () => ({ status: 'BROKEN' }),
  REPAIR: () => ({ status: 'IN_USE' }),
  RETIRED: () => ({ status: 'RETIRED' }),
};

/** Write down what happened: `{ kind, day, doneBy, note, requestKey }`. Sent twice, it counts once. */
export async function addEvent(user, id, body) {
  const kind = readChoice(body.kind, Object.values(EquipmentEventKind), 'Choose what happened');
  const needsNote = { FAULT: 'What is wrong', RETIRED: 'Why it is taken out of use' }[kind];
  const event = {
    kind,
    day: readPastDay(body, 'day', 'The day') ?? localDay(),
    doneBy: readText(body, 'doneBy', 'Who did it', { maxLength: 160 }),
    note: readText(body, 'note', needsNote ?? 'Note', { maxLength: 500, required: Boolean(needsNote) }),
    requestKey: readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true }),
  };
  const told = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM equipment WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
    const equipment = await tx.equipment.findFirst({
      where: { id, hospitalId: user.hospitalId },
      select: { name: true, place: true, status: true, serviceEvery: true, calibrateEvery: true, events: { where: { OR: [{ requestKey: event.requestKey }, { kind, day: { gt: toDateColumn(event.day) } }] }, select: { requestKey: true } } },
    });
    if (!equipment) throw ApiError.notFound('Not found in the register');
    if (equipment.events.some((other) => other.requestKey === event.requestKey)) return null;
    if (equipment.status === 'RETIRED') throw ApiError.conflict('This was taken out of use.', { code: 'RETIRED' });
    if (kind === 'REPAIR' && equipment.status !== 'BROKEN') throw ApiError.conflict('This is not reported as broken.', { code: 'NOT_BROKEN' });
    await tx.equipmentEvent.create({ data: { ...event, day: toDateColumn(event.day), equipmentId: id, createdById: user.id } });
    // An older service, written up later, doesn't move the date back.
    if (!equipment.events.length) await tx.equipment.update({ where: { id }, data: CHANGES[kind](equipment, event.day) });
    return equipment;
  });
  if (told && kind === 'FAULT') {
    await notify(user, { roles: ['ADMIN'], text: `Broken: ${[told.name, told.place].filter(Boolean).join(', ')}. ${event.note}`, page: 'EQUIPMENT', targetId: id });
  }
  return id;
}
