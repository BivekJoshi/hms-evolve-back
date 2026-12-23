import { toPaisa, toRupees } from './billMath.js';
import { daysBetween } from './localTime.js';

/**
 * What someone earns in a run, worked out in paisa. No tax table is built in: tax and
 * social security are deductions the hospital enters on the salary or the payslip.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Days from one to another, both included: 1 for the same day. */
export const countDays = (from, to) => Math.max(0, daysBetween(from, to) + 1);

/** How many days of a leave fall inside a period. Half a day counts half. */
export function leaveDaysWithin({ fromDay, toDay, isHalfDay }, from, to) {
  const days = countDays(fromDay > from ? fromDay : from, toDay < to ? toDay : to);
  return isHalfDay ? days / 2 : days;
}

/** "2026-12-15" moved by some days. */
export const moveDay = (day, count) => new Date(Date.parse(day) + count * DAY_MS).toISOString().slice(0, 10);

/** "2026-08-31" and 6 months on is "2027-02-28": the last day where the month is shorter. */
export function moveMonths(day, count) {
  const date = new Date(`${day}T00:00:00Z`);
  const month = date.getUTCMonth() + count;
  const last = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(date.getUTCFullYear(), month, Math.min(date.getUTCDate(), last))).toISOString().slice(0, 10);
}

/**
 * A payslip's lines and totals, in rupees.
 *
 * `salary` is `{ basis, amount, lines }`. A monthly salary and fixed allowances are
 * paid for the share of the period that was employed and not on unpaid leave; a daily
 * or hourly wage is paid for what was worked. Percentages are of that basic pay. Fixed
 * deductions come off whole. `extras` are added as they are, and so is `feeShare`, a doctor's
 * share of the fees; somebody may be paid by that alone, and then `salary` is null.
 */
export function workOutPay({ salary, periodDays, employedDays, unpaidDays, daysWorked, hoursWorked, extras = [], feeShare = 0 }) {
  const share = Math.max(0, employedDays - unpaidDays) / periodDays;
  const rate = toPaisa(salary?.amount ?? 0);
  const basic = Math.round({ MONTHLY: rate * share, DAILY: rate * daysWorked, HOURLY: rate * hoursWorked }[salary?.basis ?? 'MONTHLY']);

  const lines = salary ? [{ name: 'Basic pay', kind: 'EARNING', paisa: basic }] : [];
  for (const line of salary?.lines ?? []) {
    const fixed = toPaisa(line.amount) * (line.kind === 'EARNING' ? share : Number(share > 0));
    lines.push({ name: line.name, kind: line.kind, paisa: Math.round(line.isPercent ? (basic * line.amount) / 100 : fixed) });
  }
  if (feeShare > 0) lines.push({ name: 'Share of fees', kind: 'EARNING', isShare: true, paisa: toPaisa(feeShare) });
  for (const extra of extras) lines.push({ ...extra, paisa: toPaisa(extra.amount) });

  const sum = (kind) => lines.reduce((total, line) => total + (line.kind === kind ? line.paisa : 0), 0);
  const [gross, deductions, employer] = ['EARNING', 'DEDUCTION', 'EMPLOYER'].map(sum);
  return {
    lines: lines.slice(0, lines.length - extras.length).map(({ paisa, ...line }) => ({ ...line, amount: toRupees(paisa) })),
    gross: toRupees(gross),
    deductions: toRupees(deductions),
    net: toRupees(gross - deductions),
    employer: toRupees(employer),
  };
}
