import { Router } from 'express';
import { addMedicine, editMedicine, getMedicines, getOneMedicine } from '../controllers/hospital/medicine.controller.js';
import { getControlled, getRegister, getWitnesses, switchControlled } from '../controllers/hospital/controlled.controller.js';
import { editPair, getSafety, postPair, putHighAlert, putTimeCritical } from '../controllers/hospital/medicineSafety.controller.js';
import { getPrescription, getPrescriptions, giveOut, takeBack, takeBackFromStay } from '../controllers/hospital/pharmacy.controller.js';
import { getReviews, postReview } from '../controllers/hospital/review.controller.js';
import { approve, correct, dispose, getAlerts, getPatientsOfBatch, getWriteOffs, receive, refuse, writeOff } from '../controllers/hospital/stock.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';
import { witnessLimiter } from '../middleware/rateLimit.js';

/** A verified hospital's pharmacy. Mounted at /api/hospital/pharmacy, behind its guards. */
const router = Router();
for (const name of ['medicineId', 'batchId', 'consultationId', 'billId', 'dispenseId', 'pairId', 'writeOffId']) router.param(name, idParam);

// The medicine list. Doctors search it when prescribing.
const manage = requirePermission('medicine:manage');
router.get('/medicines', requirePermission('medicine:view'), getMedicines);
router.post('/medicines', manage, addMedicine);
router.get('/medicines/:medicineId', manage, getOneMedicine);
router.patch('/medicines/:medicineId', manage, editMedicine);

// High-alert medicines, and pairs doctors are warned about
router.get('/safety', manage, getSafety);
router.put('/safety/high-alert', manage, putHighAlert);
router.put('/safety/time-critical', manage, putTimeCritical);
router.post('/safety/pairs', manage, postPair);
router.patch('/safety/pairs/:pairId', manage, editPair);

// Stock
router.get('/stock/alerts', manage, getAlerts);
router.post('/stock/receive', manage, receive);
router.post('/stock/:batchId/correct', manage, witnessLimiter, correct);
router.post('/stock/:batchId/write-off', manage, witnessLimiter, writeOff);
router.get('/write-offs', manage, getWriteOffs);
router.post('/write-offs/:writeOffId/approve', manage, approve);
router.post('/write-offs/:writeOffId/refuse', manage, refuse);
router.post('/write-offs/:writeOffId/disposal', manage, dispose);

// Controlled medicines: whether they are given out here, and their register
router.get('/controlled', manage, getControlled);
router.put('/controlled', requirePermission('controlled:allow'), switchControlled);
router.get('/controlled/witnesses', manage, getWitnesses);
router.get('/controlled/:medicineId', manage, getRegister);

// Prescriptions and giving out
const pharmacist = requirePermission('pharmacy:dispense');
router.get('/prescriptions', pharmacist, getPrescriptions);
router.get('/prescriptions/:consultationId', pharmacist, getPrescription);
router.post('/dispense', pharmacist, witnessLimiter, giveOut);
router.post('/bills/:billId/return', pharmacist, witnessLimiter, takeBack);
router.post('/dispenses/:dispenseId/return', pharmacist, witnessLimiter, takeBackFromStay);
router.get('/stock/:batchId/patients', pharmacist, getPatientsOfBatch);

// What was done in spite of a warning, to look at again
const reviewer = requirePermission('safety:review');
router.get('/reviews', reviewer, getReviews);
router.post('/reviews', reviewer, postReview);

export default router;
