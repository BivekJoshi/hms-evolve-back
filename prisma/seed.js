import { PrismaClient } from '@prisma/client';
import { env } from '../src/config/env.js';
import { hashPassword } from '../src/utils/password.js';
import { assertPasswordRules } from '../src/utils/passwordRules.js';

/**
 * Creates the first user: the platform super admin from SEED_SUPERADMIN_* in .env.
 * Safe to run again: an existing account keeps its password and only has its
 * name and role brought back in line.
 */
const prisma = new PrismaClient();

async function main() {
  const { superAdminEmail, superAdminPassword, superAdminName } = env.seed;
  if (!superAdminEmail || !superAdminPassword) {
    throw new Error('Set SEED_SUPERADMIN_EMAIL and SEED_SUPERADMIN_PASSWORD in .env first.');
  }
  assertPasswordRules(superAdminPassword, 'SEED_SUPERADMIN_PASSWORD');

  const email = superAdminEmail.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });

  if (existing) {
    await prisma.user.update({
      where: { email },
      data: { name: superAdminName, role: 'SUPER_ADMIN', hospitalId: null, isActive: true },
    });
    console.log(`Super admin ${email} already exists. Name and role updated; password unchanged.`);
    return;
  }

  await prisma.user.create({
    data: {
      name: superAdminName,
      email,
      password: await hashPassword(superAdminPassword),
      role: 'SUPER_ADMIN',
    },
  });
  console.log(`Super admin ${email} created.`);
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
