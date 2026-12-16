import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { newDoctor, newHospital, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `hr-test-${++keys}`;
const HR = '/hospital/hr';
const today = localDay();
const soon = (days) => moveDay(today, days);
const ago = (hours) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
const statuses = (answers) => answers.map((answer) => answer.status).sort();
const november = () => ({ fromDay: '2026-11-01', toDay: '2026-11-30', requestKey: key() });
const on = (day, time) => `2026-11-${day}T${time}:00+05:45`;

async function hire(admin, staff, salary, job = {}) {
  await admin.put(`${HR}/people/${staff.id}/job`, { jobTitle: 'Nurse', kind: 'FULL_TIME', joinedOn: '2024-01-01', ...job });
  if (salary) assert.equal((await admin.post(`${HR}/people/${staff.id}/salaries`, { effectiveFrom: '2024-01-01', basis: 'MONTHLY', ...salary })).status, 201);
}

test('leave: asked, answered by someone else, and a doctor’s calendar follows', async () => {
  const { admin, adminId } = await newHospital();
  const doctor = await newDoctor(admin);
  const { leaveType } = await admin.post(`${HR}/leave-types`, { name: 'Home', isPaid: true, daysPerYear: 12 });
  const ask = (who, more) => who.post(`${HR}/me/leave`, { leaveTypeId: leaveType.id, fromDay: soon(3), toDay: soon(5), requestKey: key(), ...more });
  const day = soon(4);
  const slots = async () => (await admin.get(`/hospital/doctors/${doctor.id}/slots?day=${day}`)).slots.length;
  assert.equal(await slots(), 8);

  const both = await Promise.all([ask(doctor.me), ask(doctor.me)]);
  assert.deepEqual(statuses(both), [201, 409]);
  const { rows: [leave] } = await admin.get(`${HR}/leave?status=ASKED`);
  assert.deepEqual([leave.days, leave.person.role], [3, 'DOCTOR']);
  assert.equal((await doctor.me.post(`${HR}/leave/${leave.id}/decide`, { approve: true })).status, 403);
  assert.equal((await admin.post(`${HR}/leave/${leave.id}/decide`, { approve: false })).status, 400); // say why

  await admin.post(`${HR}/roster`, { staffIds: [doctor.id], days: [day], start: '09:00', end: '11:00' });
  const approved = await admin.post(`${HR}/leave/${leave.id}/decide`, { approve: true });
  assert.match(approved.message, /Still planned in that time: 1 shift/);
  assert.equal(await slots(), 0);
  assert.equal((await admin.post(`${HR}/leave/${leave.id}/decide`, { approve: true })).code, 'WRONG_STATUS');
  assert.equal((await admin.post(`${HR}/roster`, { staffIds: [doctor.id], days: [soon(5)], start: '09:00', end: '11:00' })).code, 'ON_LEAVE');

  const { work } = await doctor.me.post(`${HR}/me/leave/${leave.id}/cancel`);
  assert.equal(work.balances[0].left, 12);
  assert.equal(await slots(), 8);

  // An admin's own leave needs another admin, and one written down for someone counts at once.
  await ask(admin);
  const own = (await admin.get(`${HR}/leave?status=ASKED`)).rows.find((row) => row.userId === adminId);
  assert.equal((await admin.post(`${HR}/leave/${own.id}/decide`, { approve: true })).status, 403);
  assert.equal((await admin.post(`${HR}/leave`, { staffId: doctor.id, leaveTypeId: leaveType.id, fromDay: today, isHalfDay: true, requestKey: key() })).status, 201);
  const year = Number(today.slice(0, 4));
  const { person } = await admin.put(`${HR}/people/${doctor.id}/allowance`, { leaveTypeId: leaveType.id, year, days: 15.5 });
  assert.deepEqual([person.leave[0].used, person.leave[0].left], [0.5, 15]);
});

test('roster: nights, no double shifts, and copying a week', async () => {
  const { admin } = await newHospital();
  const [a, b] = [await newStaff(admin, 'NURSE'), await newStaff(admin, 'NURSE')];
  const add = (body) => admin.post(`${HR}/roster`, { staffIds: [a.id, b.id], days: ['2027-01-04', '2027-01-05'], start: '20:00', end: '06:00', ...body });
  assert.equal((await add()).count, 4);
  assert.equal((await add({ staffIds: [a.id], days: ['2027-01-05'], start: '05:00', end: '09:00' })).code, 'HAS_SHIFT'); // the night isn't over
  assert.equal((await add({ staffIds: [a.id], days: ['2027-01-05', '2027-01-08'], start: '05:00', end: '09:00' })).code, 'HAS_SHIFT');
  assert.equal((await add({ staffIds: [a.id], days: ['2027-01-05'], start: '06:00', end: '09:00' })).status, 201);
  const { roster } = await admin.get(`${HR}/roster?day=2027-01-06`);
  assert.deepEqual([roster.from, roster.shifts.length, roster.shifts[0].day], ['2027-01-03', 5, '2027-01-04']);

  await add({ staffIds: [b.id], days: ['2027-01-11'], start: '19:00', end: '21:00' });
  const copy = await admin.post(`${HR}/roster/copy`, { from: '2027-01-06', to: '2027-01-12' });
  assert.deepEqual([copy.copied, copy.skipped], [4, 1]);
  assert.deepEqual([(await admin.post(`${HR}/roster/copy`, { from: '2027-01-06', to: '2027-01-12' })).copied], [0]);
  assert.equal((await a.me.get(`${HR}/roster`)).status, 403);
});

test('attendance: one press each way, corrected with a reason', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  const press = (isHere) => nurse.me.post(`${HR}/me/clock`, { isHere });
  await Promise.all([press(true), press(true)]);
  assert.equal(await prisma.attendance.count({ where: { userId: nurse.id } }), 1);
  assert.ok((await press(true)).work.hereSince);
  assert.equal((await press(false)).work.hereSince, null);

  const entry = await prisma.attendance.findFirst({ where: { userId: nurse.id } });
  assert.equal((await admin.post(`${HR}/attendance`, { staffId: nurse.id, cameAt: ago(1), leftAt: ago(-1), note: 'x' })).status, 400);
  assert.equal((await admin.post(`${HR}/attendance`, { staffId: nurse.id, cameAt: ago(1), leftAt: new Date().toISOString(), note: 'x' })).code, 'HAS_ENTRY');
  const correct = () => admin.post(`${HR}/attendance/${entry.id}/correct`, { cameAt: ago(3), leftAt: ago(1), reason: 'The network was down' });
  assert.deepEqual(statuses(await Promise.all([correct(), correct()])), [200, 409]);
  const { attendance } = await admin.get(`${HR}/attendance?day=${localDay(new Date(ago(3)))}`);
  const [shown] = attendance.people.find((person) => person.id === nurse.id).entries;
  assert.deepEqual([shown.isCorrected, shown.note], [true, 'The network was down']);

  // Forgot to press the button yesterday: today begins afresh.
  await prisma.attendance.create({ data: { hospitalId: entry.hospitalId, userId: nurse.id, cameAt: new Date(ago(30)), enteredById: nurse.id } });
  assert.ok((await press(true)).work.hereSince > ago(1));
});

