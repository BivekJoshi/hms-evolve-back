import { addNote, saveConsultation } from '../../services/hospital/consultation.service.js';
import { addAllergy, recordVitals, removeAllergy } from '../../services/hospital/vitals.service.js';
import { openVisit } from '../../services/hospital/visit.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** The medical side of an appointment. Every change answers with the whole visit, as this person may see it. */

const appointmentId = (req) => Number(req.params.appointmentId);

export const getVisit = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, visit: await openVisit(req.user, appointmentId(req)) });
});

export const addVitals = asyncHandler(async (req, res) => {
  const visit = await recordVitals(req.user, appointmentId(req), req.body || {});
  res.status(201).json({ success: true, message: 'Readings saved', visit });
});

export const addPatientAllergy = asyncHandler(async (req, res) => {
  const visit = await addAllergy(req.user, appointmentId(req), req.body || {});
  res.status(201).json({ success: true, message: 'Allergies updated', visit });
});

export const deletePatientAllergy = asyncHandler(async (req, res) => {
  const visit = await removeAllergy(req.user, appointmentId(req), Number(req.params.allergyId));
  res.status(200).json({ success: true, message: 'Allergy removed', visit });
});

/** PUT /appointments/:id/consultation — notes and prescription; `finish: true` ends the visit. */
export const putConsultation = asyncHandler(async (req, res) => {
  const visit = await saveConsultation(req.user, appointmentId(req), req.body || {});
  res.status(200).json({ success: true, message: visit.consultation.finishedAt ? 'Visit finished' : 'Draft saved', visit });
});

export const addConsultationNote = asyncHandler(async (req, res) => {
  const visit = await addNote(req.user, appointmentId(req), req.body || {});
  res.status(201).json({ success: true, message: 'Note added', visit });
});
