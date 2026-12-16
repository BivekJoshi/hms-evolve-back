/**
 * When the next dose of a medicine on the ward is due. Doctors write how often in
 * their own words; only what is understood for certain counts, and "when needed"
 * is never late.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const TIMES_A_DAY = [
  [/\b(once|one time) (a|per) day\b|\bonce daily\b|\bdaily\b|\bod\b|\bat bedtime\b|\bhs\b|\bevery (morning|evening|night)\b/, 1],
  [/\btwice (a|per) day\b|\btwice daily\b|\bbd\b|\bbid\b/, 2],
  [/\b(three|3) times (a|per) day\b|\btds\b|\btid\b/, 3],
  [/\b(four|4) times (a|per) day\b|\bqid\b|\bqds\b/, 4],
];

/** Hours between two doses, or null when the words don't say. */
export function hoursBetween(frequency) {
  const text = frequency?.toLowerCase() ?? '';
  if (/\b(needed|prn|sos|stat|once only)\b/.test(text)) return null;
  const every = /\b(?:every|q)\s*(\d{1,2})\s*(?:h|hr|hrs|hours?|hourly)\b/.exec(text) ?? /\b(\d{1,2})[- ]hourly\b/.exec(text);
  if (every) return Number(every[1]) >= 1 && Number(every[1]) <= 72 ? Number(every[1]) : null;
  // The more often first: "twice daily" also holds the word "daily".
  const found = TIMES_A_DAY.findLast(([pattern]) => pattern.test(text));
  return found ? 24 / found[1] : null;
}

/** Days it goes on for ("5 days", "2 weeks"), or null for no end that is understood. */
export function daysOf(duration) {
  const match = /\b(\d{1,3})\s*(day|week|month)/.exec(duration?.toLowerCase() ?? '');
  return match && Number(match[1]) * { day: 1, week: 7, month: 30 }[match[2]];
}

/** Given at a set time of the day, so not as soon as it is ordered. */
const AT_A_TIME = /\b(bedtime|hs|morning|evening|night)\b/i;

/**
 * `{ dueAt, isLate }` for a medicine, or null when nothing can be said. The first
 * dose is due when it is ordered ("at bedtime": within a day), the next ones count
 * from the last entry on the chart. Late is a quarter of the time between doses
 * past that, at least an hour; half an hour when it is time-critical.
 */
export function nextDose({ frequency, duration, orderedAt, lastAt, isTimeCritical = false }, now = new Date()) {
  const hours = hoursBetween(frequency);
  if (!hours) return null;
  const from = lastAt ?? orderedAt;
  const dueAt = lastAt || AT_A_TIME.test(frequency) ? new Date(from.getTime() + hours * HOUR) : from;
  const days = daysOf(duration);
  if (days && dueAt.getTime() >= orderedAt.getTime() + days * DAY) return null;
  const grace = isTimeCritical ? HOUR / 2 : Math.max(HOUR, (hours * HOUR) / 4);
  return { dueAt, isLate: now.getTime() > dueAt.getTime() + grace };
}

const UNKNOWN_DAYS = 30;

/**
 * Whether a medicine prescribed earlier is probably still being taken. "Continue" has
 * no end; when nothing is said, a month is assumed, so that a warning isn't missed.
 */
export function isStillTaken({ frequency, duration, orderedAt }, now = new Date()) {
  if (/\b(stat|once only)\b/i.test(frequency ?? '')) return false;
  if (/\b(continu|long|life|always|regular|ongoing)/i.test(duration ?? '')) return true;
  return now.getTime() < orderedAt.getTime() + (daysOf(duration) ?? UNKNOWN_DAYS) * DAY;
}
