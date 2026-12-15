import { rejectSample, saveResults, takeSamples } from '../../services/hospital/labWork.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Samples and results. Every change answers with the whole order. */

export const addSamples = asyncHandler(async (req, res) => {
  const order = await takeSamples(req.user, Number(req.params.orderId), req.body || {});
  res.status(201).json({ success: true, message: 'Sample recorded', order });
});

export const reject = asyncHandler(async (req, res) => {
  const order = await rejectSample(req.user, Number(req.params.sampleId), req.body || {});
  res.status(200).json({ success: true, message: 'Sample rejected. Take another one.', order });
});

export const putResults = asyncHandler(async (req, res) => {
  const order = await saveResults(req.user, Number(req.params.orderId), req.body || {});
  res.status(200).json({ success: true, message: order.status === 'DONE' ? 'All results saved' : 'Results saved', order });
});
