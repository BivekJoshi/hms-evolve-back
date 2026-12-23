import { ApiError } from './ApiError.js';
import { headingKey, isSheetError } from './csvFile.js';
import { isDay, localDay } from './localTime.js';
import { bsToAd, MAX_BS_YEAR, MIN_BS_YEAR } from './nepaliDate.js';
import { toPlainDigits } from './search.js';

/**
 * What a cell of a spreadsheet means. People and programs write one thing in many ways;
 * these turn it into what the app's own forms send, and the readers of the forms check it
 * (readBody.js). What can be meant in two ways is never guessed: it is refused, or asked.
 */

const wrong = (message) => {
  throw ApiError.badRequest(message);
};
const show = (text) => `“${text.length > 40 ? `${text.slice(0, 40)}…` : text}”`;

const ONLY_DASHES = /^[-–—.]+$/;
const NOTHING = /^(0+|n\/?a|nil|null|none|no|not (available|known)|unknown|छैन)$/i;
/** 9.841E+09: Excel shortened a long number, and saved it like that. */
const SHORTENED = /^\d([.,]\d+)?E\+\d+$/i;

function readCode(text) {
  if (ONLY_DASHES.test(text) || NOTHING.test(text)) return '';
  if (SHORTENED.test(text)) wrong(`Excel shortened this number to ${text}, and the rest of it is lost. Widen the column there, format it as Text and type the number again.`);
  return /^\d{7,}\.0+$/.test(text) ? text.replace(/\.0+$/, '') : text;
}

const CURRENCY = /^(npr|nrs|rs|रु|रू|₹)[.\s]*|[\s]*(npr|nrs|rs|रु|रू|\/-|\/=|-\/)\.?$/giu;
const GROUPED = { ',': /^\d{1,3}(,\d{2,3})*,\d{3}$/, '.': /^\d{1,3}(\.\d{3})+$/ };

/**
 * A number, with its currency and the marks between thousands taken off. Where the region
 * writes 12,50 the file has semicolons between its columns; there, 1.200 may be either.
 */
function readNumber(text, { separator }) {
  if (ONLY_DASHES.test(text)) return '';
  const plain = toPlainDigits(text).replace(CURRENCY, '').replace(/[\s\u00a0\u202f'’]/g, '');
  const [, minus, digits] = /^([-−]?)(\d[\d.,]*)$/.exec(plain) ?? [];
  if (SHORTENED.test(plain)) wrong(`Excel shortened this number to ${text}. Format the column there as a number and save again.`);
  if (!digits) wrong(`${show(text)} is not a number`);
  let number = digits;
  const comma = digits.lastIndexOf(',');
  const dot = digits.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    const [thousands, decimal] = comma < dot ? [',', '.'] : ['.', ','];
    const [whole, rest, more] = digits.split(decimal);
    if (more !== undefined || rest.includes(thousands) || !GROUPED[thousands].test(whole)) wrong(`${show(text)} is not a number`);
    number = `${whole.replaceAll(thousands, '')}.${rest}`;
  } else if (comma >= 0 || dot >= 0) {
    const mark = comma >= 0 ? ',' : '.';
    const [whole, rest, more] = digits.split(mark);
    const mayBeThousands = GROUPED[mark].test(digits) && !digits.startsWith('0');
    if (more === undefined && mayBeThousands && separator === ';') wrong(`${show(text)} can be ${whole}${rest} or ${whole} and a bit. Write it without a mark between the thousands.`);
    if (mayBeThousands && (mark === ',' || more !== undefined)) number = digits.replaceAll(mark, '');
    else if (more === undefined && (mark === '.' || rest.length <= 2 || whole === '0')) number = `${whole}.${rest}`;
    else wrong(`${show(text)} is not a number`);
  }
  return Number(`${minus ? '-' : ''}${number}`);
}

/** One number or several in a cell. */
function readPhoneCell(text) {
  for (const part of text.split(/[,;/]/)) readCode(part.trim());
  return readCode(text);
}

const YES = new Set(['yes', 'y', 'true', '1', 'हो', 'छ'].map(headingKey));
const NO = new Set(['no', 'n', 'false', '0', 'होइन', 'छैन'].map(headingKey));
function readFlagCell(text) {
  const key = headingKey(text);
  if (YES.has(key)) return true;
  if (NO.has(key)) return false;
  if (ONLY_DASHES.test(text)) return '';
  return wrong(`${show(text)} is neither Yes nor No`);
}

/** `choices`: `{ TABLET: ['Tablet', 'tab'] }`; the first is the word that is written. */
function readChoiceCell(text, { choices }) {
  if (ONLY_DASHES.test(text)) return '';
  const key = headingKey(text);
  const [value] = Object.entries(choices).find(([code, words]) => headingKey(code) === key || words.some((word) => headingKey(word) === key)) ?? [];
  return value ?? wrong(`${show(text)} is not known. Write one of: ${Object.values(choices).map(([word]) => word).join(', ')}`);
}

function readBloodGroup(text) {
  if (ONLY_DASHES.test(text) || NOTHING.test(text)) return '';
  const [, group, sign] = /^(A|B|AB|O|0)\s*(?:RH)?\s*\(?\s*(\+|-|−|–|POS|NEG|P|N)\s*(?:VE|ITIVE|ATIVE)?\s*\)?$/i.exec(text) ?? [];
  if (!group) wrong(`${show(text)} is not a blood group. Write it like A+ or O-`);
  return `${group.toUpperCase().replace('0', 'O')}${/^(\+|P)/i.test(sign) ? '+' : '-'}`;
}

// -----------------------------------------------------------------------------
// Days
// -----------------------------------------------------------------------------

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const monthOf = (word) => MONTHS.findIndex((month) => month.startsWith(word.toLowerCase()) || (word.toLowerCase() === 'sept' && month === 'september')) + 1;
const two = (number) => String(number).padStart(2, '0');

const MIDNIGHT = /[T ]0?0:00(:00(\.0+)?)?( ?AM)?Z?$|[T ]12:00(:00)? ?AM$/i;
const dayText = (text) => toPlainDigits(text).replace(MIDNIGHT, '').trim();

/** "4/5/1990", which may be the 4th of May or the 5th of April: `[4, 5, 1990]`, or null. */
function twoWays(text) {
  const [, first, second, year] = /^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4})$/.exec(dayText(text)) ?? [];
  return year ? [Number(first), Number(second), Number(year)] : null;
}

