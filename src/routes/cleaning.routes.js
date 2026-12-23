import { Router } from 'express';
import * as cleaning from '../controllers/hospital/cleaning.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's housekeeping. Mounted at /api/hospital/cleaning, behind its guards. */
const router = Router();
router.param('cleaningId', idParam);

router.use(requirePermission('cleaning:ask'));
router.get('/', cleaning.getCleaning);
router.get('/places', cleaning.getPlaces);
router.post('/', cleaning.postCleaning); // anyone who sees a spill

const work = requirePermission('cleaning:work');
router.post('/:cleaningId/start', work, cleaning.start);
router.post('/:cleaningId/done', work, cleaning.finish);
router.post('/:cleaningId/cancel', work, cleaning.drop);

export default router;
