import prisma from '../../lib/prisma.js';
import { latestReadingFirst, readingsThatCount } from '../../lib/selects.js';
import { staysOf } from './admissionView.service.js';
import { findVisitNow } from './patientPlace.service.js';
import { whereNow } from './stayAccount.service.js';
import { nextReading } from './wardChart.service.js';

/**
 * Where a patient is now: today's visit, the bed they are in or wait for, and for
 * nurses and doctors when readings are due and the operation ahead.
 */
export async function readNow(user, patientId, { isMedical }) {
  const [visit, stay] = await Promise.all([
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
  if (!stay) return { visit, stay: null, operation: null };
  const { vitalSigns: [last], surgeries: [operation], readingsEvery, doctor, ...place } = stay;
  const readings = isMedical && place.status === 'ADMITTED' ? { readingsEvery, nextReadingAt: nextReading({ readingsEvery, admittedAt: place.admittedAt }, last?.createdAt) } : {};
  return {
    visit,
    stay: { ...whereNow([place]), doctor: doctor.name, ...readings },
    operation: isMedical && operation ? { ...operation, room: operation.room.name } : null,
  };
}
