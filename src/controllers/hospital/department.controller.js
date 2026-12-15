import { createDepartment, listDepartments, updateDepartment } from '../../services/hospital/department.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const getDepartments = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, departments: await listDepartments(req.hospital.id) });
});

export const addDepartment = asyncHandler(async (req, res) => {
  const department = await createDepartment(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${department.name} added`, department });
});

export const editDepartment = asyncHandler(async (req, res) => {
  const department = await updateDepartment(req.hospital.id, Number(req.params.departmentId), req.body || {});
  res.status(200).json({ success: true, message: `${department.name} updated`, department });
});
