import { listAudit } from '../../services/hospital/audit.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /audit?from=&to=&kind=&userId=&patientId=&search=&page= — who did what, newest first. */
export const getAudit = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listAudit(req.user, req.query)) });
});
