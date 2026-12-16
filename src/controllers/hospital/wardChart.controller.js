import {
  cancelFluid,
  cancelMedicine,
  endCarePlan,
  getChart,
  recordFluid,
  recordMedicine,
  setReadings,
  startCarePlan,
  stopMedicine,
  writeNursingNote,
} from '../../services/hospital/wardChart.service.js';
import { listNurses } from '../../services/hospital/stayPlan.service.js';
import { giveWard, listHandovers, openBoard, takeWard } from '../../services/hospital/wardHandover.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** The ward chart of a stay. Every change answers with the whole chart. */

const answer = (status, message, change) =>
  asyncHandler(async (req, res) => {
    res.status(status).json({ success: true, message, chart: await change(req.user, Number(req.params.admissionId), req.body || {}, req.params) });
  });

/** GET /ward-board — everyone who is in the hospital, for a shift to start with. */
export const getWardBoard = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await openBoard(req.user)) });
});

/** GET /ward-board/nurses — who a patient can be given to. */
export const getNurses = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, nurses: await listNurses(req.hospital.id) });
});

/** GET /wards/:wardId/handovers */
export const getHandovers = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listHandovers(req.user, Number(req.params.wardId))) });
});

/** POST /ward-board/handovers — at the end of a shift. Answers with the board. */
export const handOverWard = asyncHandler(async (req, res) => {
  await giveWard(req.user, req.body || {});
  res.status(201).json({ success: true, message: 'Handed over. A colleague confirms that they have taken over.', ...(await openBoard(req.user)) });
});

/** POST /ward-board/handovers/:handoverId/take */
export const takeOverWard = asyncHandler(async (req, res) => {
  await takeWard(req.user, Number(req.params.handoverId));
  res.status(200).json({ success: true, message: 'You have taken over', ...(await openBoard(req.user)) });
});

export const getWardChart = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, chart: await getChart(req.user, Number(req.params.admissionId)) });
});

export const addMedicine = answer(201, 'Recorded', recordMedicine);
export const dropMedicine = answer(200, 'Entry cancelled', (user, id, body, params) => cancelMedicine(user, id, Number(params.entryId), body));
export const stop = answer(200, 'Medicine stopped', stopMedicine);
export const addFluid = answer(201, 'Recorded', recordFluid);
export const dropFluid = answer(200, 'Entry cancelled', (user, id, body, params) => cancelFluid(user, id, Number(params.fluidId), body));
export const addNote = answer(201, 'Note saved', writeNursingNote);
export const addPlan = answer(201, 'Care plan added', startCarePlan);
export const endPlan = answer(200, 'Care plan ended', (user, id, body, params) => endCarePlan(user, id, Number(params.planId), body));
export const putReadings = answer(200, 'Saved', setReadings);
