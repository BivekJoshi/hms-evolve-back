import { createMedicine, getMedicine, listMedicines, updateMedicine } from '../../services/hospital/medicine.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

const medicineId = (req) => Number(req.params.medicineId);

/** GET /pharmacy/medicines?search=&active=true&page= */
export const getMedicines = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listMedicines(req.hospital.id, req.query)) });
});

export const getOneMedicine = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, medicine: await getMedicine(req.hospital.id, medicineId(req)) });
});

export const addMedicine = asyncHandler(async (req, res) => {
  const medicine = await createMedicine(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${medicine.name} added`, medicine });
});

export const editMedicine = asyncHandler(async (req, res) => {
  const medicine = await updateMedicine(req.hospital.id, medicineId(req), req.body || {});
  res.status(200).json({ success: true, message: `${medicine.name} saved`, medicine });
});
