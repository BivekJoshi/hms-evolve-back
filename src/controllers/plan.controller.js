import { listOfferedPlans } from '../services/platform/plan.service.js';
import { asyncHandler } from '../utils/asyncHandler.js';

/** GET /api/plans — the plans on offer. Public, so a pricing page can show them too. */
export const getOfferedPlans = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, plans: await listOfferedPlans() });
});
