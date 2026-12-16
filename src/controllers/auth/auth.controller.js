import { changePassword, finishSignIn, signIn, signUp, updateProfile } from '../../services/auth/auth.service.js';
import { requestPasswordReset, resetPassword } from '../../services/auth/passwordReset.service.js';
import { endSession, moveSession } from '../../services/auth/session.service.js';
import { toSession } from '../../services/auth/user.service.js';
import { writeSignIn } from '../../services/hospital/audit.service.js';
import { ApiError } from '../../utils/ApiError.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { readEmail } from '../../utils/readBody.js';
import { clearSessionCookie, makeMoveTicket, readMoveTicket, readSessionId, setSessionCookie } from '../../utils/token.js';

/** The browser that asks, for the list of devices on the account page. */
const whereFrom = (req) => ({ ip: req.ip, device: req.get('user-agent') });

/** POST /api/auth/signup — registers a hospital and signs its first admin in. */
export const signup = asyncHandler(async (req, res) => {
  const { user, session } = await signUp(req.body || {}, whereFrom(req));
  setSessionCookie(res, session);
  res.status(201).json({
    success: true,
    message: `${user.hospital.name} is registered. Complete verification to start using HMS Evolve.`,
    ...toSession(user),
  });
});

const letIn = (res, { user, session }) => {
  setSessionCookie(res, session);
  res.status(200).json({ success: true, message: 'Logged in successfully', ...toSession(user) });
};

/** POST /api/auth/login — answers `{ ticket }` and signs nobody in when the account has two-step sign-in. */
export const login = asyncHandler(async (req, res) => {
  const { ticket, ...signedIn } = await signIn(req.body || {}, whereFrom(req));
  if (ticket) return res.status(200).json({ success: true, message: 'Enter the code from your app', ticket });
  letIn(res, signedIn);
});

/** POST /api/auth/login/code — `{ ticket, code }` */
export const loginWithCode = asyncHandler(async (req, res) => letIn(res, await finishSignIn(req.body || {}, whereFrom(req))));

/**
 * POST /api/auth/move — a ticket that takes this sign-in to the person's own address:
 * the hospital's, or for the platform's admins the main one.
 */
export const leaveForAddress = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ticket: makeMoveTicket(req.sessionId) });
});

/** POST /api/auth/arrive — `{ ticket }`, asked at that address. It works once. */
export const arriveAtAddress = asyncHandler(async (req, res) => {
  const sessionId = readMoveTicket(req.body?.ticket);
  const session = sessionId && (await moveSession(sessionId, req.ip));
  if (!session?.user.isActive) throw ApiError.badRequest('That took too long. Sign in again.', { code: 'SIGN_IN_AGAIN' });
  setSessionCookie(res, session);
  res.status(200).json({ success: true, ...toSession(session.user) });
});

/** POST /api/auth/logout — works with an expired session too. */
export const logout = asyncHandler(async (req, res) => {
  const sessionId = readSessionId(req);
  if (sessionId) await endSession(sessionId);
  clearSessionCookie(res);
  res.status(200).json({ success: true, message: 'Logged out successfully' });
});

/** GET /api/auth/check-auth — the signed-in user, their hospital and permissions, as requireAuth loaded them. */
export const checkAuth = (req, res) => {
  res.status(200).json({ success: true, ...toSession({ ...req.user, hospital: req.hospital }) });
};

/** PATCH /api/auth/me */
export const updateMe = asyncHandler(async (req, res) => {
  const user = await updateProfile(req.userId, req.body || {});
  res.status(200).json({ success: true, message: 'Profile updated', ...toSession(user) });
});

/** POST /api/auth/change-password */
export const changeMyPassword = asyncHandler(async (req, res) => {
  await changePassword(req.userId, req.sessionId, req.body || {});
  await writeSignIn({ userId: req.userId, hospital: req.hospital, kind: 'CHANGED', text: 'Changed their own password', ip: req.ip });
  res.status(200).json({ success: true, message: 'Password changed. Your other devices have been signed out.' });
});

/**
 * POST /api/auth/forgot-password — the same answer, equally fast, whether or not
 * the address has an account, so it can't be used to find out who does. The work
 * is therefore not waited for.
 */
export const forgotPassword = asyncHandler(async (req, res) => {
  requestPasswordReset(readEmail(req.body || {})).catch((error) => console.error('Password reset failed:', error));
  res.status(200).json({
    success: true,
    message: 'If that email belongs to an account, a reset link is on its way.',
  });
});

/** POST /api/auth/reset-password */
export const resetMyPassword = asyncHandler(async (req, res) => {
  await resetPassword(req.body || {});
  clearSessionCookie(res);
  res.status(200).json({ success: true, message: 'Password changed. Sign in with your new password.' });
});
