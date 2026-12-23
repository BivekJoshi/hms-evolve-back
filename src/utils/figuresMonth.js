import { ApiError } from './ApiError.js';
import { atMinute, localDay } from './localTime.js';
import { adToBs, adToBsSafe, BS_MONTHS, bsMonthDays, bsToAd, MAX_BS_YEAR, MIN_BS_YEAR } from './nepaliDate.js';
import { moveDay, moveMonths } from './payMath.js';

/** One whole month of the monthly figures, Nepali (BS) or international (AD). Never less: the figures of a day would tell who the one patient was. */

const FIRST_AD_YEAR = 1944; // the Nepali table begins in 1943
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const asKey = (year, month) => `${year}-${String(month).padStart(2, '0')}`;

const CALENDARS = {
  BS: {
    isYear: (year) => year >= MIN_BS_YEAR && year <= MAX_BS_YEAR,
    monthOf: (day) => { const { year, month } = adToBs(day); return asKey(year, month); },
    days: (year, month) => ({ from: bsToAd(year, month, 1), to: bsToAd(year, month, bsMonthDays(year, month)) }),
    label: (year, month) => `${BS_MONTHS[month - 1]} ${year} BS`,
  },
  AD: {
    isYear: (year) => year >= FIRST_AD_YEAR && year < 2100,
    monthOf: (day) => day.slice(0, 7),
    days: (year, month) => { const from = `${asKey(year, month)}-01`; return { from, to: moveDay(moveMonths(from, 1), -1) }; },
    label: (year, month) => `${EN_MONTHS[month - 1]} ${year}`,
  },
};

/** "16 December 2026 (1 Poush 2083 BS)" */
export function sayBoth(day) {
  const [year, month, date] = day.split('-').map(Number);
  const nepali = adToBsSafe(day);
  return `${date} ${EN_MONTHS[month - 1]} ${year}${nepali ? ` (${nepali.day} ${BS_MONTHS[nepali.month - 1]} ${nepali.year} BS)` : ''}`;
}

/**
 * The month asked for with `?calendar=BS&month=2083-09`; this one when nothing is said.
 * `gte` and `lt` are its first and last moment in Nepal. `through` is its last day that is
 * over, null on the first day of the running month.
 */
export function readMonth(query, today = localDay()) {
  const calendar = query.calendar ?? 'BS';
  if (!Object.hasOwn(CALENDARS, calendar)) throw ApiError.badRequest('Choose the Nepali calendar (BS) or the international one (AD)');
  const { isYear, monthOf, days, label } = CALENDARS[calendar];
  const key = query.month ?? monthOf(today);
  const [, year, month] = (typeof key === 'string' && /^(\d{4})-(0[1-9]|1[0-2])$/.exec(key)) || [];
  if (!year || !isYear(Number(year))) throw ApiError.badRequest('Choose a month like 2083-09, or 2026-12 with the international calendar');
  const { from, to } = days(Number(year), Number(month));
  if (from > today) throw ApiError.badRequest('This month has not begun yet');
  const isRunning = to >= today;
  const through = isRunning ? moveDay(today, -1) : to;
  return {
    calendar, key, label: label(Number(year), Number(month)), from, to, isRunning,
    through: through < from ? null : through,
    gte: atMinute(from, 0), lt: atMinute(moveDay(to, 1), 0),
  };
}
