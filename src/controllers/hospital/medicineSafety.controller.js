import { addPair, changePair, markMedicines, readSafety } from '../../services/hospital/medicineSafety.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** High-alert medicines, those that can't come late, and pairs to warn about. Every change answers with all the lists. */

export const getSafety = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await readSafety(req.hospital.id)) });
});

/** PUT /pharmacy/safety/high-alert — `{ medicineIds, isHighAlert }` */
export const putHighAlert = asyncHandler(async (req, res) => {
  const lists = await markMedicines(req.hospital.id, 'isHighAlert', req.body || {});
  res.status(200).json({ success: true, message: req.body.isHighAlert ? 'Each dose on the ward is now checked by two people' : 'No longer checked by two people', ...lists });
});

/** PUT /pharmacy/safety/time-critical — `{ medicineIds, isTimeCritical }` */
export const putTimeCritical = asyncHandler(async (req, res) => {
  const lists = await markMedicines(req.hospital.id, 'isTimeCritical', req.body || {});
  res.status(200).json({ success: true, message: req.body.isTimeCritical ? 'On the ward this is now late after half an hour' : 'No longer time-critical', ...lists });
});

/** POST /pharmacy/safety/pairs — `{ first, second, effect }`, or `{ usual: true }` */
export const postPair = asyncHandler(async (req, res) => {
  const lists = await addPair(req.user, req.body || {});
  res.status(201).json({ success: true, message: req.body.usual === true ? 'Usual pairs added' : 'Pair added', ...lists });
});

/** PATCH /pharmacy/safety/pairs/:pairId — `{ first?, second?, effect?, isActive? }` */
export const editPair = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Pair saved', ...(await changePair(req.hospital.id, Number(req.params.pairId), req.body || {})) });
});
