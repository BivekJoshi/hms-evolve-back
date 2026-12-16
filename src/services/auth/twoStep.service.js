import crypto from 'node:crypto';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { passwordMatches } from '../../utils/password.js';
import { keyedHash, seal, unseal } from '../../utils/secretBox.js';
import { newSecret, stepOfCode } from '../../utils/totp.js';
import { sendTwoStepEmail } from './auth.emails.js';

/**
 * Two-step sign-in: after the password, a code from an app on the person's phone.
 * Everyone decides it for their own account. Someone who loses the phone uses a
 * recovery code, or has an admin turn it off (services/hospital/staffAccess.service.js).
 */

const ISSUER = 'HMS Evolve';
const RECOVERY_CODES = 10;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // without those easily mistaken for another

export const wrongCode = () => ApiError.badRequest('That code is wrong, or was used already. Wait for the next one and try again.', { code: 'WRONG_CODE' });

const findAccount = (id) => prisma.user.findUnique({ where: { id } });

async function assertPassword(account, password) {
  if (typeof password !== 'string' || !password) throw ApiError.badRequest('Enter your password');
  if (!(await passwordMatches(password, account.password))) throw ApiError.badRequest('That password is incorrect', { code: 'WRONG_PASSWORD' });
}

/** "ABCDE-23456". */
function newRecoveryCode() {
  const letters = Array.from({ length: 10 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
  return `${letters.slice(0, 5)}-${letters.slice(5)}`;
}

/** What was typed, the way it is compared: no spaces or dashes, in capitals. */
const plain = (code) => String(code ?? '').replace(/[\s-]/g, '').toUpperCase();

/** New recovery codes in place of the old ones. Nobody sees them again after this. */
async function replaceCodes(tx, userId) {
  const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
  await tx.recoveryCode.deleteMany({ where: { userId } });
  await tx.recoveryCode.createMany({ data: codes.map((code) => ({ userId, codeHash: keyedHash(plain(code)) })) });
  return codes;
}

/**
 * Check the second step: 'APP' for a code from the app, 'RECOVERY' for a recovery
 * code, null for a wrong one. Writing it down is what uses a code up, so of two
 * requests at once with the same code only one gets in.
 */
export async function spendCode(account, typed) {
  const code = plain(typed);
  if (!/^\d{6}$/.test(code)) {
    const spent = await prisma.recoveryCode.deleteMany({ where: { userId: account.id, codeHash: keyedHash(code) } });
    return spent.count ? 'RECOVERY' : null;
  }
  const secret = unseal(account.twoStepSecret);
  if (!secret) {
    throw ApiError.conflict("Your codes can't be checked any more, because a setting of the server changed. Ask your admin to turn two-step sign-in off for you.", { code: 'TWO_STEP_UNREADABLE' });
  }
  const step = stepOfCode(secret, code);
  if (step === null) return null;
  const spent = await prisma.user.updateMany({
    where: { id: account.id, twoStepOn: true, OR: [{ twoStepUsed: null }, { twoStepUsed: { lt: step } }] },
    data: { twoStepUsed: step },
  });
  return spent.count ? 'APP' : null;
}

/** First step of turning it on: a secret for the app, as text and as the address its QR code holds. Nothing changes until it is confirmed. */
export async function startTwoStep(userId, { password }) {
  const account = await findAccount(userId);
  await assertPassword(account, password);
  const secret = newSecret();
  const kept = await prisma.user.updateMany({ where: { id: userId, twoStepOn: false }, data: { twoStepSecret: seal(secret), twoStepUsed: null } });
  if (!kept.count) throw ApiError.conflict('Two-step sign-in is already on');
  const label = encodeURIComponent(`${ISSUER}:${account.email}`);
  return { secret, address: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}` };
}

/** Turn it on once the app shows the right code. Other devices are signed out. Answers the recovery codes, this once. */
export async function confirmTwoStep(userId, sessionId, { code }) {
  const account = await findAccount(userId);
  if (account.twoStepOn) throw ApiError.conflict('Two-step sign-in is already on');
  const secret = account.twoStepSecret && unseal(account.twoStepSecret);
  if (!secret) throw ApiError.badRequest('Start again: there is no code to check yet');
  const step = stepOfCode(secret, plain(code));
  if (step === null) throw wrongCode();

  const codes = await prisma.$transaction(async (tx) => {
    // Only the secret this code was for: in another tab they may have begun again.
    const turned = await tx.user.updateMany({ where: { id: userId, twoStepOn: false, twoStepSecret: account.twoStepSecret }, data: { twoStepOn: true, twoStepUsed: step } });
    if (!turned.count) throw ApiError.conflict('This was started again in another window. Finish it there.');
    await tx.session.deleteMany({ where: { userId, id: { not: sessionId } } });
    return replaceCodes(tx, userId);
  });
  sendTwoStepEmail(account, true);
  return codes;
}

/** Both the password and a code: a computer left signed in must not be enough. */
async function assertBoth(userId, { password, code }) {
  const account = await findAccount(userId);
  if (!account.twoStepOn) throw ApiError.conflict('Two-step sign-in is off');
  await assertPassword(account, password);
  if (!(await spendCode(account, code))) throw wrongCode();
  return account;
}

export async function renewRecoveryCodes(userId, body) {
  await assertBoth(userId, body);
  return prisma.$transaction((tx) => replaceCodes(tx, userId));
}

/** Forget the app and the recovery codes of an account. */
export async function clearTwoStep(account) {
  await prisma.$transaction([
    prisma.user.update({ where: { id: account.id }, data: { twoStepOn: false, twoStepSecret: null, twoStepUsed: null } }),
    prisma.recoveryCode.deleteMany({ where: { userId: account.id } }),
  ]);
  sendTwoStepEmail(account, false);
}

export async function turnOffTwoStep(userId, body) {
  await clearTwoStep(await assertBoth(userId, body));
}

export const countRecoveryCodes = (userId) => prisma.recoveryCode.count({ where: { userId } });
