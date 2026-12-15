import { getDeposit, giveBackDeposit, listDeposits, takeDeposit } from '../../services/hospital/deposit.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

const patientId = (req) => Number(req.params.patientId);

/** GET /deposits?search=&page= — patients with money here, or any patient when searching. */
export const getDeposits = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listDeposits(req.user, req.query)) });
});

export const getPatientDeposit = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, deposit: await getDeposit(req.user, patientId(req)) });
});

/** POST /deposits/:patientId — `{ treatment, medicine, method, reference, requestKey }` */
export const payInDeposit = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Deposit received', deposit: await takeDeposit(req.user, patientId(req), req.body || {}) });
});

/** POST /deposits/:patientId/give-back — `{ pot, amount, method, reason, requestKey }` */
export const payOutDeposit = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Deposit given back', deposit: await giveBackDeposit(req.user, patientId(req), req.body || {}) });
});
