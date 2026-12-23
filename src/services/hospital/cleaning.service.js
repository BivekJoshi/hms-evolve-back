import { CleaningKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readId, readText } from '../../utils/readBody.js';
import { notify } from './notice.service.js';

/**
 * What has to be cleaned. A bed a patient has left is not clean until its task is
 * done; a bed without an open task is ready, so nothing had to be said about the beds
 * there were. Nobody who cleans is told who lay in it.
 */

const OPEN = ['TO_DO', 'DOING'];
const MAX_OPEN = 500;

/** The task that says a bed isn't clean, to select from a bed. */
export const OPEN_TASK = { kind: 'BED', status: { in: OPEN } };

/** READY, TO_CLEAN or BEING_CLEANED, from a bed's open task if it has one. */
export function bedState(task) {
  if (!task) return 'READY';
  return task.status === 'DOING' ? 'BEING_CLEANED' : 'TO_CLEAN';
}

/** Run with the bed locked, or the answer may be old at once. */
export const openBedTask = (db, bedId) => db.cleaningTask.findFirst({ where: { ...OPEN_TASK, bedId }, select: { id: true, status: true } });

const lockBed = (tx, bedId) => tx.$queryRaw`SELECT id FROM beds WHERE id = ${bedId} FOR NO KEY UPDATE`;
const bedNames = { select: { name: true, wardId: true, ward: { select: { name: true } } } };

/**
 * A patient left this bed: it has to be cleaned before the next one gets it. Someone
 * may have been put in it before it was clean; then it begins again. Gives what to
 * tell the cleaners (tellCleaners) once the change is saved.
 */
export async function bedLeft(tx, user, bedId) {
  await lockBed(tx, bedId);
  const bed = await tx.bed.findUnique({ where: { id: bedId }, ...bedNames });
  // In one step: a cleaner may be closing it at this moment, and what is closed can't be changed.
  const { count } = await tx.cleaningTask.updateMany({ where: { ...OPEN_TASK, bedId }, data: { status: 'TO_DO', startedAt: null, startedById: null } });
  if (!count) await tx.cleaningTask.create({ data: { hospitalId: user.hospitalId, kind: 'BED', bedId, wardId: bed.wardId, place: `Bed ${bed.name}`, createdById: user.id } });
  return bed;
}

export async function tellCleaners(user, bed) {
  if (bed) await notify(user, { roles: ['STAFF'], text: `Bed ${bed.name} in ${bed.ward.name} is empty and has to be cleaned`, page: 'CLEANING' });
}

// -----------------------------------------------------------------------------
// The list
// -----------------------------------------------------------------------------

const name = { select: { name: true } };
const taskSelect = {
  id: true, kind: true, status: true, place: true, note: true, isUrgent: true, createdAt: true, startedAt: true, closedAt: true, result: true,
  ward: { select: { id: true, name: true } },
  bed: { select: { id: true, name: true, stays: { where: { endedAt: null }, select: { id: true } } } },
  createdBy: name, startedBy: name, closedBy: name,
};

const toTask = ({ bed, createdBy, startedBy, closedBy, ...task }) => ({
  ...task,
  bed: bed && { id: bed.id, name: bed.name, isTaken: bed.stays.length > 0 },
  createdBy: createdBy.name,
  startedBy: startedBy?.name ?? null,
  closedBy: closedBy?.name ?? null,
});

const byName = new Intl.Collator('en', { numeric: true });

/** Everything still to do, ward by ward: the urgent first, then what has waited longest. Places outside a ward come last. */
async function listOpen(hospitalId) {
  const rows = await prisma.cleaningTask.findMany({
    where: { hospitalId, status: { in: OPEN } },
    select: taskSelect,
    orderBy: [{ isUrgent: 'desc' }, { id: 'asc' }],
    take: MAX_OPEN,
  });
  const wards = new Map();
  for (const { ward, ...task } of rows.map(toTask)) {
    const key = ward?.id ?? 0;
    if (!wards.has(key)) wards.set(key, { id: ward?.id ?? null, name: ward?.name ?? null, tasks: [] });
    wards.get(key).tasks.push(task);
  }
  return [...wards.values()].sort((a, b) => (a.id === null) - (b.id === null) || byName.compare(a.name, b.name));
}

