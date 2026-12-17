/**
 * Days and times as the hospital's wall clock shows them. The database keeps
 * UTC; "today" and "09:00" mean Nepal time whatever the server's clock is set
 * to. Nepal has one offset and no daylight saving, so a fixed offset is exact.
 * Hospitals elsewhere would need a time zone per hospital, used here.
 */
const OFFSET = '+05:45';
export const OFFSET_MINUTES = 5 * 60 + 45;
const MINUTE_MS = 60 * 1000;
const DAY_MINUTES = 24 * 60;

/** The hospital's calendar day at this moment, as "2026-12-15". */
export const localDay = (date = new Date()) =>
  new Date(date.getTime() + OFFSET_MINUTES * MINUTE_MS).toISOString().slice(0, 10);

/** Whether this is a real day written as "2026-12-15". A year such as 0026 or 9999 is a slip of the keys. */
export function isDay(value) {
  if (typeof value !== 'string' || !/^(1[89]|2[01])\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** The moment it is `minute` minutes past midnight on that day. */
export const atMinute = (day, minute) => new Date(Date.parse(`${day}T00:00:00${OFFSET}`) + minute * MINUTE_MS);

/** A database filter for everything on that day. */
export const onDay = (day) => ({ gte: atMinute(day, 0), lt: atMinute(day, DAY_MINUTES) });

/** A database filter for everything from one day to another, both included. */
export const betweenDays = (from, to) => ({ gte: atMinute(from, 0), lt: atMinute(to, DAY_MINUTES) });

/** Days from one to another: 0 for the same day. */
export const daysBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / (DAY_MINUTES * MINUTE_MS);

/** 0 = Sunday … 6 = Saturday. */
export const weekdayOf = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** A day for a DATE column, which Prisma reads and writes as UTC midnight. */
export const toDateColumn = (day) => new Date(`${day}T00:00:00Z`);
export const fromDateColumn = (date) => date?.toISOString().slice(0, 10) ?? null;

/** "09:30" <-> 570. "24:00" is the end of the day. Null when it isn't a time. */
export function toMinutes(time) {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && minutes <= DAY_MINUTES ? minutes : null;
}

export const toTime = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const readable = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kathmandu', day: 'numeric', month: 'short', year: 'numeric' });

/** The hospital's day at this moment, for a sentence: "15 Dec 2026". */
export const sayDay = (date) => readable.format(date);

const readableTime = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kathmandu', hour: 'numeric', minute: '2-digit' });
const readableShortDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kathmandu', day: 'numeric', month: 'short' });

/** "10:30 AM" */
export const sayTime = (date) => readableTime.format(date);

/** "16 Dec, 10:30 AM" */
export const sayMoment = (date) => `${readableShortDay.format(date)}, ${readableTime.format(date)}`;
