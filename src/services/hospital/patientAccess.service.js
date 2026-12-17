import { OPEN_PAPERS } from '../../config/patientRecord.js';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { patientDetailSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { staysOf } from './admissionView.service.js';
import { visibleTo } from './appointment.service.js';
import { toPatient } from './patient.service.js';

/** Whose record a person may open, and which of its papers. */

export const worksWith = (user) => {
  const allowed = permissionsOf(user.role);
  return { isDesk: allowed.includes('patient:manage'), isMedical: allowed.includes('vitals:record'), isDoctor: allowed.includes('consultation:write') };
};

/** The patients whose record this person may open. */
export function patientsOf(user) {
  const { isDesk, isDoctor } = worksWith(user);
  if (isDesk) return { hospitalId: user.hospitalId };
  return {
    hospitalId: user.hospitalId,
    OR: [
      { appointments: { some: { ...visibleTo(user), status: { notIn: ['CANCELLED', 'NO_SHOW'] } } } },
      { admissions: { some: staysOf(user) } },
      ...(isDoctor
        ? [
            { referrals: { some: { toDoctorId: user.id, status: { in: ['SENT', 'ACCEPTED', 'SEEN'] } } } },
            // A death cancels what was booked. Whoever wrote it down can still see it, and take it back.
            { deaths: { some: { recordedById: user.id, cancelledAt: null } } },
          ]
        : []),
    ],
  };
}

/** The patient, if this person may open the record, or "not found". */
export async function findRecord(user, patientId) {
  const patient = await prisma.patient.findFirst({ where: { AND: [patientsOf(user), { id: patientId }] }, select: patientDetailSelect });
  if (!patient) throw ApiError.notFound('Patient not found');
  const { email, nationalId, ...rest } = toPatient(patient);
  return worksWith(user).isDesk ? { ...rest, email, nationalId } : rest;
}

/** The papers this person may open. */
export const papersOf = (user) => ({
  hospitalId: user.hospitalId,
  removedAt: null,
  ...(worksWith(user).isDoctor ? {} : { OR: [{ kind: { in: OPEN_PAPERS } }, { addedById: user.id }] }),
});
