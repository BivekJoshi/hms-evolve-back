import { env } from '../../config/env.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { hashPassword, passwordMatches } from '../../utils/password.js';
import { assertPasswordRules } from '../../utils/passwordRules.js';
import { readEmail, readText } from '../../utils/readBody.js';
import { makeTicket, readTicket } from '../../utils/token.js';
import { writeSignIn } from '../hospital/audit.service.js';
import { hasHospital, registerHospital } from '../hospital/hospital.service.js';
import { sendPasswordChangedEmail } from './auth.emails.js';
import { startSession } from './session.service.js';
import { spendCode, wrongCode } from './twoStep.service.js';
import { findUserByEmail, findUserById, updateUser } from './user.service.js';

/** Signing up, signing in, and a person's own account. Password resets are in passwordReset.service.js. */

/**
 * Register a hospital (PENDING_KYB) and its first admin, signed in. Staff
 * accounts are not self-service; a hospital admin will add them.
 */
export async function signUp(body, from) {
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
  return { user, session: await startSession(user.id, from) };
}

const signInOf = ({ id, hospital }) => ({ userId: id, hospital });

async function assertActive(account, ip) {
  if (account.isActive) return;
  await writeSignIn({ ...signInOf(account), kind: 'SIGN_IN_FAILED', text: 'Tried to sign in to a deactivated account', ip });
  throw ApiError.forbidden('This account has been deactivated', { code: 'ACCOUNT_DISABLED' });
}

async function letIn(account, from, text) {
  const user = await updateUser(account.id, { lastLogin: new Date() });
  await writeSignIn({ ...signInOf(account), kind: 'SIGNED_IN', text, ip: from.ip });
  return { user, session: await startSession(user.id, from) };
}

/**
 * Check the password. `from` is the browser that asks: `{ ip, device }`. Answers
 * `{ user, session }`, or `{ ticket }` when a code is needed as well (finishSignIn).
 */
export async function signIn(body, from) {
  const { email, password } = body;
  if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
    throw ApiError.badRequest('Email and password are required');
  }

  const account = await findUserByEmail(email.trim().toLowerCase());
  if (!(await passwordMatches(password, account?.password))) {
    // Not waited for: an answer that takes longer would tell that the account exists.
    if (account) writeSignIn({ ...signInOf(account), kind: 'SIGN_IN_FAILED', text: 'Wrong password', ip: from.ip });
    throw ApiError.unauthorized('Invalid email or password', { code: 'INVALID_CREDENTIALS' });
  }
  await assertActive(account, from.ip);
  return account.twoStepOn ? { ticket: makeTicket(account) } : letIn(account, from, 'Signed in');
}

/** The second step: the ticket the password gave, and a code from the app or a recovery code. */
export async function finishSignIn(body, from) {
  const ticket = readTicket(body.ticket);
  const account = ticket && (await findUserById(ticket.userId));
  if (!account?.twoStepOn || !ticket.isFor(account)) {
    throw ApiError.badRequest('That took too long. Enter your password again.', { code: 'SIGN_IN_AGAIN' });
  }
  await assertActive(account, from.ip);

  const used = await spendCode(account, body.code);
  if (!used) {
    await writeSignIn({ ...signInOf(account), kind: 'SIGN_IN_FAILED', text: 'Right password, wrong code', ip: from.ip });
    throw wrongCode();
  }
  return letIn(account, from, used === 'RECOVERY' ? 'Signed in with a recovery code' : 'Signed in');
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
