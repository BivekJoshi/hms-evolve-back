import { createStaff, listStaff, updateStaff } from '../../services/hospital/staff.service.js';
import { readAccess, signOutStaff, turnOffStaffTwoStep } from '../../services/hospital/staffAccess.service.js';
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

export const getStaffAccess = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, access: await readAccess(req.hospital.id, Number(req.params.staffId)) });
});

export const signStaffOut = asyncHandler(async (req, res) => {
  const { id, name } = await signOutStaff(req.user, Number(req.params.staffId));
  res.status(200).json({ success: true, message: `${name} is signed out everywhere`, staff: { id, name } });
});

export const dropStaffTwoStep = asyncHandler(async (req, res) => {
  const { id, name } = await turnOffStaffTwoStep(req.user, Number(req.params.staffId));
  res.status(200).json({ success: true, message: `${name} now signs in with a password only`, staff: { id, name } });
});
