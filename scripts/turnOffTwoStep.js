import prisma from '../src/lib/prisma.js';
import { clearTwoStep } from '../src/services/auth/twoStep.service.js';

/**
 * npm run two-step:off -- you@example.com: for an admin who lost both their phone and
 * their recovery codes, when there is no other admin to do it on the staff page. Make
 * sure first that it is really them who asks.
 */

const email = process.argv[2]?.trim().toLowerCase();
const account = email && (await prisma.user.findUnique({ where: { email }, select: { id: true, name: true, email: true, twoStepOn: true } }));

if (!email) {
  console.error('Say whose: npm run two-step:off -- you@example.com');
  process.exitCode = 1;
} else if (!account) {
  console.error(`There is no account for ${email}.`);
  process.exitCode = 1;
} else if (!account.twoStepOn) {
  console.log(`${account.name} signs in with a password only. Nothing to turn off.`);
} else {
  await clearTwoStep(account);
  console.log(`${account.name} now signs in with a password only. They can turn it on again on their account page.`);
}
await prisma.$disconnect();
