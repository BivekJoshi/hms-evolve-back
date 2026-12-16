import { answerCritical, listCritical } from '../../services/hospital/criticalResult.service.js';
import { createControl, getControl, listControls, runControl, switchControl } from '../../services/hospital/labControl.service.js';
import { callBack, sendAway } from '../../services/hospital/labWork.service.js';
import { createOutsideLab, listOutsideLabs, listSendOuts, updateOutsideLab } from '../../services/hospital/sendOut.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Results that can't wait, whether the lab measures right, and samples sent to other labs. */

/** GET /lab/critical?list=ANSWERED&page= */
export const getCritical = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listCritical(req.user, req.query)) });
});

/** POST /lab/critical/:criticalId/answer */
export const answer = asyncHandler(async (req, res) => {
  await answerCritical(req.user, Number(req.params.criticalId), req.body || {});
  res.status(200).json({ success: true, message: 'Critical result answered' });
});

export const getControls = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, controls: await listControls(req.hospital.id) });
});

/** GET /lab/controls/:controlId — with its latest runs, for the chart. */
export const getOneControl = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, control: await getControl(req.hospital.id, Number(req.params.controlId)) });
});

export const addControl = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Control added', control: await createControl(req.hospital.id, req.body || {}) });
});

export const changeControl = asyncHandler(async (req, res) => {
  const control = await switchControl(req.hospital.id, Number(req.params.controlId), req.body || {});
  res.status(200).json({ success: true, message: control.isActive ? 'Control in use again' : 'Control switched off', control });
});

export const addRun = asyncHandler(async (req, res) => {
  const control = await runControl(req.user, Number(req.params.controlId), req.body || {});
  res.status(201).json({ success: true, message: 'Control run recorded', control });
});

export const getOutsideLabs = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, labs: await listOutsideLabs(req.hospital.id) });
});

export const addOutsideLab = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Laboratory added', lab: await createOutsideLab(req.hospital.id, req.body || {}) });
});

export const editOutsideLab = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Laboratory saved', lab: await updateOutsideLab(req.hospital.id, Number(req.params.outsideLabId), req.body || {}) });
});

/** GET /lab/send-outs?list=SENT|BACK|CANCELLED&page= */
export const getSendOuts = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listSendOuts(req.hospital.id, req.query)) });
});

/** Both answer with the whole order. */
export const send = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Sent to the other lab', order: await sendAway(req.user, Number(req.params.orderId), req.body || {}) });
});

export const cancelSending = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Sending cancelled', order: await callBack(req.user, Number(req.params.sendOutId), req.body || {}) });
});
