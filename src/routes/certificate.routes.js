import { Router } from 'express';
import { dropFromList, getCertificate, getCertificates, getCheck } from '../controllers/hospital/maternity.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** Certificates as a list. Mounted at /api/hospital/certificates, behind its guards; they are written in a patient's record (record.routes.js). */
const router = Router();
router.param('certificateId', idParam);

router.use(requirePermission('record:view'));
router.get('/', getCertificates);
router.get('/check/:certificateCode', getCheck);
router.get('/:certificateId', getCertificate);
router.post('/:certificateId/cancel', requirePermission('consultation:write'), dropFromList);

export default router;
