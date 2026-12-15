import { createStaff, listStaff, updateStaff } from '../../services/hospital/staff.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const getStaff = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listStaff(req.hospital.id, req.query)) });
});

export const addStaff = asyncHandler(async (req, res) => {
  const staff = await createStaff(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${staff.name} can now sign in`, staff });
});

export const editStaff = asyncHandler(async (req, res) => {
  const staff = await updateStaff(req.hospital.id, Number(req.params.staffId), req.body || {}, req.userId);
  res.status(200).json({ success: true, message: `${staff.name} updated`, staff });
});
