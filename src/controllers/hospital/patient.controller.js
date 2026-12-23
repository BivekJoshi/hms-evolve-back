import { listFollowUps } from '../../services/hospital/followUp.service.js';
import { createPatient, getPatient, listPatients, updatePatient } from '../../services/hospital/patient.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /patients?search=&page= — by name, phone or patient number. */
export const getPatients = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listPatients(req.hospital.id, req.query)) });
});

export const getOnePatient = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, patient: await getPatient(req.hospital.id, Number(req.params.patientId)) });
});

/** GET /patients/:id/follow-ups: the doctors who ask less of this patient now, and until which day. */
export const getFollowUps = asyncHandler(async (req, res) => {
  const { id } = await getPatient(req.hospital.id, Number(req.params.patientId));
  res.status(200).json({ success: true, followUps: await listFollowUps(req.hospital.id, id) });
});

export const addPatient = asyncHandler(async (req, res) => {
  const patient = await createPatient(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${patient.name} registered as patient ${patient.patientNo}`, patient });
});

export const editPatient = asyncHandler(async (req, res) => {
  const patient = await updatePatient(req.hospital.id, Number(req.params.patientId), req.body || {});
  res.status(200).json({ success: true, message: `${patient.name} updated`, patient });
});