test('payroll: worked out from salary, leave and attendance, then settled and paid once', async () => {
  const { admin } = await newHospital();
  const [monthly, hourly, late, unset] = [await newStaff(admin, 'NURSE', 'A'), await newStaff(admin, 'STAFF', 'B'), await newStaff(admin, 'NURSE', 'C'), await newStaff(admin, 'NURSE', 'D')];
  const accountant = (await newStaff(admin, 'ACCOUNTANT')).me;
  await hire(admin, monthly, { amount: 30000, lines: [{ name: 'Tax', kind: 'DEDUCTION', isPercent: true, amount: 1 }] });
  await hire(admin, hourly, { amount: 200, basis: 'HOURLY' });
  await hire(admin, late, { amount: 30000 }, { joinedOn: '2026-11-16' });
  await hire(admin, unset);
  await admin.post(`${HR}/people/${monthly.id}/salaries`, { effectiveFrom: '2026-12-01', basis: 'MONTHLY', amount: 99999 }); // not yet
  const { leaveType } = await admin.post(`${HR}/leave-types`, { name: 'Unpaid', isPaid: false });
  await admin.post(`${HR}/leave`, { staffId: monthly.id, leaveTypeId: leaveType.id, fromDay: '2026-11-29', toDay: '2026-12-02', requestKey: key() });
  await admin.post(`${HR}/attendance`, { staffId: hourly.id, cameAt: on('03', '08:00'), leftAt: on('03', '16:30'), note: 'Paper' });

  assert.equal((await accountant.get(`${HR}/people/${monthly.id}`)).status, 403);
  assert.equal((await accountant.post(`${HR}/payroll`, { fromDay: '2026-11-01', toDay: '2026-11-07', requestKey: key() })).status, 400);
  const body = november();
  const made = await Promise.all([accountant.post(`${HR}/payroll`, body), accountant.post(`${HR}/payroll`, body)]);
  assert.equal(made[0].payroll.id, made[1].payroll.id);
  const { payroll } = made[0];
  const nets = (run) => run.payslips.map((slip) => slip.net);
  assert.deepEqual(nets(payroll), [28000 - 280, 1700, 15000]);
  assert.deepEqual(payroll.leftOut, [{ id: unset.id, name: 'D', why: 'NO_SALARY' }]);
  assert.equal((await accountant.post(`${HR}/payroll`, november())).code, 'NOBODY_TO_PAY'); // nobody twice

  const url = `${HR}/payroll/${payroll.id}`;
  assert.equal((await accountant.put(`${url}/people/${hourly.id}`, { extras: [{ name: 'Advance', kind: 'DEDUCTION', amount: 2000 }] })).payroll.payslips[1].net, -300);
  assert.equal((await accountant.post(`${url}/finish`)).code, 'BELOW_ZERO');
  await accountant.put(`${url}/people/${hourly.id}`, { extras: [{ name: 'Advance', kind: 'DEDUCTION', amount: 700 }] });
  await admin.post(`${HR}/attendance`, { staffId: hourly.id, cameAt: on('04', '08:00'), leftAt: on('04', '10:00'), note: 'Paper' });
  assert.equal((await accountant.post(`${url}/finish`)).code, 'TOTAL_CHANGED');
  assert.equal((await monthly.me.get(`${HR}/me`)).work.payslips.length, 0);
  const finished = await accountant.post(`${url}/finish`);
  assert.deepEqual([finished.payroll.status, ...nets(finished.payroll)], ['FINAL', 27720, 1400, 15000]);
  assert.equal((await monthly.me.get(`${HR}/me`)).work.payslips[0].net, 27720);
  assert.equal((await accountant.put(`${url}/people/${hourly.id}`, { extras: [] })).code, 'WRONG_STATUS');
  await assert.rejects(prisma.payslip.updateMany({ where: { runId: payroll.id }, data: { net: 1, gross: 1, deductions: 0 } }), /cannot be changed/);

  const payslipIds = finished.payroll.payslips.map((slip) => slip.id);
  const pay = (ids) => accountant.post(`${url}/payments`, { payslipIds: ids, method: 'BANK_TRANSFER', reference: 'Sheet 4' });
  await Promise.all([pay(payslipIds.slice(0, 2)), pay(payslipIds)]);
  assert.equal(await prisma.salaryPayment.count(), 3);
  assert.equal((await accountant.post(`${url}/cancel`, { reason: 'x' })).code, 'ALREADY_PAID');
  const paid = (await accountant.get(url)).payroll;
  assert.equal(paid.totals.unpaid, 0);
  await accountant.post(`${url}/payments/${paid.payslips[0].payment.id}/cancel`, { reason: 'Account closed' });
  assert.equal((await accountant.get(`${HR}/payroll`)).rows[0].totals.unpaid, 27720);
});
