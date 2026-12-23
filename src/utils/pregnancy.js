import { daysBetween } from './localTime.js';
import { moveDay } from './payMath.js';

/** Days as "2026-12-15". A pregnancy is counted from the first day of the last period, 280 days to the day the baby is due. */
const LENGTH = 280;

/** The day the baby is due. A scan is more exact than the last period, so it counts first. Null when neither is known. */
export const dueFrom = ({ lastPeriodOn, scanDueOn }) => scanDueOn ?? (lastPeriodOn && moveDay(lastPeriodOn, LENGTH)) ?? null;

/** The day the count starts from. */
export const startOf = (dueOn) => moveDay(dueOn, -LENGTH);

/** How far along she is on that day: `{ weeks, days }`. Null when nobody knows, or before it began. */
export function weekOn(dueOn, day) {
  if (!dueOn) return null;
  const passed = LENGTH - daysBetween(day, dueOn);
  return passed < 0 ? null : { weeks: Math.floor(passed / 7), days: passed % 7 };
}
