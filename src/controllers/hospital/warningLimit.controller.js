import { listLimits, readWarnings, saveLimits } from '../../services/hospital/warningLimit.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const getWarnings = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, warnings: await readWarnings(req.user) });
});

export const getLimits = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, limits: await listLimits(req.hospital.id) });
});

/** PUT /limits — `{ WAIT_MINUTES: 45, … }`. One left out is turned off. */
export const putLimits = asyncHandler(async (req, res) => {
  const limits = await saveLimits(req.hospital.id, req.body || {});
  res.status(200).json({ success: true, message: 'Warnings saved', limits });
});
