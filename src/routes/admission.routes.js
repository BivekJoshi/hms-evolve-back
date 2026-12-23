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
  putChargeDoctor,
  getAdmission,
  getAdmissions,
  keep,
  move,
  orderTests,
  putDoctor,
  putHomeDay,
  putNurse,
  tickLeaving,
  untickLeaving,
} from '../controllers/hospital/admission.controller.js';
import { cancelFromStay, orderFromStay } from '../controllers/hospital/imaging.controller.js';
import { checkForStay } from '../controllers/hospital/prescribing.controller.js';
import { addFluid, addMedicine, addNote, addPlan, dropFluid, dropMedicine, endPlan, getWardChart, putReadings, stop } from '../controllers/hospital/wardChart.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';
import { witnessLimiter } from '../middleware/rateLimit.js';

/** Hospital stays. Mounted at /api/hospital/admissions, behind its guards. */
const router = Router();
for (const name of ['admissionId', 'chargeId', 'allergyId', 'orderId', 'imagingOrderId', 'entryId', 'fluidId', 'planId', 'leavingCheckId']) router.param(name, idParam);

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
router.put('/:admissionId/charges/:chargeId/doctor', charge, putChargeDoctor);

// What has to be done before the patient goes home
const helper = requirePermission('vitals:record', 'admission:manage', 'pharmacy:dispense');
router.post('/:admissionId/leaving', helper, tickLeaving);
router.delete('/:admissionId/leaving/:leavingCheckId', helper, untickLeaving);

// The ward: readings and allergies for nurses and doctors, the rest for doctors
const bedside = requirePermission('vitals:record');
const doctorOnly = requirePermission('consultation:write');
router.put('/:admissionId/home-day', bedside, putHomeDay);
router.put('/:admissionId/nurse', bedside, putNurse);
router.put('/:admissionId/doctor', requirePermission('consultation:write', 'admission:manage'), putDoctor);
router.post('/:admissionId/vitals', bedside, addVitals);
router.post('/:admissionId/allergies', bedside, addAllergy);
router.delete('/:admissionId/allergies/:allergyId', bedside, deleteAllergy);
router.post('/:admissionId/check-medicines', doctorOnly, checkForStay);
router.post('/:admissionId/rounds', doctorOnly, addRound);
router.post('/:admissionId/summary', doctorOnly, addSummary);
router.post('/:admissionId/keep', doctorOnly, keep);
router.post('/:admissionId/lab-orders', doctorOnly, orderTests);
router.post('/:admissionId/lab-orders/:orderId/cancel', doctorOnly, cancelTests);
router.post('/:admissionId/imaging-orders', doctorOnly, orderFromStay);
router.post('/:admissionId/imaging-orders/:imagingOrderId/cancel', doctorOnly, cancelFromStay);

// The ward chart: medicines given, fluids, nursing notes, care plans
router.get('/:admissionId/chart', bedside, getWardChart);
router.post('/:admissionId/chart/medicines', bedside, witnessLimiter, addMedicine);
router.post('/:admissionId/chart/medicines/:entryId/cancel', bedside, dropMedicine);
router.post('/:admissionId/chart/stops', doctorOnly, stop);
router.post('/:admissionId/chart/fluids', bedside, addFluid);
router.post('/:admissionId/chart/fluids/:fluidId/cancel', bedside, dropFluid);
router.post('/:admissionId/chart/notes', bedside, addNote);
router.post('/:admissionId/chart/plans', bedside, addPlan);
router.post('/:admissionId/chart/plans/:planId/end', bedside, endPlan);
router.put('/:admissionId/chart/readings', bedside, putReadings);

export default router;
