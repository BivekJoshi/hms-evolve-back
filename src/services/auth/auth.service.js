import { env } from '../../config/env.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { hashPassword, passwordMatches } from '../../utils/password.js';
import { assertPasswordRules } from '../../utils/passwordRules.js';
import { readEmail, readText } from '../../utils/readBody.js';
import { hasHospital, registerHospital } from '../hospital/hospital.service.js';
import { sendPasswordChangedEmail } from './auth.emails.js';
import { startSession } from './session.service.js';
import { findUserByEmail, updateUser } from './user.service.js';

/** Signing up, signing in, and a person's own account. Password resets are in passwordReset.service.js. */

/**
 * Register a hospital (PENDING_KYB) and its first admin, signed in. Staff
 * accounts are not self-service; a hospital admin will add them.
 */
export async function signUp(body) {
  const hospitalName = readText(body, 'hospitalName', 'Hospital name', { maxLength: 255, required: true });
  const hospitalPhone = readText(body, 'hospitalPhone', 'Phone number', { maxLength: 50 });
  const adminName = readText(body, 'name', 'Full name', { maxLength: 255, required: true });
  const email = readEmail(body);
  assertPasswordRules(body.password);

  if (env.singleHospital && (await hasHospital())) {
    throw ApiError.forbidden('This server belongs to a hospital that is already registered. Ask its admin for an account.', { code: 'SIGNUP_CLOSED' });
  }
  if (await findUserByEmail(email)) throw ApiError.conflict('An account with this email already exists');

  const user = await registerHospital({
    hospitalName,
    hospitalPhone,
    adminName,
    email,
    hashedPassword: await hashPassword(body.password),
  });
  return { user, session: await startSession(user.id) };
}

export async function signIn(body) {
  const { email, password } = body;
  if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
    throw ApiError.badRequest('Email and password are required');
  }

  const account = await findUserByEmail(email.trim().toLowerCase());
  if (!(await passwordMatches(password, account?.password))) {
    throw ApiError.unauthorized('Invalid email or password', { code: 'INVALID_CREDENTIALS' });
  }
  if (!account.isActive) {
    throw ApiError.forbidden('This account has been deactivated', { code: 'ACCOUNT_DISABLED' });
  }

  const user = await updateUser(account.id, { lastLogin: new Date() });
  return { user, session: await startSession(user.id) };
}

/** Your own name and phone. Email and role are an admin's to change. */
export function updateProfile(userId, body) {
  return updateUser(userId, {
    name: readText(body, 'name', 'Full name', { maxLength: 255, required: true }),
    phone: readText(body, 'phone', 'Phone number', { maxLength: 50 }),
  });
}

/** Change your own password. Every other sign-in ends; this one carries on. */
export async function changePassword(userId, sessionId, { currentPassword, newPassword }) {
  if (typeof currentPassword !== 'string' || !currentPassword) {
    throw ApiError.badRequest('Enter your current password');
  }
  assertPasswordRules(newPassword, 'The new password');
  if (newPassword === currentPassword) {
    throw ApiError.badRequest('The new password must be different from your current one');
  }

  const account = await prisma.user.findUnique({ where: { id: userId } });
  if (!(await passwordMatches(currentPassword, account?.password))) {
    throw ApiError.badRequest('Current password is incorrect', { code: 'WRONG_PASSWORD' });
  }

  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { password: await hashPassword(newPassword) } }),
    prisma.session.deleteMany({ where: { userId, id: { not: sessionId } } }),
    // A reset link already in an inbox must not undo this change.
    prisma.passwordResetToken.deleteMany({ where: { userId } }),
  ]);
  sendPasswordChangedEmail(account);
}
