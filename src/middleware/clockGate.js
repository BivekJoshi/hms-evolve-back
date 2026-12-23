import { openEntry, runningBreak } from '../services/hospital/attendance.service.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const LOOKING = ['GET', 'HEAD', 'OPTIONS'];

/** What works before "I'm here" is pressed, or nobody could press it. */
const ALWAYS_OPEN = [
  /^\/hr\/me\//, // the buttons themselves, and a person's own report, leave and notes
  /^\/notifications\/read$/,
  /^\/incidents\/unnamed$/, // starting the day just for this would show who sent it
  /^\/(appointments|admissions)\/\d+\/check-medicines$/, // sent like a change, but only looks
  /^\/lists\/[a-z-]+\/check$/,
];

/**
 * Whoever has not pressed "I'm here", has left or is on a break can look at everything
 * their role allows but change nothing. The `code` tells the frontend to open the profile
 * menu, where the buttons are. Use after kybGate: setting a hospital up comes before its
 * first day.
 */
export const clockGate = asyncHandler(async (req, res, next) => {
  if (!LOOKING.includes(req.method) && !ALWAYS_OPEN.some((path) => path.test(req.path))) {
    const entry = await openEntry(req.user.id);
    if (!entry) throw new ApiError(428, 'Press “I’m here” under your name first, then try again.', { code: 'NOT_HERE' });
    if (runningBreak(entry)) throw new ApiError(428, 'End your break under your name first, then try again.', { code: 'ON_BREAK' });
  }
  next();
});
