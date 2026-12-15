import { documentPath, safeDownloadName } from '../../lib/documentFile.js';
import {
  addBankAccount,
  addDocument,
  choosePlan,
  deleteBankAccount,
  deleteDocument,
  findDocumentFile,
  getKyb,
  saveKyb,
  submitKyb,
  updateBankAccount,
} from '../../services/hospital/kyb.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Hospital admin's own KYB. `req.hospital` is set by requireAuth. */

export const getMyKyb = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, kyb: await getKyb(req.hospital.id) });
});

export const saveMyKyb = asyncHandler(async (req, res) => {
  const kyb = await saveKyb(req.hospital.id, req.body || {});
  res.status(200).json({ success: true, message: 'Progress saved', kyb });
});

export const chooseMyPlan = asyncHandler(async (req, res) => {
  const kyb = await choosePlan(req.hospital.id, req.body || {});
  res.status(200).json({ success: true, message: `${kyb.plan.name} plan selected`, kyb });
});

export const submitMyKyb = asyncHandler(async (req, res) => {
  const kyb = await submitKyb(req.hospital.id);
  res.status(200).json({
    success: true,
    message: 'Submitted for verification. We will review it and let you know.',
    kyb,
  });
});

export const uploadMyDocument = asyncHandler(async (req, res) => {
  const document = await addDocument(req.hospital.id, req.userId, {
    type: req.body?.type,
    file: req.file,
  });
  res.status(201).json({ success: true, message: 'Document uploaded', document });
});

export const deleteMyDocument = asyncHandler(async (req, res) => {
  await deleteDocument(req.hospital.id, req.params.documentId);
  res.status(200).json({ success: true, message: 'Document removed' });
});

/** Stream a document back. Shared with the platform controller. */
export function sendDocumentFile(res, document) {
  res.sendFile(documentPath(document.storageKey), {
    headers: {
      'Content-Type': document.mimeType,
      'Content-Disposition': `inline; filename="${safeDownloadName(document.fileName)}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}

export const viewMyDocument = asyncHandler(async (req, res) => {
  const document = await findDocumentFile(req.params.documentId, { hospitalId: req.hospital.id });
  sendDocumentFile(res, document);
});

export const addMyBankAccount = asyncHandler(async (req, res) => {
  const kyb = await addBankAccount(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: 'Bank account added', kyb });
});

export const updateMyBankAccount = asyncHandler(async (req, res) => {
  const kyb = await updateBankAccount(req.hospital.id, req.params.accountId, req.body || {});
  res.status(200).json({ success: true, message: 'Bank account updated', kyb });
});

export const deleteMyBankAccount = asyncHandler(async (req, res) => {
  const kyb = await deleteBankAccount(req.hospital.id, req.params.accountId);
  res.status(200).json({ success: true, message: 'Bank account removed', kyb });
});
