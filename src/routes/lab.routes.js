import { Router } from 'express';
import { addLabOrder, cancelOrder, getLabOrders, getOneLabOrder, pay, payWithStay } from '../controllers/hospital/labOrder.controller.js';
import * as safety from '../controllers/hospital/labSafety.controller.js';
import { addLabTest, editLabTest, getLabTests, switchLabTest } from '../controllers/hospital/labTest.controller.js';
import { addSamples, putResults, reject } from '../controllers/hospital/labWork.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's laboratory. Mounted at /api/hospital/lab, behind its guards. */
const router = Router();
for (const name of ['testId', 'orderId', 'sampleId', 'criticalId', 'controlId', 'outsideLabId', 'sendOutId']) router.param(name, idParam);

// The list of tests. Whoever orders them needs to see it.
const manage = requirePermission('lab:tests');
router.get('/tests', requirePermission('lab:tests', 'lab:order'), getLabTests);
router.post('/tests', manage, addLabTest);
router.put('/tests/:testId', manage, editLabTest);
router.patch('/tests/:testId', manage, switchLabTest);

// Orders. Doctors place theirs on the visit (hospital.routes.js), not here.
const desk = [requirePermission('lab:view'), requirePermission('lab:order')];
router.get('/orders', requirePermission('lab:view'), getLabOrders);
router.get('/orders/:orderId', requirePermission('lab:view'), getOneLabOrder);
router.post('/orders', desk, addLabOrder);
router.post('/orders/:orderId/cancel', desk, cancelOrder);
router.post('/orders/:orderId/pay', requirePermission('lab:view'), requirePermission('bill:create'), pay);
router.post('/orders/:orderId/put-on-stay', desk, requirePermission('admission:manage'), payWithStay);

// Samples and results
const bench = requirePermission('lab:work');
router.post('/orders/:orderId/samples', bench, addSamples);
router.post('/samples/:sampleId/reject', bench, reject);
router.put('/orders/:orderId/results', bench, putResults);

// Results that can't wait: for the doctors, and for the lab that phones them
const told = requirePermission('lab:work', 'consultation:write');
router.get('/critical', told, safety.getCritical);
router.post('/critical/:criticalId/answer', told, safety.answer);

// Controls: samples whose content is known, measured to see whether the lab measures right
router.get('/controls', requirePermission('lab:tests', 'lab:work'), safety.getControls);
router.get('/controls/:controlId', requirePermission('lab:tests', 'lab:work'), safety.getOneControl);
router.post('/controls', manage, safety.addControl);
router.patch('/controls/:controlId', manage, safety.changeControl);
router.post('/controls/:controlId/runs', bench, safety.addRun);

// Other laboratories, and what is at them
router.get('/outside-labs', requirePermission('lab:tests', 'lab:work'), safety.getOutsideLabs);
router.post('/outside-labs', manage, safety.addOutsideLab);
router.patch('/outside-labs/:outsideLabId', manage, safety.editOutsideLab);
router.get('/send-outs', bench, safety.getSendOuts);
router.post('/orders/:orderId/send-outs', bench, safety.send);
router.post('/send-outs/:sendOutId/cancel', bench, safety.cancelSending);

export default router;
