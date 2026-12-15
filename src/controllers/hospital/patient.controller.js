import { createPatient, getPatient, listPatients, updatePatient } from '../../services/hospital/patient.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /patients?search=&page= — by name, phone or patient number. */
export const getPatients = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listPatients(req.hospital.id, req.query)) });
});

export const getOnePatient = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, patient: await getPatient(req.hospital.id, Number(req.params.patientId)) });
});

export const addPatient = asyncHandler(async (req, res) => {
  const patient = await createPatient(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${patient.name} registered as patient ${patient.patientNo}`, patient });
});

export const editPatient = asyncHandler(async (req, res) => {
  const patient = await updatePatient(req.hospital.id, Number(req.params.patientId), req.body || {});
  res.status(200).json({ success: true, message: `${patient.name} updated`, patient });
});
