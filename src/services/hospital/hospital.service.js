import { ACCOUNTS } from '../../config/accounts.js';
import { MEAL_TIMES } from '../../config/meals.js';
import prisma from '../../lib/prisma.js';
import { hospitalPlanSelect, publicHospitalSelect, sessionUserSelect } from '../../lib/selects.js';
import { slugsFor } from '../../utils/siteAddress.js';
import { toPlan } from '../platform/plan.service.js';
import { firstHome } from './sitePage.service.js';

export const hasHospital = async () => (await prisma.hospital.count({ take: 1 })) > 0;

async function findFreeSlug(tx, name) {
  for (const slug of slugsFor(name)) {
    if (!(await tx.hospital.findUnique({ where: { slug }, select: { id: true } }))) return slug;
  }
  return null; // never: there is always a next number
}

/**
 * Self-signup: a hospital (PENDING_KYB), its empty KYB dossier, the accounts its
 * books start with, the front page of its web page and its first ADMIN, in one
 * transaction so there is never a hospital without an admin.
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
        mealTimes: { create: MEAL_TIMES },
        sitePages: { create: firstHome() },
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

const inUse = { where: { isActive: true } };
const setupCounts = { departments: inUse, services: inUse, labTests: inUse, imagingStudies: inUse, medicines: inUse };

/**
 * What the hospital dashboard shows. Only reachable once the hospital is ACTIVE.
 * `setup` is what a hospital puts in before its first patients, in the order that makes
 * sense, each with whether there is any of it yet. Not every hospital needs all of it.
 */
export async function getHospitalOverview(hospitalId) {
  const [{ _count: count, website, ...hospital }, staffCount, doctorsWithHours, beds] = await Promise.all([
    prisma.hospital.findUnique({
      where: { id: hospitalId },
      select: { ...publicHospitalSelect, ...hospitalPlanSelect, website: { select: { hospitalId: true } }, _count: { select: setupCounts } },
    }),
    prisma.user.count({ where: { hospitalId } }),
    prisma.doctorHours.count({ where: { doctor: { user: { hospitalId, isActive: true } } }, take: 1 }),
    prisma.bed.count({ where: { isActive: true, ward: { hospitalId, isActive: true } }, take: 1 }),
  ]);
  const done = {
    DEPARTMENTS: count.departments > 0,
    STAFF: staffCount > 1,
    DOCTORS: doctorsWithHours > 0,
    PRICES: count.services > 0,
    WARDS: beds > 0,
    LAB: count.labTests > 0,
    IMAGING: count.imagingStudies > 0,
    MEDICINES: count.medicines > 0,
    LOGO: Boolean(hospital.logoAt),
    WEBSITE: Boolean(website),
  };
  return {
    hospital: { ...hospital, plan: toPlan(hospital.plan) },
    staffCount,
    setup: Object.entries(done).map(([key, isDone]) => ({ key, isDone })),
  };
}
