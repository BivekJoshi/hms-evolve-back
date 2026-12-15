import { Router } from 'express';
import { addLabOrder, cancelOrder, getLabOrders, getOneLabOrder, pay, payWithStay } from '../controllers/hospital/labOrder.controller.js';
import { addLabTest, editLabTest, getLabTests, switchLabTest } from '../controllers/hospital/labTest.controller.js';
import { addSamples, putResults, reject } from '../controllers/hospital/labWork.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's laboratory. Mounted at /api/hospital/lab, behind its guards. */
const router = Router();
for (const name of ['testId', 'orderId', 'sampleId']) router.param(name, idParam);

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

export default router;