/**
 * Whether the days of a column have the day or the month first: `'DMY'`, `'MDY'`, `'ASK'`
 * when each of them fits both, or null when none is written that way. One that fits only one
 * order tells it for all: a spreadsheet writes a whole column alike.
 */
export function findOrder(texts) {
  let days = 0;
  let months = 0;
  let either = null;
  for (const text of texts) {
    const parts = twoWays(text);
    if (!parts) continue;
    if (parts[0] > 12 && parts[1] <= 12) days += 1;
    else if (parts[1] > 12 && parts[0] <= 12) months += 1;
    else if (parts[0] <= 12 && parts[0] !== parts[1]) either ??= text;
  }
  if (!either) return days || months ? { order: days >= months ? 'DMY' : 'MDY', isMixed: days > 0 && months > 0 } : null;
  if (days && months) return { order: 'ASK', example: either, isMixed: true };
  return { order: days ? 'DMY' : months ? 'MDY' : 'ASK', example: either };
}

/** `[year, month, day]` of a cell, with 0 for a day that isn't there. */
function readParts(text, order, yearOf) {
  const plain = dayText(text);
  let match = /^(\d{4})[/.\- ](\d{1,2})[/.\- ](\d{1,2})$/.exec(plain);
  if (match) return match.slice(1).map(Number);
  match = twoWays(plain);
  if (match) {
    const [day, month] = order === 'MDY' ? [match[1], match[0]] : match;
    return [match[2], month, day];
  }
  match = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]*([a-z]{3,9})[\s\-/.,]*(\d{4}|\d{2})$/i.exec(plain); // 5-Apr-1990
  if (match && monthOf(match[2])) return [yearOf(match[3]), monthOf(match[2]), Number(match[1])];
  match = /^([a-z]{3,9})[\s\-/.]*(\d{1,2})(?:st|nd|rd|th)?[\s,]+(\d{4})$/i.exec(plain); // April 5, 1990
  if (match && monthOf(match[1])) return [Number(match[3]), monthOf(match[1]), Number(match[2])];
  match = /^([a-z]{3,9})[\s\-/.,]*(\d{4}|\d{2})$/i.exec(plain); // May-27, as Excel writes 05/2027
  if (match && monthOf(match[1])) return [yearOf(match[2]), monthOf(match[1]), 0];
  match = /^(\d{1,2})[/\-.](\d{4})$/.exec(plain);
  if (match) return [Number(match[2]), Number(match[1]), 0];
  match = /^(\d{1,2})[/-](\d{2})$/.exec(plain); // 05/27, as it is printed on a pack
  if (match) return [yearOf(match[2]), Number(match[1]), 0];
  match = /^(\d{4})[/\-.](\d{1,2})$/.exec(plain);
  if (match) return [Number(match[1]), Number(match[2]), 0];
  if (/^\d{5}$/.test(plain)) wrong(`${plain} is how Excel counts days. Format the column there as a date and save again.`);
  return wrong(`${show(text)} is not a date. Write it like 1990-04-25`);
}

