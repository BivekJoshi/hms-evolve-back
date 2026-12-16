import { Router } from 'express';
import * as theatre from '../controllers/hospital/theatre.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** A verified hospital's operating theatre. Mounted at /api/hospital/theatre, behind its guards. */
const router = Router();
for (const name of ['roomId', 'surgeryId', 'memberId', 'implantId', 'specimenId', 'readingId']) router.param(name, idParam);

// Rooms, set up by the admin, who sees no patients here
const setup = requirePermission('theatre:setup');
router.get('/rooms', setup, theatre.getRooms);
router.post('/rooms', setup, theatre.addRoom);
router.patch('/rooms/:roomId', setup, theatre.editRoom);

// Operations
const plan = requirePermission('surgery:plan');
const work = requirePermission('surgery:work');
router.get('/options', plan, theatre.getOptions);
router.get('/surgeries', requirePermission('surgery:view'), theatre.getSurgeries);
router.post('/surgeries', plan, theatre.plan);
router.get('/surgeries/:surgeryId', requirePermission('surgery:view'), theatre.getOneSurgery);
router.put('/surgeries/:surgeryId', plan, theatre.editPlan);
router.post('/surgeries/:surgeryId/cancel', plan, theatre.cancel);
router.post('/surgeries/:surgeryId/checks', work, theatre.addCheck);
router.post('/surgeries/:surgeryId/back-on-ward', work, theatre.backOnWard);
router.put('/surgeries/:surgeryId/notes', requirePermission('consultation:write'), theatre.putNote);

// What is written down in the room: added, or crossed out
const one = '/surgeries/:surgeryId';
router.get('/staff', work, theatre.getStaff);
router.get('/implants', work, theatre.getImplants);
router.post(`${one}/team`, work, theatre.addMember);
router.delete(`${one}/team/:memberId`, work, theatre.removeMember);
router.post(`${one}/counts`, work, theatre.addCount);
router.post(`${one}/implants`, work, theatre.addImplant);
router.post(`${one}/implants/:implantId/remove`, work, theatre.removeImplant);
router.post(`${one}/samples`, work, theatre.addSample);
router.post(`${one}/samples/send`, work, requirePermission('lab:order'), theatre.sendSamples);
router.post(`${one}/samples/:specimenId/remove`, work, theatre.removeSample);
router.post(`${one}/readings`, work, theatre.addReading);
router.post(`${one}/readings/:readingId/cancel`, work, theatre.cancelReading);

export default router;
