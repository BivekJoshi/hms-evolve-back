import { endOwnSession, endSessions, listSessions } from '../../services/auth/session.service.js';
import { confirmTwoStep, countRecoveryCodes, renewRecoveryCodes, startTwoStep, turnOffTwoStep } from '../../services/auth/twoStep.service.js';
import { writeSignIn } from '../../services/hospital/audit.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** How your own account is protected: where it is signed in, and the second step. */

const write = (req, text) => writeSignIn({ userId: req.userId, hospital: req.hospital, kind: 'CHANGED', text, ip: req.ip });

/** GET /api/auth/security */
export const getSecurity = asyncHandler(async (req, res) => {
  const [sessions, codesLeft] = await Promise.all([listSessions(req.userId, req.sessionId), countRecoveryCodes(req.userId)]);
  res.status(200).json({ success: true, twoStepOn: req.user.twoStepOn, codesLeft, sessions });
});

export const signOutDevice = asyncHandler(async (req, res) => {
  await endOwnSession(req.userId, req.sessionId, req.params.sessionId);
  await write(req, 'Signed out another device of theirs');
  res.status(200).json({ success: true, message: 'That device is signed out' });
});

export const signOutOthers = asyncHandler(async (req, res) => {
  const count = await endSessions(req.userId, req.sessionId);
  if (count) await write(req, 'Signed out their other devices');
  res.status(200).json({ success: true, message: 'Your other devices are signed out' });
});

/** POST /api/auth/two-step — `{ password }`. Answers what the app needs, once. */
export const beginTwoStep = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await startTwoStep(req.userId, req.body || {})) });
});

/** POST /api/auth/two-step/confirm — `{ code }`. Answers the recovery codes, once. */
export const finishTwoStep = asyncHandler(async (req, res) => {
  const codes = await confirmTwoStep(req.userId, req.sessionId, req.body || {});
  await write(req, 'Turned on two-step sign-in');
  res.status(200).json({ success: true, message: 'Two-step sign-in is on', codes });
});

/** POST /api/auth/two-step/codes — `{ password, code }` */
export const newCodes = asyncHandler(async (req, res) => {
  const codes = await renewRecoveryCodes(req.userId, req.body || {});
  await write(req, 'Made new recovery codes');
  res.status(200).json({ success: true, message: 'Your old recovery codes no longer work', codes });
});

/** POST /api/auth/two-step/off — `{ password, code }` */
export const dropTwoStep = asyncHandler(async (req, res) => {
  await turnOffTwoStep(req.userId, req.body || {});
  await write(req, 'Turned off two-step sign-in');
  res.status(200).json({ success: true, message: 'Two-step sign-in is off' });
});
