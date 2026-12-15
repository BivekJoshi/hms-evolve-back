import { changePassword, signIn, signUp, updateProfile } from '../../services/auth/auth.service.js';
import { requestPasswordReset, resetPassword } from '../../services/auth/passwordReset.service.js';
import { endSession } from '../../services/auth/session.service.js';
import { toSession } from '../../services/auth/user.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { readEmail } from '../../utils/readBody.js';
import { clearSessionCookie, readSessionId, setSessionCookie } from '../../utils/token.js';

/** POST /api/auth/signup — registers a hospital and signs its first admin in. */
export const signup = asyncHandler(async (req, res) => {
  const { user, session } = await signUp(req.body || {});
  setSessionCookie(res, session);
  res.status(201).json({
    success: true,
    message: `${user.hospital.name} is registered. Complete verification to start using HMS Evolve.`,
    ...toSession(user),
  });
});

/** POST /api/auth/login */
export const login = asyncHandler(async (req, res) => {
  const { user, session } = await signIn(req.body || {});
  setSessionCookie(res, session);
  res.status(200).json({ success: true, message: 'Logged in successfully', ...toSession(user) });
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
