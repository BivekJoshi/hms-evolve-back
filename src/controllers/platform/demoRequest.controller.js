import { answerDemoRequest, listDemoRequests, requestDemo } from '../../services/platform/demoRequest.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Demos asked for on the landing page. Anyone can ask; platform admins answer. */

export const askForDemo = asyncHandler(async (req, res) => {
  await requestDemo(req.body || {});
  res.status(201).json({ success: true, message: 'Demo requested' });
});

export const listDemos = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listDemoRequests(req.query)) });
});

export const answerDemo = asyncHandler(async (req, res) => {
  const demo = await answerDemoRequest(Number(req.params.demoId), req.body || {}, req.userId);
  res.status(200).json({ success: true, demo });
});
