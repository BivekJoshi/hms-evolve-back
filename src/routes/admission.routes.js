import { Router } from 'express';
import {
  addAllergy,
  addCharge,
  addRound,
  addSummary,
  addVitals,
  admit,
  admitDirectly,
  cancelCharge,
  cancelStay,
  cancelTests,
  deleteAllergy,
  discharge,
  getAdmission,
  getAdmissions,
  keep,
  move,
  orderTests,
} from '../controllers/hospital/admission.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** Hospital stays. Mounted at /api/hospital/admissions, behind its guards. */
const router = Router();
for (const name of ['admissionId', 'chargeId', 'allergyId', 'orderId']) router.param(name, idParam);

router.use(requirePermission('admission:view'));
router.get('/', getAdmissions);
router.get('/:admissionId', getAdmission);

// The front desk: a bed, moving, and the final bill
const desk = requirePermission('admission:manage');
router.post('/', desk, admitDirectly);
router.post('/:admissionId/admit', desk, admit);
router.post('/:admissionId/move', desk, move);
router.post('/:admissionId/cancel', desk, cancelStay);
router.post('/:admissionId/discharge', desk, requirePermission('bill:create'), discharge);

// Services on the account
const charge = requirePermission('admission:charge');
router.post('/:admissionId/charges', charge, addCharge);
router.post('/:admissionId/charges/:chargeId/cancel', charge, cancelCharge);

// The ward: readings and allergies for nurses and doctors, the rest for doctors
const bedside = requirePermission('vitals:record');
const doctorOnly = requirePermission('consultation:write');
router.post('/:admissionId/vitals', bedside, addVitals);
router.post('/:admissionId/allergies', bedside, addAllergy);
router.delete('/:admissionId/allergies/:allergyId', bedside, deleteAllergy);
router.post('/:admissionId/rounds', doctorOnly, addRound);
router.post('/:admissionId/summary', doctorOnly, addSummary);
router.post('/:admissionId/keep', doctorOnly, keep);
router.post('/:admissionId/lab-orders', doctorOnly, orderTests);
router.post('/:admissionId/lab-orders/:orderId/cancel', doctorOnly, cancelTests);

export default router;
