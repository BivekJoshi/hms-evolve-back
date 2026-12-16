import { checkStayMedicines } from '../../services/hospital/admissionCare.service.js';
import { checkVisitMedicines } from '../../services/hospital/consultation.service.js';
import { deleteTemplate, listTemplates, saveTemplate } from '../../services/hospital/noteTemplate.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** What helps a doctor while writing: warnings about the medicines, and templates to start from. */

/** POST /appointments/:id/check-medicines — `{ medicines }`. Only looks: nothing is saved. */
export const checkForVisit = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, warnings: await checkVisitMedicines(req.user, Number(req.params.appointmentId), req.body || {}) });
});

/** POST /admissions/:id/check-medicines — `{ kind: 'ROUND' | 'DISCHARGE', medicines }` */
export const checkForStay = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, warnings: await checkStayMedicines(req.user, Number(req.params.admissionId), req.body || {}) });
});

export const getTemplates = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, templates: await listTemplates(req.user) });
});

/** POST /note-templates — `{ name, isShared, replace?, complaint…, medicines }` */
export const addTemplate = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Template saved', templates: await saveTemplate(req.user, req.body || {}) });
});

export const dropTemplate = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Template deleted', templates: await deleteTemplate(req.user, Number(req.params.templateId)) });
});