/** `list` is OPEN, or CLOSED for what was done and by whom, latest first. */
export async function listCleaning(hospitalId, query) {
  if (query.list !== 'CLOSED') return { wards: await listOpen(hospitalId) };
  const where = { hospitalId, status: { notIn: OPEN } };
  const page = await paginate(query, {
    count: () => prisma.cleaningTask.count({ where }),
    find: (range) => prisma.cleaningTask.findMany({ where, ...range, select: taskSelect, orderBy: [{ closedAt: 'desc' }, { id: 'desc' }] }),
  });
  return { ...page, rows: page.rows.map(toTask) };
}

/** The wards and beds something can be asked for. */
export function cleaningPlaces(hospitalId) {
  return prisma.ward.findMany({
    where: { hospitalId, isActive: true },
    select: { id: true, name: true, beds: { where: { isActive: true }, select: { id: true, name: true }, orderBy: { id: 'asc' } } },
    orderBy: { name: 'asc' },
  });
}

/** Ask for something to be cleaned: `{ kind, bedId }` for a bed, or `{ kind, wardId, place }` with at least one of the two. */
export async function askCleaning(user, body) {
  const { hospitalId } = user;
  const kind = readChoice(body.kind, Object.values(CleaningKind), 'Choose what has to be done');
  const task = {
    hospitalId, kind,
    note: readText(body, 'note', 'Note', { maxLength: 255 }),
    isUrgent: body.isUrgent === true,
    requestKey: readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true }),
    createdById: user.id,
  };
  const isSent = () => prisma.cleaningTask.count({ where: { hospitalId, requestKey: task.requestKey } });
  if (await isSent()) return;

  try {
    await prisma.$transaction(async (tx) => {
      if (kind === 'BED') {
        const bedId = readId(body.bedId, 'Choose a bed');
        await lockBed(tx, bedId);
        const bed = await tx.bed.findFirst({ where: { id: bedId, ward: { hospitalId } }, ...bedNames });
        if (!bed) throw ApiError.badRequest('Choose a bed');
        if (await openBedTask(tx, bedId)) throw ApiError.conflict('This bed is already on the list.', { code: 'ALREADY_ASKED' });
        Object.assign(task, { bedId, wardId: bed.wardId, place: `Bed ${bed.name}` });
      } else {
        const place = readText(body, 'place', 'The place', { maxLength: 160 });
        const wardId = body.wardId ? readId(body.wardId, 'Choose a ward') : null;
        if (wardId && !(await tx.ward.count({ where: { id: wardId, hospitalId } }))) throw ApiError.badRequest('Choose a ward');
        if (!wardId && !place) throw ApiError.badRequest('Say where');
        Object.assign(task, { wardId, place });
      }
      await tx.cleaningTask.create({ data: task });
    });
  } catch (error) {
    if (error.code === 'P2002' && (await isSent())) return;
    throw error;
  }
  const where = [task.place, task.wardId && (await prisma.ward.findUnique({ where: { id: task.wardId }, ...name })).name].filter(Boolean).join(', ');
  await notify(user, { roles: ['STAFF'], text: `To clean${task.isUrgent ? ' at once' : ''}: ${where}${task.note ? `. ${task.note}` : ''}`, page: 'CLEANING', isUrgent: task.isUrgent });
}

async function change(user, id, from, data) {
  const { count } = await prisma.cleaningTask.updateMany({ where: { id, hospitalId: user.hospitalId, status: { in: from } }, data });
  if (count) return;
  const task = await prisma.cleaningTask.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { status: true, startedBy: name } });
  if (!task) throw ApiError.notFound('Not found on the list');
  if (task.status === 'DOING') throw ApiError.conflict(`${task.startedBy.name} has already started.`, { code: 'STARTED' });
  throw ApiError.conflict('This is already closed.', { code: 'CLEANING_CLOSED' });
}

export const startCleaning = (user, id) => change(user, id, ['TO_DO'], { status: 'DOING', startedAt: new Date(), startedById: user.id });

/** Done, whether or not somebody said they had started. */
export const finishCleaning = (user, id, body) =>
  change(user, id, OPEN, { status: 'DONE', closedAt: new Date(), closedById: user.id, result: readText(body, 'result', 'Note', { maxLength: 255 }) });

/** Not needed after all, which takes a reason. */
export const dropCleaning = (user, id, body) =>
  change(user, id, OPEN, { status: 'CANCELLED', closedAt: new Date(), closedById: user.id, result: readText(body, 'reason', 'Reason', { maxLength: 255, required: true }) });
