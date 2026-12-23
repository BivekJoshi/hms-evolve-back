/**
 * When the next dose of a medicine on the ward is due. Doctors write how often in
 * their own words; only what is understood for certain counts, and "when needed"
 * is never late.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const A_DAY = '(?:(?:a|per|each|every) day|daily)';
const says = (words) => new RegExp(`\\b(?:${words})\\b`);
const TIMES_A_DAY = [
  [says(`daily|(?:once|1 time) ${A_DAY}|od|at bedtime|hs|(?:every|each) (?:day|morning|evening|night)`), 1],
  [says(`(?:twice|2 times) ${A_DAY}|daily twice|bd|bid|morning(?: and|,| &) .*(?:evening|night|bedtime)`), 2],
  [says(`(?:thrice|3 times) ${A_DAY}|daily thrice|tds|tid|morning.* (?:noon|midday|afternoon).* (?:evening|night|bedtime)`), 3],
  [says(`4 times ${A_DAY}|qid|qds`), 4],
];
const NOT_EVERY_DAY = /\b(alternate|other) day|\bweekly\b|\bmonthly\b|\b(?<!for )(a|per|every|each) (week|month)\b|\bevery \d+ days\b/;

/** "1-0-1": how many to take in the morning, at noon, in the evening, and with a fourth number at night. */
const BY_MEAL = /^\s*(?:(?:\d|½|1\/2)\s*[-–+]\s*){2,3}(?:\d|½|1\/2)(?![\d/])/;

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
/** Small letters, "two" as 2, and "b.d." as "bd". */
const plain = (words) =>
  (words ?? '')
    .toLowerCase()
    .replace(/\b(?:[a-z]\.){2,}/g, (letters) => letters.replaceAll('.', ''))
    .replace(new RegExp(`\\b(${NUMBERS.join('|')})\\b`, 'g'), (word) => NUMBERS.indexOf(word) + 1);

/** Hours between two doses, or null when the words don't say. */
export function hoursBetween(frequency) {
  const text = plain(frequency);
  if (/\b(needed|prn|sos|stat|once only)\b/.test(text) || NOT_EVERY_DAY.test(text)) return null;
  const every = /\b(?:every|q)\s*(\d{1,2})\s*(?:h|hr|hrs|hours?|hourly)\b/.exec(text) ?? /\b(\d{1,2})[- ]?(?:hourly|hrly)\b/.exec(text);
  if (every) return Number(every[1]) >= 1 && Number(every[1]) <= 72 ? Number(every[1]) : null;
  const [byMeal] = BY_MEAL.exec(text) ?? [];
  // The more often first: "twice daily" also holds the word "daily".
  const times = byMeal ? byMeal.split(/[-–+]/).filter((count) => Number(count) !== 0).length : TIMES_A_DAY.findLast(([pattern]) => pattern.test(text))?.[1];
  // "5 times daily" says more than "daily": what isn't understood is not guessed at.
  return !times || (times === 1 && /\b(times|twice|thrice)\b/.test(text)) ? null : 24 / times;
}

/** Days it goes on for ("5 days", "2 weeks"), or null for no end that is understood. */
export function daysOf(duration) {
  const match = /\b(\d{1,3})\s*(day|week|month)/.exec(plain(duration));
  return match && Number(match[1]) * { day: 1, week: 7, month: 30 }[match[2]];
}

/** Given at a set time of the day, so not as soon as it is ordered. */
const AT_A_TIME = /\b(bedtime|hs|morning|evening|night)\b|^\s*0\s*[-–+]\s*0\b/i;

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
