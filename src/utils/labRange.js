import { localDay } from './localTime.js';

/**
 * Judging a lab result. The frontend has judge() as well (helper/labRange.js), to
 * warn while typing; what is stored is decided here.
 */

/** Under this age the children's range counts. */
const CHILD_UNTIL = 14;

function isChild(dateOfBirth) {
  if (!dateOfBirth) return false;
  const birthday = `${Number(dateOfBirth.slice(0, 4)) + CHILD_UNTIL}${dateOfBirth.slice(4)}`;
  return localDay() < birthday;
}

const toNumber = (value) => (value === null ? null : Number(value));

/**
 * The normal range of a test part for this patient: `{ low, high }`, either may be
 * null. A child without a children's range has none, rather than an adult's; nor
 * does someone whose gender decides between two different ranges and isn't known.
 */
export function rangeFor(part, patient) {
  const range = (group) => ({ low: toNumber(part[`${group}Low`]), high: toNumber(part[`${group}High`]) });
  if (part.isText) return { low: null, high: null };
  if (isChild(patient.dateOfBirth)) return range('child');
  const men = range('men');
  const women = range('women');
  if (patient.gender === 'MALE') return men;
  if (patient.gender === 'FEMALE') return women;
  return men.low === women.low && men.high === women.high ? men : { low: null, high: null };
}

/** A number as labs write them: "12.5", "1,50,000", "<0.1", ">100". Null when it isn't one. */
export function readNumber(text) {
  const match = /^([<>]?)\s*(-?\d+(?:\.\d+)?)$/.exec(text.replace(/,/g, '').trim());
  return match && { sign: match[1], number: Number(match[2]), text: `${match[1]}${match[2]}` };
}

/** NORMAL, LOW, HIGH or UNUSUAL; null when there is nothing to judge by. */
export function judge(value, { isText, normalText, low, high }) {
  if (isText) {
    if (!normalText) return null;
    return value.trim().toLowerCase() === normalText.trim().toLowerCase() ? 'NORMAL' : 'UNUSUAL';
  }
  const reading = readNumber(value);
  if (!reading || (low === null && high === null)) return null;
  const { sign, number } = reading;
  if (sign === '<') {
    if (low !== null && number <= low) return 'LOW';
    return (low === null || low <= 0) && (high === null || number <= high) ? 'NORMAL' : null;
  }
  if (sign === '>') {
    if (high !== null && number >= high) return 'HIGH';
    return high === null && number >= low ? 'NORMAL' : null;
  }
  if (low !== null && number < low) return 'LOW';
  return high !== null && number > high ? 'HIGH' : 'NORMAL';
}

/** Whether a doctor has to hear of it at once: at or beyond the test's critical limits, or one of its critical answers ("Positive, Growth seen"). */
export function isCritical(value, { isText, criticalText, criticalLow, criticalHigh }) {
  if (isText) {
    const answers = (criticalText ?? '').split(',').map((answer) => answer.trim().toLowerCase()).filter(Boolean);
    return answers.includes(value.trim().toLowerCase());
  }
  const reading = readNumber(value);
  if (!reading) return false;
  const [low, high] = [toNumber(criticalLow), toNumber(criticalHigh)];
  return (reading.sign !== '>' && low !== null && reading.number <= low) || (reading.sign !== '<' && high !== null && reading.number >= high);
}
