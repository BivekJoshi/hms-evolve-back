import { Router } from 'express';
import {
  changeMyPassword,
  checkAuth,
  forgotPassword,
  login,
  logout,
  resetMyPassword,
  signup,
  updateMe,
} from '../controllers/auth/auth.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { changePasswordLimiter, emailLimiter, loginLimiter, publicFormLimiter } from '../middleware/rateLimit.js';

const router = Router();

router.post('/signup', publicFormLimiter, signup);
router.post('/login', loginLimiter, login);
router.post('/logout', logout);
router.post('/forgot-password', emailLimiter, forgotPassword);
router.post('/reset-password', publicFormLimiter, resetMyPassword);

// Your own account
router.get('/check-auth', requireAuth, checkAuth);
router.patch('/me', requireAuth, updateMe);
router.post('/change-password', requireAuth, changePasswordLimiter, changeMyPassword);

export default router;
