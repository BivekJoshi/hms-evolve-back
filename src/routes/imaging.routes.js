import { Router } from 'express';
import { addOrder, addPictures, addStudy, cancelOrder, editStudy, getOrder, getOrders, getReaders, getStudies, pay, payWithStay, putReport } from '../controllers/hospital/imaging.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's radiology. Mounted at /api/hospital/imaging, behind its guards. */
const router = Router();
for (const name of ['studyId', 'imagingOrderId', 'orderStudyId']) router.param(name, idParam);

// The list of examinations. Whoever orders them needs to see it.
const manage = requirePermission('imaging:studies');
router.get('/studies', requirePermission('imaging:studies', 'imaging:order'), getStudies);
router.post('/studies', manage, addStudy);
router.patch('/studies/:studyId', manage, editStudy);

// Orders. Doctors place theirs on the visit or the stay, not here.
const desk = [requirePermission('imaging:view'), requirePermission('imaging:order')];
router.get('/orders', requirePermission('imaging:view'), getOrders);
router.get('/orders/:imagingOrderId', requirePermission('imaging:view'), getOrder);
router.post('/orders', desk, addOrder);
router.post('/orders/:imagingOrderId/cancel', desk, cancelOrder);
router.post('/orders/:imagingOrderId/pay', requirePermission('imaging:view'), requirePermission('bill:create'), pay);
router.post('/orders/:imagingOrderId/put-on-stay', desk, requirePermission('admission:manage'), payWithStay);

// Pictures and reports
const work = requirePermission('imaging:work');
router.get('/readers', work, getReaders);
router.post('/orders/:imagingOrderId/studies/:orderStudyId/pictures', work, addPictures);
router.put('/orders/:imagingOrderId/studies/:orderStudyId/report', work, putReport);

export default router;
