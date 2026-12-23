import { Router } from 'express';
import * as store from '../controllers/hospital/store.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's general store. Mounted at /api/hospital/store, behind its guards. */
const router = Router();
for (const name of ['storeItemId', 'storeBatchId', 'storeMovementId', 'storeRequestId', 'handedOverId']) router.param(name, idParam);

const view = requirePermission('store:view');
const manage = requirePermission('store:manage');
const ask = requirePermission('store:ask');
const either = requirePermission('store:view', 'store:ask');

// What there is, and every change to it
router.get('/items', view, store.getItems);
router.post('/items', manage, store.postItem);
router.get('/items/:storeItemId', view, store.getOneItem);
router.put('/items/:storeItemId', manage, store.putItem);
router.post('/items/:storeItemId/stock', manage, store.postStock);
router.post('/batches/:storeBatchId/throw-away', manage, store.postThrownAway);
router.post('/movements/:storeMovementId/return', manage, store.postReturn);
router.get('/alerts', view, store.getAlerts);
router.get('/shelf', manage, store.getShelf);
router.post('/counts', manage, store.postCount);
router.post('/deliveries', manage, store.postDelivery);

// Wards and departments ask, the store gives, and they say that it came
router.get('/choices', ask, store.getChoices);
router.get('/requests', either, store.getRequests);
router.post('/requests', ask, store.postRequest);
router.get('/requests/:storeRequestId', either, store.getOneRequest);
router.post('/requests/:storeRequestId/approve', manage, store.approve);
router.post('/requests/:storeRequestId/give', manage, store.give);
router.post('/requests/:storeRequestId/refuse', manage, store.refuse);
router.post('/requests/:storeRequestId/cancel', ask, store.cancel);
router.post('/handovers/:handedOverId/receive', ask, store.receive);

export default router;
