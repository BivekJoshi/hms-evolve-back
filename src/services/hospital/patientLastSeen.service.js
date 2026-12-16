import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { betweenDays, localDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { worksWith } from './patientAccess.service.js';

/**
 * When a patient was last here, in which department and with which doctor: the
 * latest visit they came to, or stay in a bed. A stay counts until they went home,
 * and its department is the doctor's.
 */

/** Visits they came to. */
export const CAME = ['CHECKED_IN', 'COMPLETED'];

/** The stays that count for this person: nurses only see who is in a bed now (staysOf). */
export const staysSeenBy = (user) => {
  const { isDesk, isDoctor } = worksWith(user);
  return isDesk || isDoctor ? ['ADMITTED', 'DISCHARGED'] : ['ADMITTED'];
};

/** One row for each of these patients who was ever here. `patientIds` are ones this person may open. */
const lastSeen = (user, patientIds) => Prisma.sql`
  SELECT DISTINCT ON (patient_id) patient_id, seen_at, is_here, doctor_id, department_id FROM (
    SELECT patient_id, starts_at AS seen_at, false AS is_here, doctor_id, department_id FROM appointments
    WHERE hospital_id = ${user.hospitalId} AND patient_id = ANY(${patientIds}::int[]) AND status::text = ANY(${CAME})
    UNION ALL
    SELECT a.patient_id, COALESCE(a.discharged_at, LOCALTIMESTAMP), a.status = 'ADMITTED', a.doctor_id, p.department_id
    FROM admissions a LEFT JOIN doctor_profiles p ON p.user_id = a.doctor_id
    WHERE a.hospital_id = ${user.hospitalId} AND a.patient_id = ANY(${patientIds}::int[]) AND a.status::text = ANY(${staysSeenBy(user)})
  ) here
  ORDER BY patient_id, is_here DESC, seen_at DESC`;

/** For the rows of a list: each patient's `{ at, isHere, doctor, department }`, or nothing if they were never here. */
export async function readLastSeen(user, patientIds) {
  if (!patientIds.length) return new Map();
  const rows = await prisma.$queryRaw`
    SELECT s.patient_id, s.seen_at, s.is_here, u.name AS doctor, d.name AS department
    FROM (${lastSeen(user, patientIds)}) s JOIN users u ON u.id = s.doctor_id LEFT JOIN departments d ON d.id = s.department_id`;
  return new Map(rows.map((row) => [row.patient_id, { at: row.seen_at, isHere: row.is_here, doctor: row.doctor, department: row.department }]));
}

/**
 * One page of the ids of those patients whose last time here fits, the latest
 * first. `from` and `to` are days, either may be missing. `firstId` leads the list.
 */
export async function pageByLastSeen(user, patientIds, { from, to, doctorId, departmentId }, query, firstId = 0) {
  const { gte, lt } = betweenDays(from ?? '1900-01-01', to ?? localDay());
  const found = Prisma.sql`FROM (${lastSeen(user, patientIds)}) s
    WHERE seen_at >= ${gte} AND seen_at < ${lt}
    ${doctorId ? Prisma.sql`AND doctor_id = ${doctorId}` : Prisma.empty}
    ${departmentId ? Prisma.sql`AND department_id = ${departmentId}` : Prisma.empty}`;
  return paginate(query, {
    count: async () => (await prisma.$queryRaw`SELECT COUNT(*)::int AS total ${found}`)[0].total,
    find: async ({ skip, take }) =>
      (await prisma.$queryRaw`SELECT patient_id ${found} ORDER BY patient_id = ${firstId} DESC, is_here DESC, seen_at DESC, patient_id DESC OFFSET ${skip} LIMIT ${take}`).map(
        (row) => row.patient_id,
      ),
  });
}
