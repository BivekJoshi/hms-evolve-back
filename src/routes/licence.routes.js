import { Router } from 'express';
import { close, getLicenceFile, getLicences, postLicence, renew } from '../controllers/hospital/licence.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';
import { receiveDocument } from '../middleware/upload.js';

/** The licences a verified hospital needs to work. Mounted at /api/hospital/licences, behind its guards. */
const router = Router();
router.param('licenceId', idParam);

router.use(requirePermission('licence:manage'));
router.get('/', getLicences);
router.post('/', receiveDocument, postLicence);
router.post('/:licenceId/renew', receiveDocument, renew);
router.post('/:licenceId/end', close);
router.get('/:licenceId/file', getLicenceFile);

export default router;
