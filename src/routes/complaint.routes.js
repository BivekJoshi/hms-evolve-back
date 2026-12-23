import { Router } from 'express';
import * as complaint from '../controllers/hospital/incident.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** What patients and families say. Mounted at /api/hospital/complaints, behind its guards. */
const router = Router();
router.param('complaintId', idParam);

router.use(requirePermission('complaint:take'));
router.get('/', complaint.getComplaints);
router.get('/options', complaint.getComplaintOptions);
router.post('/', complaint.postComplaint);
router.get('/:complaintId', complaint.getComplaint);
router.post('/:complaintId/entries', requirePermission('complaint:answer'), complaint.postEntry);

export default router;
