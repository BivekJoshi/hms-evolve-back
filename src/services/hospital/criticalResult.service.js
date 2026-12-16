import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { patientSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readText } from '../../utils/readBody.js';
import { placeOf } from './notice.service.js';
import { toPatient } from './patient.service.js';

/**
 * Results that can't wait. Each stays open until a doctor has read it in the app
 * and said what they do, or the lab has phoned someone who repeated it back. The
 * doctor who ordered the test sees it first; half an hour later every doctor does.
 */

const EVERYONE_AFTER_MINUTES = 30;

const name = { select: { id: true, name: true, phone: true } };
const select = {
  id: true, summary: true, status: true, createdAt: true, answeredAt: true, toldName: true, answer: true, orderId: true,
  doctor: name, answeredBy: { select: { name: true } },
  order: { select: { id: true, appointmentId: true, admissionId: true, patientId: true, orderedBy: { select: { role: true } } } },
  patient: { select: { ...patientSelect, admissions: { where: { status: 'ADMITTED' }, select: { stays: { where: { endedAt: null }, select: { wardName: true, bedName: true } } } } } },
};

function toCritical({ order, answeredBy, patient: { admissions, ...patient }, ...row }) {
  const [bed = null] = admissions[0]?.stays ?? [];
  return { ...row, ...placeOf(order, 'LAB'), answeredBy: answeredBy?.name ?? null, patient: toPatient(patient), bed };
}

const roleOf = (user) => {
  const allowed = permissionsOf(user.role);
  return { isDoctor: allowed.includes('consultation:write'), isLab: allowed.includes('lab:work') };
};

/** Those still waiting for this person. */
function waitingFor(user) {
  const { isDoctor, isLab } = roleOf(user);
  const open = { hospitalId: user.hospitalId, status: 'OPEN' };
  if (isLab) return open;
  if (!isDoctor) return null;
  return { ...open, OR: [{ doctorId: user.id }, { doctorId: null }, { createdAt: { lt: new Date(Date.now() - EVERYONE_AFTER_MINUTES * 60 * 1000) } }] };
}

/** Asked for once a minute by everyone who is signed in, with the number on the bell. */
export async function countCritical(user) {
  const where = waitingFor(user);
  return where ? prisma.criticalResult.count({ where }) : 0;
}

/** What is waiting, oldest first; the lab can also look back over those answered (`?list=ANSWERED`). */
export async function listCritical(user, query) {
  const isPast = query.list === 'ANSWERED' && roleOf(user).isLab;
  const where = isPast ? { hospitalId: user.hospitalId, status: { not: 'OPEN' } } : waitingFor(user);
  const page = await paginate(query, {
    count: () => prisma.criticalResult.count({ where }),
    find: (range) => prisma.criticalResult.findMany({ where, ...range, select, orderBy: { id: isPast ? 'desc' : 'asc' } }),
  });
  return { ...page, rows: page.rows.map(toCritical), list: isPast ? 'ANSWERED' : 'OPEN' };
}

/** "Potassium 6.9 mmol/L, Sodium 110 mmol/L" */
const sum = (rows) => rows.map(({ name: part, value, unit }) => `${part} ${value}${unit ? ` ${unit}` : ''}`).join(', ').slice(0, 500);

/**
 * A report was written, in the same transaction. What the one before it raised no
 * longer holds; if this one is critical it raises its own. Answers with it, or null.
 */
export async function raiseCritical(tx, user, order, { reportId, orderTestId, rows }) {
  await tx.criticalResult.updateMany({
    where: { status: 'OPEN', report: { orderTestId } },
    data: { status: 'REPLACED', answeredAt: new Date(), answeredById: user.id },
  });
  const critical = rows.filter((row) => row.isCritical);
  if (!critical.length) return null;
  const isDoctors = permissionsOf(order.orderedBy.role).includes('consultation:write');
  return tx.criticalResult.create({
    data: { hospitalId: user.hospitalId, reportId, orderId: order.id, patientId: order.patientId, doctorId: isDoctors ? order.orderedById : null, summary: sum(critical) },
    select: { summary: true, doctorId: true },
  });
}

/**
 * A doctor: `{ answer }`, what they do about it. The lab: `{ toldName, repeated: true,
 * answer? }`, whom they phoned. Of two at once, the second is told.
 */
export async function answerCritical(user, id, body) {
  const { isDoctor } = roleOf(user);
  const result = await prisma.criticalResult.findFirst({ where: { id, hospitalId: user.hospitalId }, select: { status: true } });
  if (!result) throw ApiError.notFound('Critical result not found');
  const answer = readText(body, 'answer', isDoctor ? 'What you do about it' : 'The note', { maxLength: 500, required: isDoctor });
  const toldName = isDoctor ? null : readText(body, 'toldName', 'Who you told', { maxLength: 120, required: true });
  if (!isDoctor && body.repeated !== true) throw ApiError.badRequest('Have them repeat the result back to you first');
  const { count } = await prisma.criticalResult.updateMany({
    where: { id, status: 'OPEN' },
    data: { status: isDoctor ? 'SEEN' : 'TOLD', answer, toldName, answeredAt: new Date(), answeredById: user.id },
  });
  if (!count) throw ApiError.conflict(result.status === 'REPLACED' ? 'This result has been corrected.' : 'Someone has already answered this.', { code: 'ALREADY_ANSWERED' });
}
