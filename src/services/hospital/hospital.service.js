import { ACCOUNTS } from '../../config/accounts.js';
import prisma from '../../lib/prisma.js';
import { hospitalPlanSelect, publicHospitalSelect, sessionUserSelect } from '../../lib/selects.js';
import { slugsFor } from '../../utils/siteAddress.js';
import { toPlan } from '../platform/plan.service.js';

export const hasHospital = async () => (await prisma.hospital.count({ take: 1 })) > 0;

async function findFreeSlug(tx, name) {
  for (const slug of slugsFor(name)) {
    if (!(await tx.hospital.findUnique({ where: { slug }, select: { id: true } }))) return slug;
  }
  return null; // never: there is always a next number
}

/**
 * Self-signup: a hospital (PENDING_KYB), its empty KYB dossier, the accounts its
 * books start with and its first ADMIN, in one transaction so there is never a
 * hospital without an admin.
 * The dossier starts with what signup already knows, so nobody types it twice.
 */
async function createHospital({ hospitalName, hospitalPhone, adminName, email, hashedPassword }) {
  return prisma.$transaction(async (tx) => {
    const hospital = await tx.hospital.create({
      data: {
        name: hospitalName,
        slug: await findFreeSlug(tx, hospitalName),
        phone: hospitalPhone,
        accounts: { create: ACCOUNTS },
        kyb: {
          create: {
            legalName: hospitalName,
            authorizedPersonName: adminName,
            email,
            phone: hospitalPhone,
          },
        },
      },
      select: { id: true },
    });

    return tx.user.create({
      data: {
        name: adminName,
        email,
        password: hashedPassword,
        role: 'ADMIN',
        hospitalId: hospital.id,
      },
      select: sessionUserSelect,
    });
  });
}

export const isSlugTaken = (error) => error.code === 'P2002' && String(error.meta?.target).includes('slug');

/** Two hospitals of the same name registering at once may pick the same address: the second picks again. */
export async function registerHospital(values, tries = 3) {
  try {
    return await createHospital(values);
  } catch (error) {
    if (tries > 1 && isSlugTaken(error)) return registerHospital(values, tries - 1);
    throw error;
  }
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