const FURTHEST = 40; // years: nothing on a shelf keeps so long, and a Nepali year is 57 ahead
const lastDayOf = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** `monthIsEnough`: an expiry date often has no day; it is the last one of the month then. */
function readDayCell(text, { order, monthIsEnough = false }) {
  if (ONLY_DASHES.test(text) || NOTHING.test(text) || /^0+[/-]0+[/-]0+$/.test(text)) return '';
  const yearOf = (year) => (year.length === 4 ? Number(year) : monthIsEnough ? 2000 + Number(year) : wrong(`In ${show(text)} the year has two digits. Write all four, like 1990-04-25`));
  const [year, month, day] = readParts(text, order, yearOf);
  if (!day && !monthIsEnough) wrong(`${show(text)} has no day. Write it like 1990-04-25`);
  const value = `${year}-${two(month)}-${two(day || (month >= 1 && month <= 12 ? lastDayOf(year, month) : 0))}`;
  if (!isDay(value)) wrong(`${show(text)} is not a real date${/^\d{1,2}[/.\- ]\d{1,2}[/.\- ]\d{4}$/.test(dayText(text)) ? `, read with the ${order === 'MDY' ? 'month' : 'day'} first` : ''}`);
  if (monthIsEnough && year > Number(localDay().slice(0, 4)) + FURTHEST) wrong(`${show(text)} is more than ${FURTHEST} years ahead. If it is a Nepali date, write the English one.`);
  return value;
}

/** A Nepali date, as the English one it is. */
function readNepaliDay(text, { order }) {
  if (ONLY_DASHES.test(text) || NOTHING.test(text)) return '';
  const [year, month, day] = readParts(text, order, () => wrong(`${show(text)} is not a Nepali date. Write it like 2047-01-25`));
  if (year < MIN_BS_YEAR || year > MAX_BS_YEAR) wrong(`${show(text)}: the Nepali calendar here goes from ${MIN_BS_YEAR} to ${MAX_BS_YEAR}. Write the English date in the column “Date of birth”.`);
  try {
    return bsToAd(year, month, day);
  } catch {
    return wrong(`${show(text)} is not a day of the Nepali calendar`);
  }
}

const yearsOf = (texts) => texts.map((text) => Number(/(?:^|\D)(\d{4})(?:\D|$)/.exec(dayText(text))?.[1])).filter(Boolean);

/** Whether days of birth said to be Nepali look like English ones: in the Nepali calendar everybody younger than 57 or so was born in a year still to come here. */
export function looksEnglish(texts) {
  const years = yearsOf(texts);
  return years.length >= 2 && years.every((year) => year <= Number(localDay().slice(0, 4)));
}

/** Whether days said to be English look like Nepali ones: such a year is still to come. */
export function looksNepali(texts) {
  const years = yearsOf(texts);
  const thisYear = Number(localDay().slice(0, 4));
  const ahead = years.filter((year) => year > thisYear && year <= MAX_BS_YEAR).length;
  return ahead >= 2 && ahead * 20 >= years.length;
}

const OLDEST = 126;
/** "35", "35 yrs", "8 months": the first of January of the year they were born in. */
function readAge(text) {
  if (ONLY_DASHES.test(text) || /^(n\/?a|unknown)$/i.test(text)) return '';
  const [, number, unit = 'y'] = /^(\d{1,3})\s*(y|yr|yrs|years?|m|mths?|months?|d|days?|वर्ष|बर्ष|महिना|दिन)?\.?$/iu.exec(toPlainDigits(text)) ?? [];
  if (!number) wrong(`${show(text)} is not an age in years`);
  const today = localDay();
  let year = Number(today.slice(0, 4));
  if (/^(y|व|ब)/i.test(unit)) year -= Number(number);
  else year = new Date(Date.parse(today) - Number(number) * (/^(m|म)/i.test(unit) ? 30.44 : 1) * 86_400_000).getUTCFullYear();
  if (Number(today.slice(0, 4)) - year > OLDEST) wrong(`${show(text)} is not an age in years`);
  return `${year}-01-01`;
}

const READERS = {
  text: (text) => text,
  code: readCode,
  phone: readPhoneCell,
  number: readNumber,
  flag: readFlagCell,
  choice: readChoiceCell,
  bloodGroup: readBloodGroup,
  day: readDayCell,
  nepaliDay: readNepaliDay,
  age: readAge,
};

/** The value of a cell for the app's own readers; '' when there is none. `more` is what is known about the file. */
export function readCell(column, text, more) {
  if (!text) return '';
  if (isSheetError(text)) wrong(`The spreadsheet wrote an error here: ${text}`);
  return READERS[column.type ?? 'text'](text, { ...column, ...more });
}
