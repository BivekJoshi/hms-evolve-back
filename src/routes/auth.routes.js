import { Router } from 'express';
import { checkAuth, login, logout, signup } from '../controllers/auth/auth.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimit.js';

const router = Router();

router.post('/signup', authLimiter, signup);
router.post('/login', authLimiter, login);
router.post('/logout', logout);
router.get('/check-auth', requireAuth, checkAuth);

export default router;
