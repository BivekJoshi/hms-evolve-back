import { Router } from 'express';
import { getOverview } from '../controllers/hospital/hospital.controller.js';
import {
  addMyBankAccount,
  chooseMyPlan,
  deleteMyBankAccount,
  deleteMyDocument,
  getMyKyb,
  saveMyKyb,
  submitMyKyb,
  updateMyBankAccount,
  uploadMyDocument,
  viewMyDocument,
} from '../controllers/hospital/kyb.controller.js';
import { requireAuth, requireHospital, requireRole } from '../middleware/auth.js';
import { kybGate } from '../middleware/kybGate.js';
import { receiveDocument } from '../middleware/upload.js';

/** Routes for a signed-in hospital account. Mounted at /api/hospital. */
const router = Router();

router.use(requireAuth, requireHospital);

// KYB: the hospital admin fills it in. Reachable before verification, by design.
const admin = requireRole('ADMIN');
router.get('/kyb', admin, getMyKyb);
router.put('/kyb', admin, saveMyKyb);
router.post('/kyb/submit', admin, submitMyKyb);
router.post('/kyb/documents', admin, receiveDocument, uploadMyDocument);
router.get('/kyb/documents/:documentId/file', admin, viewMyDocument);
router.delete('/kyb/documents/:documentId', admin, deleteMyDocument);
router.post('/kyb/bank-accounts', admin, addMyBankAccount);
router.put('/kyb/bank-accounts/:accountId', admin, updateMyBankAccount);
router.delete('/kyb/bank-accounts/:accountId', admin, deleteMyBankAccount);
router.put('/kyb/plan', admin, chooseMyPlan);

// Everything else needs a verified (ACTIVE) hospital.
router.get('/overview', kybGate, getOverview);

export default router;
