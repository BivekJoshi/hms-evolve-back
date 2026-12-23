import { Router } from 'express';
import * as blood from '../controllers/hospital/blood.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/**
 * The blood bank. Mounted at /api/hospital/blood, behind its guards. What doctors and
 * nurses do for a patient is on the patient's page (record.routes.js).
 */
const router = Router();
for (const name of ['screenTestId', 'donorId', 'barId', 'bloodUnitId', 'holdId', 'reactionId', 'bloodSampleId', 'bloodRequestId', 'matchId']) router.param(name, idParam);

router.get('/stock', requirePermission('blood:view'), blood.getStock); // numbers only

// The hospital's own rules
const setup = requirePermission('blood:setup');
router.get('/setup', setup, blood.getSetup);
router.put('/setup', setup, blood.putRules);
router.put('/setup/components', setup, blood.putComponent);
router.post('/setup/tests', setup, blood.postTest);
router.patch('/setup/tests/:screenTestId', setup, blood.patchTest);

// The laboratory
router.use(requirePermission('blood:work'));
router.get('/donors', blood.getDonors);
router.post('/donors', blood.postDonor);
router.get('/donors/:donorId', blood.getDonor);
router.put('/donors/:donorId', blood.putDonor);
router.post('/donors/:donorId/donations', blood.postDonation);
router.post('/donors/:donorId/bars', blood.postBar);
router.post('/donors/:donorId/bars/:barId/end', blood.endBar);

router.get('/units', blood.getUnits);
router.post('/units', blood.postUnit);
router.get('/units/:bloodUnitId', blood.getUnit);
router.post('/units/:bloodUnitId/results', blood.postResults);
router.post('/units/:bloodUnitId/group', blood.postGroup);
router.post('/units/:bloodUnitId/clear', blood.postClear);
router.post('/units/:bloodUnitId/holds', blood.postHold);
router.post('/units/:bloodUnitId/holds/:holdId/end', blood.endHold);
router.post('/units/:bloodUnitId/back', blood.postBack);
router.post('/units/:bloodUnitId/place', blood.postPlace);
router.post('/units/:bloodUnitId/discard', blood.postDiscard);
router.post('/reactions/:reactionId/look', blood.postLook);

router.get('/samples', blood.getSamples);
router.post('/samples', blood.postSample);
router.post('/samples/:bloodSampleId/cancel', blood.cancelSample);

router.get('/requests', blood.getRequests);
router.get('/requests/:bloodRequestId', blood.getRequest);
router.post('/requests/:bloodRequestId/matches', blood.postMatch);
router.post('/requests/:bloodRequestId/release', blood.postRelease);
router.post('/requests/:bloodRequestId/cancel', blood.postCancel);
router.post('/matches/:matchId/issue', blood.postIssue);
router.post('/matches/:matchId/let-go', blood.postLetGo);
router.post('/matches/:matchId/return', blood.postReturn);

export default router;
