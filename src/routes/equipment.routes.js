import { Router } from 'express';
import * as equipment from '../controllers/hospital/equipment.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's machines and instruments. Mounted at /api/hospital/equipment, behind its guards. */
const router = Router();
router.param('equipmentId', idParam);

const manage = requirePermission('equipment:manage');
router.use(requirePermission('equipment:view'));
router.get('/', equipment.getEquipment);
router.post('/', manage, equipment.postEquipment);
router.get('/:equipmentId', equipment.getOne);
router.put('/:equipmentId', manage, equipment.putEquipment);
router.post('/:equipmentId/broken', equipment.reportBroken); // anyone who finds it so
router.post('/:equipmentId/events', manage, equipment.postEvent);

export default router;
