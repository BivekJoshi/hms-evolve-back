import { Router } from 'express';
import { addMedicine, editMedicine, getMedicines, getOneMedicine } from '../controllers/hospital/medicine.controller.js';
import { getPrescription, getPrescriptions, giveOut, takeBack, takeBackFromStay } from '../controllers/hospital/pharmacy.controller.js';
import { correct, getAlerts, receive, writeOff } from '../controllers/hospital/stock.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's pharmacy. Mounted at /api/hospital/pharmacy, behind its guards. */
const router = Router();
for (const name of ['medicineId', 'batchId', 'consultationId', 'billId', 'dispenseId']) router.param(name, idParam);

// The medicine list. Doctors search it when prescribing.
const manage = requirePermission('medicine:manage');
router.get('/medicines', requirePermission('medicine:view'), getMedicines);
router.post('/medicines', manage, addMedicine);
router.get('/medicines/:medicineId', manage, getOneMedicine);
router.patch('/medicines/:medicineId', manage, editMedicine);

// Stock
router.get('/stock/alerts', manage, getAlerts);
router.post('/stock/receive', manage, receive);
router.post('/stock/:batchId/correct', manage, correct);
router.post('/stock/:batchId/write-off', manage, writeOff);

// Prescriptions and giving out
const pharmacist = requirePermission('pharmacy:dispense');
router.get('/prescriptions', pharmacist, getPrescriptions);
router.get('/prescriptions/:consultationId', pharmacist, getPrescription);
router.post('/dispense', pharmacist, giveOut);
router.post('/bills/:billId/return', pharmacist, takeBack);
router.post('/dispenses/:dispenseId/return', pharmacist, takeBackFromStay);

export default router;
