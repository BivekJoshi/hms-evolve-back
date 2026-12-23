import { NOTICE_PAGES } from '../../config/notices.js';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { paginate } from '../../utils/pagination.js';
import { isId } from '../../utils/readBody.js';

/** What the app tells one person: a report is ready, a task was given to them. */

const KEEP_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

/**
 * Tell people (`to`, their ids) or everyone with a role (`roles`) about something
 * `user` did; never `user` themselves. Call it after the change is saved: if telling
 * fails, the change still stands. `createdAt` only where the moment itself would tell too much.
 */
export async function notify(user, { to = [], roles = [], text, page, targetId = null, isUrgent = false, createdAt }) {
  try {
    if (!NOTICE_PAGES.includes(page)) throw new Error(`"${page}" is not a page a notice can lead to`);
    const people = await prisma.user.findMany({
      where: { hospitalId: user.hospitalId, isActive: true, id: { not: user.id }, OR: [{ id: { in: to.filter(Boolean) } }, { role: { in: roles } }] },
      select: { id: true },
    });
    if (!people.length) return;
    const notice = { hospitalId: user.hospitalId, text: text.slice(0, 255), page, targetId, isUrgent, createdAt };
    await prisma.notice.createMany({ data: people.map(({ id }) => ({ ...notice, userId: id })) });
  } catch (error) {
    console.error('A notice could not be sent:', error);
  }
}

/**
 * Where whoever ordered something reads the answer: in the visit, in the stay, on the
 * patient's page when a doctor ordered it there, or on the order itself. `kind` is LAB or IMAGING.
 */
export function placeOf({ id, appointmentId, admissionId, patientId, orderedBy }, kind) {
  if (admissionId) return { page: 'STAY', targetId: admissionId };
  if (appointmentId) return { page: 'VISIT', targetId: appointmentId };
  if (permissionsOf(orderedBy.role).includes('consultation:write')) return { page: `PATIENT_${kind}`, targetId: patientId };
  return { page: `${kind}_ORDER`, targetId: id };
}

/** What tellAnswer() has to know about an order. */
export const answerSelect = {
  id: true,
  patientId: true,
  orderedById: true,
  orderedBy: { select: { role: true } },
  appointmentId: true,
  appointment: { select: { doctorId: true, status: true } },
  admissionId: true,
  admission: { select: { doctorId: true, status: true } },
};

/**
 * Tell whoever ordered something the news of it, mostly that the answer is there, on a
 * page they may open, and also the doctor it now falls to: the one the visit was moved to,
 * or once the patient has gone home the one responsible for the stay, as nobody goes
 * round there any more.
 */
export async function tellAnswer(user, order, kind, news) {
  const { admission, appointment, orderedById, patientId } = order;
  const place = placeOf(order, kind);
  // A visit that was cancelled or missed can't be opened by anyone (findVisit).
  const isVisit = appointment && !['CANCELLED', 'NO_SHOW'].includes(appointment.status);
  const doctorId = admission ? admission.status === 'DISCHARGED' && admission.doctorId : isVisit && appointment.doctorId;
  const isTheirs = admission || !appointment || doctorId === orderedById;
  await notify(user, { ...news, to: [orderedById], ...(isTheirs ? place : { page: `PATIENT_${kind}`, targetId: patientId }) });
  if (doctorId && doctorId !== orderedById) await notify(user, { ...news, to: [doctorId], ...place });
}

const unreadOf = (user) => prisma.notice.count({ where: { userId: user.id, readAt: null } });

export async function listNotices(user, query) {
  const where = { userId: user.id, ...(query.unread ? { readAt: null } : {}) };
  const [page, unread] = await Promise.all([
    paginate(query, {
      count: () => prisma.notice.count({ where }),
      find: (range) =>
        prisma.notice.findMany({ where, ...range, select: { id: true, text: true, page: true, targetId: true, isUrgent: true, createdAt: true, readAt: true }, orderBy: { id: 'desc' } }),
    }),
    unreadOf(user),
  ]);
  return { ...page, unread };
}

/** For the number on the bell, which is asked for often. */
export async function countUnread(user) {
  const [unread, urgent] = await Promise.all([unreadOf(user), prisma.notice.count({ where: { userId: user.id, readAt: null, isUrgent: true } })]);
  return { unread, urgent };
}

/** Mark one as read, or with no id all of them. Old ones are cleared away at the same time. */
export async function readNotices(user, body) {
  const now = new Date();
  await prisma.notice.updateMany({ where: { userId: user.id, readAt: null, ...(isId(body.id) ? { id: body.id } : {}) }, data: { readAt: now } });
  await prisma.notice.deleteMany({ where: { userId: user.id, readAt: { not: null }, createdAt: { lt: new Date(now - KEEP_DAYS * DAY) } } });
  return countUnread(user);
}
