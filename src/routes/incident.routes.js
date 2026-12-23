import { Router } from 'express';
import * as incident from '../controllers/hospital/incident.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/**
 * Incidents. Mounted at /api/hospital/incidents, behind its guards. Everyone who works here
 * reports; which ones a person may open is decided in incident.service.js.
 */
const router = Router();
router.param('incidentId', idParam);

const manage = requirePermission('incident:manage');
router.get('/options', incident.getOptions);
router.get('/mine', incident.getMine);
router.get('/figures', manage, incident.getFigures);
router.get('/', incident.getIncidents);
router.post('/', incident.postIncident);
router.post('/unnamed', incident.postUnnamed);
router.get('/:incidentId', incident.getIncident);
router.post('/:incidentId/assign', manage, incident.postAssign);
router.post('/:incidentId/findings', incident.postFinding); // whoever was asked to look into it
router.post('/:incidentId/tasks', incident.postTask);
router.post('/:incidentId/close', manage, incident.postClose);
router.post('/:incidentId/reopen', manage, incident.postReopen);

export default router;
