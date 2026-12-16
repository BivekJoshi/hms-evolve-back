import { Router } from 'express';
import {
  arriveAtAddress,
  changeMyPassword,
  checkAuth,
  forgotPassword,
  leaveForAddress,
  login,
  loginWithCode,
  logout,
  resetMyPassword,
  signup,
  updateMe,
} from '../controllers/auth/auth.controller.js';
import { beginTwoStep, dropTwoStep, finishTwoStep, getSecurity, newCodes, signOutDevice, signOutOthers } from '../controllers/auth/security.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { arriveLimiter, codeLimiter, emailLimiter, loginLimiter, ownAccountLimiter, publicFormLimiter } from '../middleware/rateLimit.js';

const router = Router();

router.post('/signup', publicFormLimiter, signup);
router.post('/login', loginLimiter, login);
router.post('/login/code', codeLimiter, loginWithCode);
router.post('/move', requireAuth, leaveForAddress);
router.post('/arrive', arriveLimiter, arriveAtAddress);
router.post('/logout', logout);
router.post('/forgot-password', emailLimiter, forgotPassword);
router.post('/reset-password', publicFormLimiter, resetMyPassword);

// Your own account
router.get('/check-auth', requireAuth, checkAuth);
router.patch('/me', requireAuth, updateMe);
router.post('/change-password', requireAuth, ownAccountLimiter, changeMyPassword);

// Where you are signed in, and the second step
router.get('/security', requireAuth, getSecurity);
router.delete('/sessions', requireAuth, signOutOthers);
router.delete('/sessions/:sessionId', requireAuth, signOutDevice);
router.post('/two-step', requireAuth, ownAccountLimiter, beginTwoStep);
router.post('/two-step/confirm', requireAuth, ownAccountLimiter, finishTwoStep);
router.post('/two-step/codes', requireAuth, ownAccountLimiter, newCodes);
router.post('/two-step/off', requireAuth, ownAccountLimiter, dropTwoStep);

export default router;
