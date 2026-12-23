import { Router } from 'express';
import * as ambulances from '../controllers/hospital/ambulance.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's ambulances and their trips. Mounted at /api/hospital/ambulances, behind its guards. */
const router = Router();
for (const name of ['ambulanceId', 'tripId']) router.param(name, idParam);

const manage = requirePermission('ambulance:manage');
const send = requirePermission('ambulance:trips');
router.use(requirePermission('ambulance:view'));

router.get('/', ambulances.getAmbulances);
router.post('/', manage, ambulances.postAmbulance);

router.get('/trips', ambulances.getTrips);
router.post('/trips', send, ambulances.postTrip);
router.get('/trips/:tripId', ambulances.getTrip);
router.put('/trips/:tripId', send, ambulances.putTrip);
router.post('/trips/:tripId/send', send, ambulances.postSend);
router.post('/trips/:tripId/times', send, ambulances.postTime);
router.post('/trips/:tripId/cancel', send, ambulances.postCancel);
router.post('/trips/:tripId/bill', requirePermission('bill:create'), ambulances.postBill);

router.put('/:ambulanceId', manage, ambulances.putAmbulance);
router.patch('/:ambulanceId', send, ambulances.patchAmbulance); // in service or not

export default router;
