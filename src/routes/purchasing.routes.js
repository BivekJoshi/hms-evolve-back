import { Router } from 'express';
import * as purchasing from '../controllers/hospital/purchasing.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** Buying medicines, for a verified hospital. Mounted at /api/hospital/purchasing, behind its guards. */
const router = Router();
for (const name of ['supplierId', 'supplierPaymentId', 'purchaseId', 'deliveryId']) router.param(name, idParam);

router.use(requirePermission('purchase:view'));
const manage = requirePermission('purchase:manage');
const pay = requirePermission('supplier:pay');

router.get('/suppliers', purchasing.getSuppliers);
router.post('/suppliers', manage, purchasing.addSupplier);
router.get('/suppliers/:supplierId', purchasing.getOneSupplier);
router.patch('/suppliers/:supplierId', manage, purchasing.editSupplier);
router.post('/suppliers/:supplierId/payments', pay, purchasing.addPayment);
router.post('/suppliers/:supplierId/payments/:supplierPaymentId/cancel', pay, purchasing.cancelPayment);

router.get('/orders', purchasing.getOrders);
router.post('/orders', manage, purchasing.addOrder);
router.get('/orders/:purchaseId', purchasing.getOrder);
router.post('/orders/:purchaseId/close', manage, purchasing.closeOrder);

router.get('/deliveries', purchasing.getDeliveries);
router.post('/deliveries', manage, purchasing.addDelivery);
router.get('/deliveries/:deliveryId', purchasing.getOneDelivery);

export default router;
