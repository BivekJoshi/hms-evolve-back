import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countDays, leaveDaysWithin, workOutPay } from '../src/utils/payMath.js';

const monthly = { basis: 'MONTHLY', amount: 30000, lines: [{ name: 'Dress', kind: 'EARNING', isPercent: false, amount: 3000 }, { name: 'Fund', kind: 'DEDUCTION', isPercent: true, amount: 11 }, { name: 'Loan', kind: 'DEDUCTION', isPercent: false, amount: 500 }, { name: 'Fund, our share', kind: 'EMPLOYER', isPercent: true, amount: 20 }] };
const full = { periodDays: 30, employedDays: 30, unpaidDays: 0, daysWorked: 26, hoursWorked: 208 };
const totals = ({ gross, deductions, net, employer }) => [gross, deductions, net, employer];

test('a whole month: percentages are of the basic pay, and our share is not taken from theirs', () => {
  assert.deepEqual(totals(workOutPay({ salary: monthly, ...full })), [33000, 3800, 29200, 6000]);
});

test('part of a month: pay and allowances shrink alike, a loan comes off whole', () => {
  const pay = workOutPay({ salary: monthly, ...full, employedDays: 16, unpaidDays: 1 });
  assert.deepEqual(totals(pay), [16500, 1650 + 500, 14350, 3000]);
  assert.deepEqual(totals(workOutPay({ salary: monthly, ...full, employedDays: 2, unpaidDays: 2 })), [0, 0, 0, 0]);
});

test('by the day and by the hour, with a line for this month only', () => {
  const wage = { basis: 'DAILY', amount: 1200, lines: [] };
  const extras = [{ name: 'Festival', kind: 'EARNING', amount: 1000 }, { name: 'Advance', kind: 'DEDUCTION', amount: 200.5 }];
  const pay = workOutPay({ salary: wage, ...full, extras });
  assert.deepEqual(totals(pay), [26 * 1200 + 1000, 200.5, 26 * 1200 + 799.5, 0]);
  assert.equal(pay.lines.length, 1); // what was added by hand is kept apart
  assert.equal(workOutPay({ salary: { ...wage, basis: 'HOURLY', amount: 150.25 }, ...full, hoursWorked: 7.33 }).net, 1101.33);
});

test('days of leave inside a period', () => {
  assert.equal(countDays('2026-12-01', '2026-12-31'), 31);
  const leave = { fromDay: '2026-12-30', toDay: '2027-01-03', isHalfDay: false };
  assert.equal(leaveDaysWithin(leave, '2026-01-01', '2026-12-31'), 2);
  assert.equal(leaveDaysWithin(leave, '2027-01-01', '2027-12-31'), 3);
  assert.equal(leaveDaysWithin(leave, '2027-02-01', '2027-02-28'), 0);
  assert.equal(leaveDaysWithin({ fromDay: '2026-12-30', toDay: '2026-12-30', isHalfDay: true }, '2026-12-01', '2026-12-31'), 0.5);
});
