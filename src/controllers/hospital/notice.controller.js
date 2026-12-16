import { countCritical } from '../../services/hospital/criticalResult.service.js';
import { countUnread, listNotices, readNotices } from '../../services/hospital/notice.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** What the app tells me. Everyone reads only their own. */

/** GET /notifications?page=&unread=1 */
export const getNotices = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listNotices(req.user, req.query)) });
});

/** GET /notifications/unread — the number on the bell, and how many critical lab results wait for this person. */
export const getUnread = asyncHandler(async (req, res) => {
  const [unread, critical] = await Promise.all([countUnread(req.user), countCritical(req.user)]);
  res.status(200).json({ success: true, ...unread, critical });
});

/** POST /notifications/read — `{ id }`, or nothing for all of them. */
export const markRead = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await readNotices(req.user, req.body || {})) });
});
