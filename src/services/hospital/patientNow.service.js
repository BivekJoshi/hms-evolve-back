import prisma from '../../lib/prisma.js';
import { latestReadingFirst, readingsThatCount } from '../../lib/selects.js';
import { permissionsOf } from '../../config/permissions.js';
import { staysOf } from './admissionView.service.js';
import { emergenciesOf, isThere } from './emergencyAccess.service.js';
import { findVisitNow } from './patientPlace.service.js';
import { whereNow } from './stayAccount.service.js';
import { nextReading } from './wardChart.service.js';

/** Without how urgent it is: that is on the page of the visit, for nurses and doctors. */
async function readEmergency(user, patientId) {
  if (!permissionsOf(user.role).includes('emergency:view')) return null;
  const visit = await prisma.emergencyVisit.findFirst({
    where: { AND: [emergenciesOf(user), isThere, { patientId }] },
    select: { id: true, arrivedAt: true, place: true, appointmentId: true, appointment: { select: { doctor: { select: { name: true } } } } },
    orderBy: { id: 'desc' },
  });
  if (!visit) return null;
  const { appointment, ...now } = visit;
  return { ...now, doctor: appointment?.doctor.name ?? null };
}

/**
 * Where a patient is now: in the emergency department, today's visit, the bed they are in or wait for, and for
 * nurses and doctors when readings are due and the operation ahead.
 */
export async function readNow(user, patientId, { isMedical }) {
  const [emergency, visit, stay] = await Promise.all([
    readEmergency(user, patientId),
    findVisitNow(user, patientId),
    prisma.admission.findFirst({
      where: { AND: [staysOf(user), { patientId, status: { in: ['REQUESTED', 'ADMITTED'] } }] },
      select: {
        id: true, admissionNo: true, status: true, admittedAt: true, readyAt: true, readingsEvery: true,
        doctor: { select: { name: true } },
        stays: { where: { endedAt: null }, select: { wardName: true, bedName: true } },
        vitalSigns: { where: readingsThatCount, select: { createdAt: true }, orderBy: latestReadingFirst, take: 1 },
        surgeries: {
          where: { status: { in: ['PLANNED', 'IN_THEATRE', 'RECOVERY'] } },
          select: { id: true, operation: true, site: true, startsAt: true, status: true, isEmergency: true, room: { select: { name: true } } },
          orderBy: { startsAt: 'asc' },
          take: 1,
        },
      },
      orderBy: { id: 'desc' },
    }),
  ]);
  if (!stay) return { emergency, visit, stay: null, operation: null };
  const { vitalSigns: [last], surgeries: [operation], readingsEvery, doctor, ...place } = stay;
  const readings = isMedical && place.status === 'ADMITTED' ? { readingsEvery, nextReadingAt: nextReading({ readingsEvery, admittedAt: place.admittedAt }, last?.createdAt) } : {};
  return {
    emergency,
    visit,
    stay: { ...whereNow([place]), doctor: doctor.name, ...readings },
    operation: isMedical && operation ? { ...operation, room: operation.room.name } : null,
  };
}
