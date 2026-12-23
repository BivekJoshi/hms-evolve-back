import { endPlan, listCarePlans, startPlan, writePlanEntry } from '../../services/hospital/carePlan.service.js';
import { listDoses, listPrescribed, stopPrescribed } from '../../services/hospital/patientMedicine.service.js';
import { listNotes, writeNote } from '../../services/hospital/patientNote.service.js';
import { readDiets, setDiet } from '../../services/hospital/diet.service.js';
import { labTests, listBillsOf, listStays, scans } from '../../services/hospital/patientOrder.service.js';
import { correctReadings, listReadings, takeReadings } from '../../services/hospital/patientReadings.service.js';
import { readTimeline } from '../../services/hospital/patientTimeline.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** The sections of a patient's page, each read when it is opened. A change answers with its whole section. */

const patientId = (req) => Number(req.params.patientId);

const show = (read) =>
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, section: await read(req.user, patientId(req), req.query) });
  });

/** `change(user, patientId, …ids named in the address, body)`, then the section as `read` gives it. */
const answer = (read) => (status, message, change, ...ids) =>
  asyncHandler(async (req, res) => {
    await change(req.user, patientId(req), ...ids.map((name) => Number(req.params[name])), req.body || {});
    res.status(status).json({ success: true, message, section: await read(req.user, patientId(req)) });
  });

/** GET …/timeline?from=&to= */
export const getTimeline = show(readTimeline);

const withReadings = answer(listReadings);
export const getReadings = show(listReadings);
export const postReadings = withReadings(201, 'Readings saved', takeReadings);
/** POST …/readings/:vitalsId/correct — all the numbers again, and `reason`. */
export const fixReadings = withReadings(201, 'Readings corrected', correctReadings, 'vitalsId');

const withPlans = answer(listCarePlans);
export const getPlans = show(listCarePlans);
export const postPlan = withPlans(201, 'Care plan started', startPlan);
/** POST …/care-plans/:planId/entries — `kind` is REVIEW, HOLD or RESUME. */
export const postPlanEntry = withPlans(201, 'Saved', writePlanEntry, 'planId');
export const finishPlan = withPlans(200, 'Care plan ended', endPlan, 'planId');

export const getNotes = show(listNotes);
export const postNote = answer(listNotes)(201, 'Note saved', writeNote);

export const getPrescribed = show(listPrescribed);
export const stopMedicine = answer(listPrescribed)(201, 'Medicine stopped', stopPrescribed, 'prescribedId');
export const getDoses = show(listDoses);

const withTests = answer(labTests.list);
export const getTests = show(labTests.list);
export const postTests = withTests(201, 'Tests ordered', labTests.order);
export const dropTests = withTests(200, 'Order cancelled', labTests.cancel, 'orderId');

const withScans = answer(scans.list);
export const getScans = show(scans.list);
export const postScans = withScans(201, 'Ordered', scans.order);
export const dropScans = withScans(200, 'Order cancelled', scans.cancel, 'orderId');

export const getDiets = show(readDiets);
/** POST …/diet — `{ diet, other, note, foodAllergyIds }` */
export const postDiet = answer(readDiets)(201, 'Diet saved', setDiet);

export const getStays = show(listStays);
export const getBillsOf = show(listBillsOf);
