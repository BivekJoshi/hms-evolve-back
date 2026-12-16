import { Router } from 'express';
import { getHealth } from '../controllers/health.controller.js';
import { getOfferedPlans } from '../controllers/plan.controller.js';
import { getBoard } from '../controllers/hospital/queue.controller.js';
import { askForDemo } from '../controllers/platform/demoRequest.controller.js';
import { boardLimiter, publicFormLimiter } from '../middleware/rateLimit.js';
import authRoutes from './auth.routes.js';
import hospitalRoutes from './hospital.routes.js';
import platformRoutes from './platform.routes.js';

const router = Router();

// Open to anyone
router.get('/health', getHealth);
router.get('/plans', getOfferedPlans);
router.get('/board/:boardCode', boardLimiter, getBoard);
router.post('/demo-requests', publicFormLimiter, askForDemo);

router.use('/auth', authRoutes);
router.use('/hospital', hospitalRoutes);
router.use('/platform', platformRoutes);

export default router;
