import { getHospitalOverview } from '../../services/hospital/hospital.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /api/hospital/overview — behind kybGate, so only an ACTIVE hospital gets here. */
export const getOverview = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await getHospitalOverview(req.hospital.id)) });
});
