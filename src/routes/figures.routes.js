import { Router } from 'express';
import { getFigures, getFiguresFile, getFiguresPaper } from '../controllers/hospital/figures.controller.js';
import { requirePermission } from '../middleware/auth.js';

/** The hospital's monthly figures. Mounted at /api/hospital/figures, behind its guards. */
const router = Router();

router.use(requirePermission('figures:view'));
router.get('/', getFigures);
router.get('/paper', getFiguresPaper);
router.get('/file', getFiguresFile);

export default router;
