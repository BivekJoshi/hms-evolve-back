import prisma from '../../lib/prisma.js';
import { localDay, onDay } from '../../utils/localTime.js';
import { staysOf } from './admissionView.service.js';
import { visibleTo } from './appointment.service.js';
import { assertAlive } from './patientBooking.service.js';
import { assertAdmitted, lockStay } from './stayAccount.service.js';

/** Where something written on a patient's page belongs. */

/** Today's visit this person may open: the one going on before one still to come. */
export async function findVisitNow(user, patientId, statuses = ['BOOKED', 'CHECKED_IN']) {
  const visits = await prisma.appointment.findMany({
    where: { AND: [visibleTo(user), { patientId, status: { in: statuses }, startsAt: onDay(localDay()) }] },
    select: { id: true, status: true, startsAt: true, isWalkIn: true, tokenNo: true, doctor: { select: { id: true, name: true } }, emergencyVisit: { select: { id: true } } },
    orderBy: { startsAt: 'asc' },
  });
  const now = visits.find((visit) => visit.status === 'CHECKED_IN') ?? visits[0];
  if (!now) return null;
  const { emergencyVisit, ...visit } = now;
  return { ...visit, isEmergency: Boolean(emergencyVisit) };
}

/** `{ admissionId, appointmentId }`: the stay the patient is in, or the visit going on now, or neither. */
export async function findPlace(user, patientId) {
  const stay = await prisma.admission.findFirst({ where: { AND: [staysOf(user), { patientId, status: 'ADMITTED' }] }, select: { id: true } });
  const visit = stay ? null : await findVisitNow(user, patientId, ['CHECKED_IN']);
  return { admissionId: stay?.id ?? null, appointmentId: visit?.id ?? null };
}

/**
 * `write(tx, place)` with the patient locked, so that the same thing sent twice takes
 * turns, and the stay as well, so that nothing lands in one that is being closed.
 */
export async function writeInPlace(user, patientId, write) {
  const place = await findPlace(user, patientId);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
    await assertAlive(tx, patientId);
    if (place.admissionId) assertAdmitted(await lockStay(tx, user, place.admissionId));
    return write(tx, place);
  });
}
