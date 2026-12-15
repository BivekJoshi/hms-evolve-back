import { Router } from 'express';
import { getHealth } from '../controllers/health.controller.js';
import { getOfferedPlans } from '../controllers/plan.controller.js';
import authRoutes from './auth.routes.js';
import hospitalRoutes from './hospital.routes.js';
import platformRoutes from './platform.routes.js';

const router = Router();

router.use('/auth', authRoutes);


router.get('/health', getHealth);
router.get('/plans', getOfferedPlans);
router.use('/hospital', hospitalRoutes);
router.use('/platform', platformRoutes);

export default router;
