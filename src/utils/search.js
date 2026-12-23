/** What people type into a search box, as the database can look for it. */

import { isId } from './readBody.js';

const NEPALI_ZERO = 0x0966;

/** With Nepali digits written as ordinary ones. */
export const toPlainDigits = (text) => text.replace(/[०-९]/g, (digit) => String(digit.codePointAt(0) - NEPALI_ZERO));

/** The words of it. `%`, `_` and `\` mean something to the database, so they are marked as ordinary letters. */
export const searchWords = (text) => text.split(/\s+/).filter(Boolean).map((word) => word.replace(/[\\%_]/g, '\\$&'));

/** A patient's number as it is typed or scanned from a wristband: "123", "#123" or "No. 123". Null for anything else. */
export function toPatientNo(text) {
  const [, digits] = /^(?:#|no\.?)?\s*(\d{1,10})$/i.exec(toPlainDigits(String(text ?? '')).trim()) ?? [];
  return isId(Number(digits)) ? Number(digits) : null;
}

/** Whether they said that it is a patient's number, and not a piece of a phone number. */
export const isMarkedNo = (text) => toPatientNo(text) !== null && !/^\s*[\d०-९]/.test(String(text));

const NUMBER_ONLY = /^[+\d\s().-]+$/;

/**
 * A phone number in the one form it is kept in: its digits, without the country code of
 * Nepal. Another country's number keeps its "+". Null when there is more in it than a number.
 */
export function toPhone(text) {
  const typed = toPlainDigits(text).trim();
  if (!NUMBER_ONLY.test(typed)) return null;
  const digits = typed.replace(/(?!^\+)\D/g, '');
  // After the country code a landline has lost the 0 in front: +977 1 441 2345 is 01 441 2345.
  return digits.replace(/^(?:\+|00)?977(\d{8,10})$/, (all, rest) => (rest.length === 8 ? `0${rest}` : rest));
}
