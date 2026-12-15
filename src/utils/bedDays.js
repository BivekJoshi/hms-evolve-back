import { localDay } from './localTime.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const dayNumber = (moment) => Date.parse(localDay(moment)) / DAY_MS;

/**
 * How many calendar days each stay in a bed is charged for. `stays` are one
 * patient's, oldest first; one that hasn't ended counts up to `until`.
 *
 * Every day the patient was in a bed counts once, the first and the last
 * included. A day they moved on is charged for the bed they moved to.
 */
export function bedDays(stays, until = new Date()) {
  return stays.map((stay, i) => {
    const next = stays[i + 1];
    const last = next ? dayNumber(next.startedAt) - 1 : dayNumber(stay.endedAt ?? until);
    return { ...stay, days: Math.max(0, last - dayNumber(stay.startedAt) + 1) };
  });
}
