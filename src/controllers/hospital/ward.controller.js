import { addBeds, createWard, listWards, updateBed, updateWard } from '../../services/hospital/ward.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Every change answers with all wards, so the screen needs no second request. */

export const getWards = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, wards: await listWards(req.user) });
});

/** POST /wards — `{ name, dailyPrice, deposit, bedCount }` */
export const addWard = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Ward added', wards: await createWard(req.user, req.body || {}) });
});

export const editWard = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Ward updated', wards: await updateWard(req.user, Number(req.params.wardId), req.body || {}) });
});

export const addWardBeds = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Beds added', wards: await addBeds(req.user, Number(req.params.wardId), req.body || {}) });
});

export const editBed = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Bed updated', wards: await updateBed(req.user, Number(req.params.bedId), req.body || {}) });
});
