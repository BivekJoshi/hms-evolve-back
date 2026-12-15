import { sendPrivateFile } from '../../lib/documentFile.js';
import { createInsurer, listInsurers, switchInsurer, updateInsurer } from '../../services/hospital/insurer.service.js';
import { addInsurance, findCard, openInsurance, removeInsurance, saveCard, updateInsurance } from '../../services/hospital/patientInsurance.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

// The hospital's insurers, set up by the admin

export const getInsurers = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, insurers: await listInsurers(req.hospital.id) });
});

/** POST /insurers — `{ name, kind, claimedBy, patientPercent, phone, note }` */
export const addInsurer = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Insurer added', insurer: await createInsurer(req.hospital.id, req.body || {}) });
});

export const editInsurer = asyncHandler(async (req, res) => {
  const insurer = await updateInsurer(req.hospital.id, Number(req.params.insurerId), req.body || {});
  res.status(200).json({ success: true, message: 'Insurer updated', insurer });
});

/** PATCH /insurers/:id — `{ isActive }` */
export const turnInsurer = asyncHandler(async (req, res) => {
  const insurer = await switchInsurer(req.hospital.id, Number(req.params.insurerId), req.body || {});
  res.status(200).json({ success: true, message: insurer.isActive ? 'Insurer turned on' : 'Insurer turned off', insurer });
});

// A patient's insurance. Every change answers with all of it.

const patientId = (req) => Number(req.params.patientId);
const insuranceId = (req) => Number(req.params.insuranceId);
const answer = (res, status, message, insurance) => res.status(status).json({ success: true, message, ...insurance });

export const getInsurance = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await openInsurance(req.hospital.id, patientId(req))) });
});

/** POST /patients/:id/insurance — `{ insurerId, memberNo, validFrom, validUntil, ownPercent }` */
export const addPatientInsurance = asyncHandler(async (req, res) => {
  answer(res, 201, 'Insurance added', await addInsurance(req.user, patientId(req), req.body || {}));
});

export const editPatientInsurance = asyncHandler(async (req, res) => {
  answer(res, 200, 'Insurance updated', await updateInsurance(req.user, patientId(req), insuranceId(req), req.body || {}));
});

export const deletePatientInsurance = asyncHandler(async (req, res) => {
  answer(res, 200, 'Insurance removed', await removeInsurance(req.user, patientId(req), insuranceId(req)));
});

/** POST …/card — the photo, as the form field "file". */
export const uploadCard = asyncHandler(async (req, res) => {
  answer(res, 201, 'Photo saved', await saveCard(req.user, patientId(req), insuranceId(req), req.file));
});

export const viewCard = asyncHandler(async (req, res) => {
  const { path, ...file } = await findCard(req.hospital.id, patientId(req), insuranceId(req));
  sendPrivateFile(res, path, file);
});
