import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { isId, readChoice, readComingDay, readId, readText } from '../../utils/readBody.js';
import { notify } from './notice.service.js';
import { findRecord, worksWith } from './patientAccess.service.js';
import { STAFF_ROLES } from './staff.service.js';

/**
 * Things to do that people give each other, to one person or to a role until
 * someone of it takes them. A task is never edited: it is handed on or closed.
 */

const by = { select: { id: true, name: true } };
const taskSelect = {
  id: true, title: true, note: true, role: true, isUrgent: true, dueOn: true, status: true, result: true, createdAt: true, closedAt: true,
  assignee: by, createdBy: by, closedBy: by, patient: { select: { id: true, patientNo: true, name: true } },
};

const isMine = (user) => ({ OR: [{ assigneeId: user.id }, { role: user.role }] });
const concernsMe = (user) => ({ OR: [{ assigneeId: user.id }, { role: user.role }, { createdById: user.id }, { closedById: user.id }] });

function toTask(user, task) {
  const isOpen = task.status === 'OPEN';
  const isForMe = task.assignee ? task.assignee.id === user.id : task.role === user.role;
  const dueOn = fromDateColumn(task.dueOn);
  return {
    ...task,
    dueOn,
    isLate: isOpen && Boolean(dueOn) && dueOn < localDay(),
    isMine: task.assignee?.id === user.id,
    canTake: isOpen && task.role === user.role,
    canClose: isOpen && (isForMe || task.createdBy.id === user.id),
  };
}

/** Mine, those waiting for someone of my role, those I gave to others, and what was finished. */
const LISTS = {
  MINE: (user) => ({ status: 'OPEN', assigneeId: user.id }),
  ROLE: (user) => ({ status: 'OPEN', role: user.role }),
  GIVEN: (user) => ({ status: 'OPEN', createdById: user.id, OR: [{ assigneeId: null }, { assigneeId: { not: user.id } }] }),
  CLOSED: (user) => ({ status: { not: 'OPEN' }, ...concernsMe(user) }),
};

export async function listTasks(user, query) {
  const whereOf = (name) => ({ hospitalId: user.hospitalId, ...LISTS[name](user) });
  const list = Object.hasOwn(LISTS, query.list) ? query.list : 'MINE';
  const where = whereOf(list);
  const waiting = ['MINE', 'ROLE', 'GIVEN'];
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.staffTask.count({ where }),
      find: (range) =>
        prisma.staffTask.findMany({
          where, ...range, select: taskSelect,
          orderBy: list === 'CLOSED' ? { closedAt: 'desc' } : [{ isUrgent: 'desc' }, { dueOn: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
        }),
    }),
    ...waiting.map((name) => prisma.staffTask.count({ where: whereOf(name) })),
  ]);
  return { ...page, rows: page.rows.map((task) => toTask(user, task)), list, counts: Object.fromEntries(waiting.map((name, i) => [name, counts[i]])) };
}

/** What is still to do about one patient: for nurses and doctors all of it, for others what concerns them. */
export async function listPatientTasks(user, patientId) {
  await findRecord(user, patientId);
  const tasks = await prisma.staffTask.findMany({
    where: { hospitalId: user.hospitalId, patientId, status: 'OPEN', ...(worksWith(user).isMedical ? {} : concernsMe(user)) },
    select: taskSelect,
    orderBy: [{ isUrgent: 'desc' }, { dueOn: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    take: 100,
  });
  return tasks.map((task) => toTask(user, task));
}

/** Everyone a task can be given to. */
export const listPeople = (user) =>
  prisma.user.findMany({ where: { hospitalId: user.hospitalId, isActive: true }, select: { id: true, name: true, role: true }, orderBy: { name: 'asc' } });

/** Who it is for: `{ assigneeId }` or `{ role }`. */
async function readReceiver(user, body) {
  if (!body.assigneeId) return { assigneeId: null, role: readChoice(body.role, STAFF_ROLES, 'Choose who it is for') };
  const assigneeId = readId(body.assigneeId, 'Choose who it is for');
  if (!(await prisma.user.count({ where: { id: assigneeId, hospitalId: user.hospitalId, isActive: true } }))) throw ApiError.badRequest('Choose who it is for');
  return { assigneeId, role: null };
}

const tell = (user, { assigneeId, role }, text, isUrgent = false) =>
  notify(user, { ...(assigneeId ? { to: [assigneeId] } : { roles: [role] }), text, isUrgent, page: 'TASKS' });

/** Give a task to someone, a role or yourself. The same `requestKey` again gives it once. */
export async function giveTask(user, body) {
  const { hospitalId } = user;
  const task = {
    ...(await readReceiver(user, body)),
    title: readText(body, 'title', 'What to do', { maxLength: 200, required: true }),
    note: readText(body, 'note', 'The note', { maxLength: 1000 }),
    dueOn: null,
    isUrgent: body.isUrgent === true,
    requestKey: readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true }),
  };
  const dueOn = readComingDay(body, 'dueOn', 'The last day for it');
  if (dueOn) task.dueOn = toDateColumn(dueOn);
  let patient = null;
  if (body.patientId) {
    if (!permissionsOf(user.role).includes('record:view')) throw ApiError.badRequest("You can't give a task about a patient");
    patient = await findRecord(user, readId(body.patientId, 'Choose a patient'));
  }
  try {
    await prisma.staffTask.create({ data: { ...task, hospitalId, patientId: patient?.id ?? null, createdById: user.id } });
  } catch (error) {
    if (error.code === 'P2002') return { patient };
    throw error;
  }
  await tell(user, task, `${user.name} gave you a task: ${task.title}`, task.isUrgent);
  return { patient };
}

