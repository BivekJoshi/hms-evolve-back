import { ApiError } from './ApiError.js';
import { isDay, localDay } from './localTime.js';
import { toPhone } from './search.js';

/** Reading request bodies: each reader returns a clean value or throws a 400 that names the field. */

const MAX_ID = 2_147_483_647; // PostgreSQL INTEGER

/** Whether a number can be a record's id. */
export const isId = (value) => Number.isInteger(value) && value > 0 && value <= MAX_ID;

/** One plain address. With a comma, semicolon or bracket in it, the mail would go to somebody else. */
export const EMAIL_PATTERN = /^[^\s@,;:<>()[\]"\\]+@[^\s@,;:<>()[\]"\\]+\.[^\s@,;:<>()[\]"\\]+$/;

/** Several fields by their readers: `{ name: (body) => … }`. */
export const readFields = (fields, body) => Object.fromEntries(Object.entries(fields).map(([field, read]) => [field, read(body)]));

/** Trimmed text, or null when blank. */
export function readText(body, field, label, { maxLength, required = false }) {
  const raw = body[field];
  if (raw !== undefined && raw !== null && typeof raw !== 'string') {
    throw ApiError.badRequest(`${label} must be text`);
  }
  const value = (raw ?? '').trim();
  if (required && !value) throw ApiError.badRequest(`${label} is required`);
  if (value.length > maxLength) throw ApiError.badRequest(`${label} must be ${maxLength} characters or fewer`);
  return value || null;
}

/** A required email address, lower-cased the way it is stored. */
export function readEmail(body, field = 'email') {
  const value = readText(body, field, 'Email', { maxLength: 255, required: true }).toLowerCase();
  if (!EMAIL_PATTERN.test(value)) throw ApiError.badRequest('Enter a valid email address');
  return value;
}

/** One phone number, or several with a comma between them, each in the form it is kept in. Null when blank. */
export function readPhone(body, { required = false } = {}) {
  const typed = readText(body, 'phone', 'Phone number', { maxLength: 50, required });
  if (!typed) return null;
  const numbers = typed.split(/[,;/]/).filter((part) => part.trim()).map(toPhone);
  if (!numbers.length || numbers.some((number) => !/^\+?\d{7,15}$/.test(number))) throw ApiError.badRequest('Enter the phone number in digits, such as 9841234567');
  return numbers.join(', ');
}

/** Whether somebody was asked about `code`, the reason of an earlier refusal, and said to go on all the same. */
export const saidAnyway = (body, code) => Array.isArray(body.anyway) && body.anyway.includes(code);

export function readWholeNumber(raw, label, { min, max }) {
  const value = Number(raw);
  if (typeof raw === 'boolean' || !Number.isInteger(value)) throw ApiError.badRequest(`${label} must be a whole number`);
  if (value < min || value > max) throw ApiError.badRequest(`${label} must be from ${min} to ${max}`);
  return value;
}

/** One of `options`. `message` says what to choose. */
export function readChoice(value, options, message) {
  if (!options.includes(value)) throw ApiError.badRequest(message);
  return value;
}

/** A record's id. `message` says what to choose. */
export function readId(value, message) {
  if (!isId(value)) throw ApiError.badRequest(message);
  return value;
}

/** A day written as "2026-12-15". */
export function readDay(value, label) {
  if (!isDay(value)) throw ApiError.badRequest(`${label} must be a date like 2026-12-15`);
  return value;
}

/** A day that has come, or null when blank. */
export function readPastDay(body, field, label) {
  if (!body[field]) return null;
  const day = readDay(body[field], label);
  if (day > localDay()) throw ApiError.badRequest(`${label} can't be in the future`);
  if (day < '1900-01-01') throw ApiError.badRequest(`Check the date: ${label.toLowerCase()}`);
  return day;
}

/** Today or a day still to come, or null when blank. */
export function readComingDay(body, field, label) {
  if (!body[field]) return null;
  const day = readDay(body[field], label);
  if (day < localDay()) throw ApiError.badRequest(`${label} can't be in the past`);
  return day;
}

/** A moment, sent as an ISO date and time. */
export function readMoment(value, label) {
  const moment = typeof value === 'string' ? new Date(value) : null;
  // The same years as a day (localTime.js): past them the database and the arithmetic fail.
  if (!moment || !(moment.getUTCFullYear() >= 1800 && moment.getUTCFullYear() < 2200)) throw ApiError.badRequest(`${label} must be a date and time`);
  return moment;
}

/** True or false. */
export function readFlag(value, label) {
  if (typeof value !== 'boolean') throw ApiError.badRequest(`${label} must be true or false`);
  return value;
}

/** A percentage from 0 to 100, with at most two decimals. */
export function readPercent(raw, label) {
  const value = Number(raw);
  if (raw === null || raw === '' || typeof raw === 'boolean' || !Number.isFinite(value) || value < 0 || value > 100) {
    throw ApiError.badRequest(`${label} must be a percentage from 0 to 100`);
  }
  return Math.round(value * 100) / 100;
}

/** An amount of money in rupees, to the paisa. */
export function readPrice(raw, label, max = 10_000_000) {
  const value = Number(raw);
  if (raw === null || raw === '' || typeof raw === 'boolean' || !Number.isFinite(value)) {
    throw ApiError.badRequest(`${label} must be a number`);
  }
  if (value < 0) throw ApiError.badRequest(`${label} can't be negative`);
  if (value > max) throw ApiError.badRequest(`${label} is too large`);
  return Math.round(value * 100) / 100;
}
