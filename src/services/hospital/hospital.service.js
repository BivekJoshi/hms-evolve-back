import prisma from '../../lib/prisma.js';
import { hospitalPlanSelect, publicHospitalSelect, sessionUserSelect } from '../../lib/selects.js';
import { normalizeEmail } from '../auth/user.service.js';
import { toPlan } from '../platform/plan.service.js';

/**
 * Self-signup: a hospital (PENDING_KYB), its empty KYB dossier and its first
 * ADMIN, in one transaction so there is never a hospital without an admin.
 * The dossier starts with what signup already knows, so nobody types it twice.
 */
export async function registerHospital({ hospitalName, hospitalPhone, adminName, email, hashedPassword }) {
  return prisma.$transaction(async (tx) => {
    const hospital = await tx.hospital.create({
      data: {
        name: hospitalName,
        phone: hospitalPhone,
        kyb: {
          create: {
            legalName: hospitalName,
            authorizedPersonName: adminName,
            email: normalizeEmail(email),
            phone: hospitalPhone,
          },
        },
      },
      select: { id: true },
    });

    return tx.user.create({
      data: {
        name: adminName,
        email: normalizeEmail(email),
        password: hashedPassword,
        role: 'ADMIN',
        hospitalId: hospital.id,
      },
      select: sessionUserSelect,
    });
  });
}

/** What the hospital dashboard shows. Only reachable once the hospital is ACTIVE. */
export async function getHospitalOverview(hospitalId) {
  const [hospital, staffCount] = await Promise.all([
    prisma.hospital.findUnique({
      where: { id: hospitalId },
      select: { ...publicHospitalSelect, ...hospitalPlanSelect },
    }),
    prisma.user.count({ where: { hospitalId } }),
  ]);
  return { hospital: { ...hospital, plan: toPlan(hospital.plan) }, staffCount };
}
