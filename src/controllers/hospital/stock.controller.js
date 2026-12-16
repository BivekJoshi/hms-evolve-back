import { correctStock, receiveStock, stockAlerts } from '../../services/hospital/stock.service.js';
import { approveWriteOff, listWriteOffs, raiseWriteOff, recordDisposal, refuseWriteOff, whoGotBatch } from '../../services/hospital/writeOff.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** A delivery and a count answer with the whole medicine, its batches and latest changes included. */

const batchId = (req) => Number(req.params.batchId);

export const getAlerts = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await stockAlerts(req.hospital.id)) });
});

export const receive = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Delivery added', medicine: await receiveStock(req.user, req.body || {}) });
});

export const correct = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Count corrected', medicine: await correctStock(req.user, batchId(req), req.body || {}) });
});

/** GET /pharmacy/stock/:batchId/patients?page= */
export const getPatientsOfBatch = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await whoGotBatch(req.hospital.id, batchId(req), req.query)) });
});

// Writing off

/** POST /pharmacy/stock/:batchId/write-off — `{ kind, quantity, reason, requestKey, witnessId?, witnessPassword? }` */
export const writeOff = asyncHandler(async (req, res) => {
  const isApproved = await raiseWriteOff(req.user, batchId(req), req.body || {});
  res.status(201).json({ success: true, message: isApproved ? 'Written off' : 'Put aside until a colleague approves it', isApproved });
});

/** GET /pharmacy/write-offs?list=WAITING|TO_DISPOSE|ALL&page= */
export const getWriteOffs = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listWriteOffs(req.user, req.query)) });
});

const change = (message, run, status = 200) =>
  asyncHandler(async (req, res) => {
    await run(req.user, Number(req.params.writeOffId), req.body || {});
    res.status(status).json({ success: true, message });
  });
export const approve = change('Written off', approveWriteOff);
export const refuse = change('Back on the shelf', refuseWriteOff);
/** POST /pharmacy/write-offs/:writeOffId/disposal — `{ day, how, certificateNo }` */
export const dispose = change('Written down', recordDisposal, 201);
