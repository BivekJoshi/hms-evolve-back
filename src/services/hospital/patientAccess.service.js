import { OPEN_PAPERS } from '../../config/patientRecord.js';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { patientDetailSelect } from '../../lib/selects.js';
import { askedBy, staysOf } from './admissionView.service.js';
import { visibleTo } from './appointment.service.js';
import { emergenciesOf, wasPatient } from './emergencyAccess.service.js';
import { patientNotFound, toPatient } from './patient.service.js';

/** Whose record a person may open, and which of its papers. */

const DAY = 24 * 60 * 60 * 1000;

export const worksWith = (user) => {
  const allowed = permissionsOf(user.role);
  return { isDesk: allowed.includes('patient:manage'), isMedical: allowed.includes('vitals:record'), isDoctor: allowed.includes('consultation:write') };
};

/** How long a baby counts as newborn, cared for together with the mother. */
export const NEWBORN_DAYS = 42;
export const newbornSince = () => new Date(Date.now() - NEWBORN_DAYS * 24 * 60 * 60 * 1000);

/** The patients whose record this person may open. */
export function patientsOf(user) {
  const { isDesk, isDoctor, isMedical } = worksWith(user);
  if (isDesk) return { hospitalId: user.hospitalId, joinedToId: null };
  const known = [
    { appointments: { some: { ...visibleTo(user), status: { notIn: ['CANCELLED', 'NO_SHOW'] } } } },
    { admissions: { some: staysOf(user, { asked: false }) } },
    { emergencyVisits: { some: { AND: [emergenciesOf(user), wasPatient] } } },
    // Blood that runs has to be ended, and a reaction can come hours later, wherever the patient is by then.
    ...(isMedical ? [{ transfusions: { some: { OR: [{ endedAt: null }, { endedAt: { gt: new Date(Date.now() - DAY) } }] } } }] : []),
    ...(isDoctor
      ? [
          ...askedBy(user),
          { referrals: { some: { toDoctorId: user.id, status: { in: ['SENT', 'ACCEPTED', 'SEEN'] } } } },
          // A death cancels what was booked. Whoever wrote it down can still see it, and take it back.
          { deaths: { some: { recordedById: user.id, cancelledAt: null } } },
          // Unsafe blood whose doctors have left the hospital: every doctor is told (bloodUnit.service.js), and somebody has to see to the patient.
          { transfusions: { some: { unit: { blockedAt: { not: null } }, match: { request: { requestedBy: { isActive: false }, OR: [{ admissionId: null }, { admission: { doctor: { isActive: false } } }] } } } } },
        ]
      : []),
  ];
  // A newborn has no visit or bed of its own yet: whoever looks after the mother looks after the baby. An older child's record is its own.
  const born = { bornAs: { some: { bornAt: { gte: newbornSince() }, birth: { cancelledAt: null, pregnancy: { patient: { OR: known } } } } } };
  return { hospitalId: user.hospitalId, joinedToId: null, OR: [...known, born] };
}

/** The patient, if this person may open the record, or "not found". */
export async function findRecord(user, patientId) {
  const patient = await prisma.patient.findFirst({ where: { AND: [patientsOf(user), { id: patientId }] }, select: patientDetailSelect });
  if (!patient) throw await patientNotFound(user.hospitalId, patientId);
  const { email, nationalId, ...rest } = toPatient(patient);
  return worksWith(user).isDesk ? { ...rest, email, nationalId } : rest;
}

/** Which of these patients this person may open, as a Set. */
export async function whichCanOpen(user, patientIds) {
  const rows = await prisma.patient.findMany({ where: { AND: [patientsOf(user), { id: { in: patientIds } }] }, select: { id: true } });
  return new Set(rows.map((row) => row.id));
}

/** The papers this person may open. */
export const papersOf = (user) => ({
  hospitalId: user.hospitalId,
  removedAt: null,
  ...(worksWith(user).isDoctor ? {} : { OR: [{ kind: { in: OPEN_PAPERS } }, { addedById: user.id }] }),
});
