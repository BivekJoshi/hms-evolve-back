import * as emergency from '../../services/hospital/emergency.service.js';
import { listOwing, payEmergency, putTestsOnStay } from '../../services/hospital/emergencyBill.service.js';
import { readSetup, saveSetup } from '../../services/hospital/emergencySetup.service.js';
import { findArriving, findEmergency, listEnded, openEmergency, readBoard } from '../../services/hospital/emergencyView.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** The emergency department. A change answers with the visit it was about, as this person may see it. */

const idOf = (req) => Number(req.params.emergencyId);
const reply = (read) => asyncHandler(async (req, res) => res.status(200).json({ success: true, ...(await read(req)) }));

export const getBoard = reply((req) => readBoard(req.user));
/** GET /emergency/ended?day=&search=&page= */
export const getEnded = reply((req) => listEnded(req.user, req.query));
export const getOwing = reply((req) => listOwing(req.user, req.query));
export const getPatients = reply(async (req) => ({ patients: await findArriving(req.user, req.query) }));
export const getSetup = reply(async (req) => ({ setup: await readSetup(req.hospital.id) }));
export const putSetup = reply(async (req) => ({ message: 'Saved', setup: await saveSetup(req.hospital.id, req.body || {}) }));
export const getOne = reply(async (req) => ({ visit: await openEmergency(req.user, idOf(req)) }));

/** `change` may answer with the id of a new visit, or with `{ message }` when there is more to say: the audit log keeps it. */
const answer = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const done = await change(req.user, idOf(req), req.body || {});
    const visit = await openEmergency(req.user, typeof done === 'number' ? done : idOf(req));
    res.status(status).json({ success: true, message: done?.message ?? message, visit });
  });

export const postArrival = answer(201, 'Arrival written down', (user, _id, body) => emergency.arriveAt(user, body));
export const patchArrival = answer(200, 'Arrival changed', emergency.changeArrival);
export const postIdentity = answer(200, 'Saved who the patient is', emergency.identify);
export const postTriage = answer(201, 'Triage written down', emergency.triage);
export const postTake = answer(200, 'You have this patient now', emergency.takePatient);
export const postEnd = answer(200, 'The emergency visit has ended', emergency.endEmergency);
export const postTakeBack = answer(200, 'The patient is here again', emergency.takeBackEnd);
export const postOnStay = answer(200, 'Added to the hospital stay', putTestsOnStay);

/** POST /emergency/:id/bill `{ payment }` */
export const postBill = asyncHandler(async (req, res) => {
  await findEmergency(req.user, idOf(req));
  const bill = await payEmergency(req.user, idOf(req), req.body?.payment ?? {});
  res.status(201).json({ success: true, message: `Bill ${bill.billNo} paid`, bill, visit: await openEmergency(req.user, idOf(req)) });
});
