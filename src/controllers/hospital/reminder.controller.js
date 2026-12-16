import { listCalls, listReminders, recordCall } from '../../services/hospital/reminder.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /reminders?kind=APPOINTMENT|FOLLOW_UP|VACCINATION&page= — patients to phone. */
export const getReminders = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listReminders(req.user, req.query)) });
});

/** GET /reminders/calls?page= — the calls that were made. */
export const getCalls = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listCalls(req.user, req.query)) });
});

/** POST /reminders — `{ kind, sourceId, outcome, note }` */
export const addCall = asyncHandler(async (req, res) => {
  const { patient } = await recordCall(req.user, req.body || {});
  res.status(201).json({ success: true, message: 'Call written down', patient });
});
