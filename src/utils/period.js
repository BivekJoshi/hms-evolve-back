import { localDay } from './localTime.js';
import { countDays, moveDay, moveMonths } from './payMath.js';

const monthsIn = (from, to) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
const isLastOfMonth = (day) => moveDay(day, 1).endsWith('-01');

/**
 * The days a period is fairly compared with. From the first of a month it is the same
 * days a month earlier (or two or three, for a longer one): 1 to 16 December with 1 to
 * 16 November, and a whole month with a whole month. Any other period is compared with
 * as many days right before it. Days still to come are left out; null when all are.
 */
export function periodBefore({ from, to }, today = localDay()) {
  const last = to < today ? to : today;
  if (from > last) return null;
  if (!from.endsWith('-01')) return { from: moveDay(from, -countDays(from, last)), to: moveDay(from, -1) };
  const months = monthsIn(from, last);
  // The end of a month belongs with the end of another, which may be a later or an earlier number.
  const lastBefore = isLastOfMonth(last) ? moveDay(moveMonths(`${last.slice(0, 8)}01`, 1 - months), -1) : moveMonths(last, -months);
  return { from: moveMonths(from, -months), to: lastBefore };
}
