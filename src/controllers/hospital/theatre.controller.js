import { createRoom, listRooms, updateRoom } from '../../services/hospital/operatingRoom.service.js';
import * as surgeries from '../../services/hospital/surgery.service.js';
import * as record from '../../services/hospital/surgeryRecord.service.js';
import { getSurgery, listSurgeries } from '../../services/hospital/surgeryView.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Operating rooms and operations. Every change of an operation answers with the whole of it. */

const surgeryId = (req) => Number(req.params.surgeryId);
const answer = (res, message, surgery, status = 200) => res.status(status).json({ success: true, message, surgery });

export const getRooms = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, rooms: await listRooms(req.hospital.id) });
});

export const addRoom = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Room added', room: await createRoom(req.hospital.id, req.body || {}) });
});

export const editRoom = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Room saved', room: await updateRoom(req.hospital.id, Number(req.params.roomId), req.body || {}) });
});

export const getOptions = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await surgeries.planningOptions(req.user)) });
});

/** GET /surgeries?day= or ?admissionId= */
export const getSurgeries = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, surgeries: await listSurgeries(req.user, req.query) });
});

export const getOneSurgery = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, surgery: await getSurgery(req.user, surgeryId(req)) });
});

export const plan = asyncHandler(async (req, res) => {
  answer(res, 'Operation planned', await surgeries.planSurgery(req.user, req.body || {}), 201);
});

export const editPlan = asyncHandler(async (req, res) => {
  answer(res, 'Plan changed', await surgeries.changePlan(req.user, surgeryId(req), req.body || {}));
});

const CHECKED = { SIGN_IN: 'Signed in', TIME_OUT: 'The operation has begun', SIGN_OUT: 'Signed out. The patient is in recovery.' };
export const addCheck = asyncHandler(async (req, res) => {
  const surgery = await surgeries.checkSurgery(req.user, surgeryId(req), req.body || {});
  answer(res, CHECKED[req.body.step], surgery);
});

export const backOnWard = asyncHandler(async (req, res) => {
  answer(res, 'Back on the ward', await surgeries.returnToWard(req.user, surgeryId(req), req.body || {}));
});

export const cancel = asyncHandler(async (req, res) => {
  answer(res, 'Operation cancelled', await surgeries.cancelSurgery(req.user, surgeryId(req), req.body || {}));
});

export const putNote = asyncHandler(async (req, res) => {
  answer(res, 'Note saved', await surgeries.writeSurgeryNote(req.user, surgeryId(req), req.body || {}));
});

// What is written down in the room

export const getStaff = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, people: await record.listTheatreStaff(req.user) });
});

/** GET /implants?search=&page= */
export const getImplants = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await record.findImplants(req.user, req.query)) });
});

/** Adds a line to the operation, or with `param` crosses out that one. */
const line = (write, message, param) =>
  asyncHandler(async (req, res) => {
    const rest = param ? [Number(req.params[param]), req.body || {}] : [req.body || {}];
    answer(res, message, await write(req.user, surgeryId(req), ...rest), param ? 200 : 201);
  });

export const addMember = line(record.addMember, 'Added to the team');
export const removeMember = line(record.removeMember, 'Taken off the team', 'memberId');
export const addCount = line(record.addCount, 'Count written down');
export const addImplant = line(record.addImplant, 'Implant written down');
export const removeImplant = line(record.removeImplant, 'Implant crossed out', 'implantId');
export const addSample = line(record.addSample, 'Sample written down');
export const removeSample = line(record.removeSample, 'Sample crossed out', 'specimenId');
export const sendSamples = line(record.sendSamples, 'Sent to the lab');
export const addReading = line(record.addReading, 'Reading written down');
export const cancelReading = line(record.cancelReading, 'Reading crossed out', 'readingId');
