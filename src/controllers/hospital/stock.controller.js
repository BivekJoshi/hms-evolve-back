import { correctStock, receiveStock, stockAlerts, writeOffStock } from '../../services/hospital/stock.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Every change answers with the whole medicine, its batches and latest changes included. */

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

export const writeOff = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Written off', medicine: await writeOffStock(req.user, batchId(req), req.body || {}) });
});
