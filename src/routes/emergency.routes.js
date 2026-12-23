import { Router } from 'express';
import * as emergency from '../controllers/hospital/emergency.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** The emergency department. Mounted at /api/hospital/emergency, behind a verified hospital's guards. */
const router = Router();
router.param('emergencyId', idParam);

const arrive = requirePermission('emergency:arrive');
const pay = requirePermission('bill:create');
router.use(requirePermission('emergency:view'));

router.get('/', emergency.getBoard);
router.get('/ended', emergency.getEnded);
router.get('/owing', requirePermission('bill:view'), emergency.getOwing);
router.get('/patients', arrive, emergency.getPatients);
router.get('/setup', emergency.getSetup);
router.put('/setup', requirePermission('emergency:setup'), emergency.putSetup);

router.post('/', arrive, emergency.postArrival);
router.get('/:emergencyId', emergency.getOne);
router.patch('/:emergencyId', arrive, emergency.patchArrival);
router.post('/:emergencyId/identify', arrive, emergency.postIdentity);
router.post('/:emergencyId/triage', requirePermission('vitals:record'), emergency.postTriage);
router.post('/:emergencyId/take', requirePermission('consultation:write'), emergency.postTake);
router.post('/:emergencyId/end', arrive, emergency.postEnd); // only "left without being seen" for those who are no doctor
router.post('/:emergencyId/take-back', arrive, emergency.postTakeBack);

// Paid after treatment, here and nowhere else
router.post('/:emergencyId/bill', pay, emergency.postBill);
router.post('/:emergencyId/put-on-stay', pay, requirePermission('admission:charge'), emergency.postOnStay);

export default router;