const notFound = () => ApiError.notFound('Task not found');
const closed = () => ApiError.conflict('This task is already closed.', { code: 'TASK_CLOSED' });

async function findTask(user, id, where) {
  const task = await prisma.staffTask.findFirst({ where: { id, hospitalId: user.hospitalId, ...where }, select: { id: true, title: true, status: true, isUrgent: true, createdById: true } });
  if (!task) throw notFound();
  if (task.status !== 'OPEN') throw closed();
  return task;
}

/** A task for my role becomes mine. Of two people, the second is told. */
export async function takeTask(user, id) {
  const { count } = await prisma.staffTask.updateMany({ where: { id, hospitalId: user.hospitalId, status: 'OPEN', role: user.role }, data: { assigneeId: user.id, role: null } });
  if (count) return;
  // Once a colleague has it, it is no longer for the role: say that, not that it is gone.
  const isTaken = await prisma.staffTask.count({ where: { id, hospitalId: user.hospitalId, assignee: { role: user.role } } });
  if (!isTaken) await findTask(user, id, concernsMe(user));
  throw ApiError.conflict('Someone has already taken this task.', { code: 'TASK_TAKEN' });
}

/** Pass it on: my own, one for my role, or one I gave. */
export async function passTask(user, id, body) {
  const receiver = await readReceiver(user, body);
  const task = await findTask(user, id, { OR: [...isMine(user).OR, { createdById: user.id }] });
  const { count } = await prisma.staffTask.updateMany({ where: { id, status: 'OPEN' }, data: receiver });
  if (!count) throw closed();
  await tell(user, receiver, `${user.name} passed a task to you: ${task.title}`, task.isUrgent);
}

/** Done, or not needed any more, which takes a reason. Whoever gave it is told. */
export async function closeTask(user, id, body) {
  const isDone = readChoice(body.status, ['DONE', 'CANCELLED'], 'Say if it was done') === 'DONE';
  const result = readText(body, 'result', isDone ? 'What came of it' : 'Why not', { maxLength: 500, required: !isDone });
  const task = await findTask(user, id, { OR: [...isMine(user).OR, { createdById: user.id }] });
  const { count } = await prisma.staffTask.updateMany({
    where: { id, status: 'OPEN' },
    data: { status: isDone ? 'DONE' : 'CANCELLED', result, closedAt: new Date(), closedById: user.id },
  });
  if (!count) throw closed();
  await notify(user, { to: [task.createdById], text: `${user.name} ${isDone ? 'finished' : 'closed, not done'}: ${task.title}${result ? `. ${result}` : ''}`, page: 'TASKS' });
}

/** At the end of a shift: everything I still have to do goes to a colleague or my role. */
export async function handOver(user, body) {
  const receiver = await readReceiver(user, body);
  if (receiver.assigneeId === user.id) throw ApiError.badRequest('Choose someone else');
  const chosen = Array.isArray(body.taskIds) ? body.taskIds.filter(isId) : null;
  const { count } = await prisma.staffTask.updateMany({ where: { hospitalId: user.hospitalId, assigneeId: user.id, status: 'OPEN', ...(chosen ? { id: { in: chosen } } : {}) }, data: receiver });
  if (!count) throw ApiError.conflict('You have no open tasks.', { code: 'NO_TASKS' });
  await tell(user, receiver, `${user.name} handed ${count === 1 ? 'a task' : `${count} tasks`} over to you`);
  return count;
}
