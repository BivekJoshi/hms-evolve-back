import crypto from 'node:crypto';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { hashPassword } from '../../utils/password.js';
import { assertPasswordRules } from '../../utils/passwordRules.js';
import { sendPasswordChangedEmail, sendPasswordResetEmail } from './auth.emails.js';
import { findUserByEmail } from './user.service.js';

/** Forgotten passwords: a link by email, good for an hour and for one use. */

export const RESET_LINK_MINUTES = 60;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

/** Email a reset link if the address belongs to an active account. Says nothing either way. */
export async function requestPasswordReset(email) {
  const user = await findUserByEmail(email);
  if (!user?.isActive) return;

  const token = crypto.randomBytes(32).toString('base64url');
  const link = {
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + RESET_LINK_MINUTES * 60 * 1000),
    createdAt: new Date(),
  };
  // One link per user: asking again replaces the last one.
  await prisma.passwordResetToken.upsert({
    where: { userId: user.id },
    update: link,
    create: { userId: user.id, ...link },
  });
  await sendPasswordResetEmail(user, token, RESET_LINK_MINUTES);
}

/** Set a new password from an emailed link, and end every sign-in the account has. */
export async function resetPassword({ token, password }) {
  assertPasswordRules(password, 'The new password');

  const invalid = () =>
    ApiError.badRequest('This reset link is no longer valid. Ask for a new one.', { code: 'RESET_LINK_INVALID' });
  if (typeof token !== 'string' || !token) throw invalid();

  const tokenHash = hashToken(token);
  const link = await prisma.passwordResetToken.findUnique({ where: { tokenHash }, include: { user: true } });
  if (!link || !link.user.isActive) throw invalid();

  const hashedPassword = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    // Deleting is what spends the link. Of two requests at once, only one finds it here.
    const spent = await tx.passwordResetToken.deleteMany({ where: { tokenHash, expiresAt: { gt: new Date() } } });
    if (spent.count !== 1) throw invalid();
    await tx.user.update({ where: { id: link.userId }, data: { password: hashedPassword } });
    await tx.session.deleteMany({ where: { userId: link.userId } });
  });
  sendPasswordChangedEmail(link.user);
}
