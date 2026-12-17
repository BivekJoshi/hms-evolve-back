import { findDocumentFile } from '../../services/hospital/kyb.service.js';
import {
  approveKyb,
  correctHospital,
  getKybReview,
  listKybQueue,
  rejectKyb,
} from '../../services/platform/kybReview.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { sendDocumentFile } from '../hospital/kyb.controller.js';

export const kybQueue = asyncHandler(async (req, res) => {
  const status = req.query.status?.toString() || 'SUBMITTED';
  res.status(200).json({ success: true, ...(await listKybQueue({ status })) });
});

export const kybReview = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, kyb: await getKybReview(req.params.hospitalId) });
});

export const approve = asyncHandler(async (req, res) => {
  const kyb = await approveKyb(req.params.hospitalId, req.userId);
  res.status(200).json({ success: true, message: `${kyb.hospital.name} is verified and active`, kyb });
});

export const reject = asyncHandler(async (req, res) => {
  const kyb = await rejectKyb(req.params.hospitalId, req.body?.reason, req.userId);
  res.status(200).json({ success: true, message: `Sent back to ${kyb.hospital.name} for changes`, kyb });
});

export const correct = asyncHandler(async (req, res) => {
  const kyb = await correctHospital(req.params.hospitalId, req.body || {}, req.userId);
  res.status(200).json({ success: true, message: `The details of ${kyb.hospital.name} are corrected`, kyb });
});

export const viewDocument = asyncHandler(async (req, res) => {
  const document = await findDocumentFile(req.params.documentId, { hospitalId: null });
  sendDocumentFile(res, document);
});
