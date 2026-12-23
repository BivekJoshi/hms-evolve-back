import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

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

  // On the doctor's page it is only time away, and goes with the leave.
  const { doctor: { timeOff: [away] } } = await admin.get(`/hospital/doctors/${doctor.id}`);
  assert.deepEqual([away.isLeave, away.reason], [true, null]);
  assert.equal((await admin.delete(`/hospital/doctors/${doctor.id}/time-off/${away.id}`)).code, 'IS_LEAVE');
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

test('nobody changes anything before saying they are here, or after leaving', async () => {
  const { admin, hospitalId } = await newHospital();
  const { me: desk, id } = await newStaff(admin, 'RECEPTIONIST');
  const doctor = await newDoctor(admin);
  const patient = await newPatient(desk);
  const press = (who, isHere) => who.post(`${HR}/me/clock`, { isHere });
  const register = () => desk.post('/hospital/patients', { name: 'Mina', gender: 'FEMALE' });
  const refused = async (answer) => assert.deepEqual([(await answer).status, (await answer).code], [428, 'NOT_HERE']);

  assert.ok((await desk.get(`${HR}/me/clock`)).clock.hereSince);
  await press(desk, false);
  assert.equal((await desk.get(`${HR}/me/clock`)).clock.hereSince, null);

  // Every kind of change is refused, and nothing is written
  await refused(register());
  await refused(desk.put(`/hospital/patients/${patient.id}`, { name: 'Other', gender: 'FEMALE' }));
  assert.deepEqual([await prisma.patient.count({ where: { hospitalId } }), (await desk.get(`/hospital/patients/${patient.id}`)).patient.name], [1, patient.name]);

  // Looking, one's own leave and notes, notices and the account still work
  assert.equal((await desk.get('/hospital/patients')).status, 200);
  const { leaveType } = await admin.post(`${HR}/leave-types`, { name: 'Home', isPaid: true, daysPerYear: 12 });
  assert.equal((await desk.post(`${HR}/me/leave`, { leaveTypeId: leaveType.id, fromDay: soon(3), requestKey: key() })).status, 201);
  assert.equal((await desk.post(`${HR}/me/notes`, { text: 'Call the bank' })).status, 201);
  assert.equal((await desk.post('/hospital/notifications/read', {})).status, 200);
  assert.equal((await desk.patch('/auth/me', { name: 'Sita Rai' })).status, 200);

  // The admin and doctors are no exception. Checking medicines only looks, so it goes through to its own answer.
  await press(doctor.me, false);
  await refused(doctor.me.put('/hospital/appointments/1/consultation', {}));
  assert.notEqual((await doctor.me.post('/hospital/appointments/1/check-medicines', {})).status, 428);
  await press(admin, false);
  await refused(admin.post('/hospital/departments', { name: 'Eye' }));
  await refused(admin.delete('/hospital/letterhead/logo'));

  // Having forgotten to press it when leaving yesterday is not being here today
  await prisma.attendance.create({ data: { hospitalId, userId: id, cameAt: new Date(ago(19)), enteredById: id } });
  await refused(register());
  await press(desk, true);
  assert.equal((await register()).status, 201);
});

test('attendance: one press each way, corrected with a reason', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  const press = (isHere) => nurse.me.post(`${HR}/me/clock`, { isHere });
  await press(false); // newStaff() has pressed it already
  await Promise.all([press(true), press(true)]);
  assert.equal(await prisma.attendance.count({ where: { userId: nurse.id } }), 2);
  assert.ok((await press(true)).work.clock.hereSince);
  assert.equal((await press(false)).work.clock.hereSince, null);

  const entry = await prisma.attendance.findFirst({ where: { userId: nurse.id }, orderBy: { id: 'desc' } });
  assert.equal((await admin.post(`${HR}/attendance`, { staffId: nurse.id, cameAt: ago(1), leftAt: ago(-1), note: 'x' })).status, 400);
  assert.equal((await admin.post(`${HR}/attendance`, { staffId: nurse.id, cameAt: ago(1), leftAt: new Date().toISOString(), note: 'x' })).code, 'HAS_ENTRY');
  const correct = () => admin.post(`${HR}/attendance/${entry.id}/correct`, { cameAt: ago(3), leftAt: ago(1), reason: 'The network was down' });
  assert.deepEqual(statuses(await Promise.all([correct(), correct()])), [200, 409]);
  const { attendance } = await admin.get(`${HR}/attendance?day=${localDay(new Date(ago(3)))}`);
  const [shown] = attendance.people.find((person) => person.id === nurse.id).entries;
  assert.deepEqual([shown.isCorrected, shown.note], [true, 'The network was down']);

  // Forgot to press the button yesterday: today begins afresh.
  await prisma.attendance.create({ data: { hospitalId: entry.hospitalId, userId: nurse.id, cameAt: new Date(ago(30)), enteredById: nurse.id } });
  assert.ok((await press(true)).work.clock.hereSince > ago(1));
});

test('attendance written down for someone who is still here is not counted twice', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  const { attendance } = await admin.get(`${HR}/attendance`);
  const [entry] = attendance.people.find((person) => person.id === nurse.id).entries;
  await admin.post(`${HR}/attendance/${entry.id}/correct`, { cameAt: ago(5), reason: 'Came earlier' });
  const add = (more) => admin.post(`${HR}/attendance`, { staffId: nurse.id, note: 'Forgot', ...more });
  assert.equal((await add({ cameAt: ago(3), leftAt: ago(2) })).code, 'HAS_ENTRY');
  assert.equal((await add({ cameAt: ago(1) })).code, 'HAS_ENTRY'); // they could never leave
  assert.equal((await add({ cameAt: ago(7), leftAt: ago(6) })).status, 201);
  await nurse.me.post(`${HR}/me/clock`, { isHere: false });
  assert.equal((await nurse.me.get(`${HR}/me/clock`)).clock.hereSince, null);

  // And the other way round: since then they left and came back.
  assert.equal((await add({ cameAt: ago(8) })).code, 'HAS_ENTRY');
});

test('the attendance sheet of a month: who came, was late, stayed away or was on leave', async () => {
  const { admin } = await newHospital();
  const [nurse, guard] = [await newStaff(admin, 'NURSE', 'Anita'), await newStaff(admin, 'STAFF', 'Bir')];
  const days = (...numbers) => numbers.map((day) => `2026-11-${day}`);
  await admin.post(`${HR}/roster`, { staffIds: [nurse.id], days: days('02', '03', '04', '05', '06'), start: '09:00', end: '17:00' });
  const came = (who, day, from, until, more) => admin.post(`${HR}/attendance`, { staffId: who.id, cameAt: on(day, from), leftAt: until && on(day, until), note: 'Paper', ...more });
  await came(nurse, '02', '09:15', '17:00', { breakMinutes: 30 });
  await came(nurse, '03', '09:16', '13:00');
  await came(nurse, '03', '14:00', '17:00'); // late once, not twice
  await came(nurse, '07', '08:00', null); // not planned, and never closed
  await came(guard, '30', '20:00', '23:59');
  await admin.patch(`/hospital/staff/${guard.id}`, { isActive: false });
  const { leaveType } = await admin.post(`${HR}/leave-types`, { name: 'Sick', isPaid: true });
  const away = (fromDay, more) => admin.post(`${HR}/leave`, { staffId: nurse.id, leaveTypeId: leaveType.id, fromDay, requestKey: key(), ...more });
  await admin.delete(`${HR}/roster/${(await admin.get(`${HR}/roster?day=2026-11-05`)).roster.shifts.at(-1).id}`);
  await away('2026-11-05', { isHalfDay: true });
  await away('2026-11-29', { toDay: '2026-12-02' });

  const { sheet } = await admin.get(`${HR}/attendance/sheet?from=2026-11-01&to=2026-11-30`);
  assert.equal(sheet.days.length, 30);
  const row = (id) => sheet.people.find((person) => person.id === id);
  const { marks, ...anita } = row(nurse.id);
  assert.deepEqual(anita, { id: nurse.id, name: 'Anita', role: 'NURSE', jobTitle: null, daysPlanned: 4, daysWorked: 3, hoursWorked: 13.98, daysLate: 1, daysMissed: 1, daysOnLeave: 2.5, daysNotClosed: 1 });
  const there = (hours, isLate = false) => ({ hours, isLate, isHere: false });
  assert.deepEqual(marks.slice(0, 8), [null, there(7.25), there(6.73, true), { isMissed: true }, { leave: 'Sick' }, null, there(null), null]);
  assert.deepEqual(marks.slice(-2), [{ leave: 'Sick' }, { leave: 'Sick' }]);
  assert.deepEqual([row(guard.id).daysWorked, row(guard.id).hoursWorked], [1, 3.98]); // has left since, but was there
  const { sheet: now } = await admin.get(`${HR}/attendance/sheet?from=${today}&to=${today}`);
  const { daysNotClosed, marks: [mark] } = now.people.find((person) => person.id === nurse.id);
  assert.deepEqual([daysNotClosed, mark.isHere], [0, true]); // newStaff() has pressed the button
  assert.equal((await admin.get(`${HR}/attendance/sheet?from=2026-12-01&to=2026-11-01`)).status, 400);
  assert.equal((await nurse.me.get(`${HR}/attendance/sheet`)).status, 403);
  assert.ok(!(await (await newHospital()).admin.get(`${HR}/attendance/sheet?from=2026-11-01&to=2026-11-30`)).sheet.people.some((person) => person.daysWorked));
});

test('breaks: nothing can be changed on one, leaving ends it, and it is not time worked', async () => {
  const { admin, hospitalId } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  const press = (isHere) => nurse.me.post(`${HR}/me/clock`, { isHere });
  const rest = (onBreak) => nurse.me.post(`${HR}/me/break`, { onBreak });
  const register = () => nurse.me.post('/hospital/patients', { name: 'Mina', gender: 'FEMALE' });
  const breaks = () => prisma.attendanceBreak.findMany({ where: { attendance: { userId: nurse.id } }, orderBy: { id: 'asc' } });

  assert.equal((await nurse.me.post(`${HR}/me/break`, {})).status, 400);
  await Promise.all([rest(true), rest(true)]);
  assert.equal((await breaks()).length, 1);
  assert.ok((await nurse.me.get(`${HR}/me/clock`)).clock.breakSince);
  const refused = await register();
  assert.deepEqual([refused.status, refused.code], [428, 'ON_BREAK']);
  assert.equal((await nurse.me.post(`${HR}/me/notes`, { text: 'Tea' })).status, 201);
  assert.equal((await rest(false)).work.clock.breakSince, null);
  assert.notEqual((await register()).status, 428);

  // Leaving ends the break too. Nobody who is not here can take one.
  await rest(true);
  const { clock } = (await press(false)).work;
  assert.deepEqual([clock.hereSince, clock.breakSince], [null, null]);
  const left = await prisma.attendance.findFirst({ where: { userId: nurse.id } });
  assert.deepEqual((await breaks()).map((item) => Boolean(item.endedAt)), [true, true]);
  assert.deepEqual((await breaks())[1].endedAt, left.leftAt);
  assert.deepEqual([(await rest(true)).status, (await rest(false)).status], [409, 200]);

  // Eight hours with a break of 45 minutes and another of 15 written by hand
  const cameAt = new Date(ago(30));
  const later = (minutes) => new Date(cameAt.getTime() + minutes * 60_000);
  const entry = await prisma.attendance.create({
    data: { hospitalId, userId: nurse.id, cameAt, leftAt: later(480), breakMinutes: 15, enteredById: nurse.id, breaks: { create: { startedAt: later(60), endedAt: later(105) } } },
  });
  const dayOf = async () => (await admin.get(`${HR}/attendance?day=${localDay(cameAt)}`)).attendance.people.find((person) => person.id === nurse.id);
  const shown = await dayOf();
  assert.deepEqual([shown.workedMinutes, shown.breakMinutes, shown.entries[0].breakMinutes], [420, 60, 60]);

  // Correcting the times keeps the breaks, unless the admin says how long they were
  const correct = (id, more) => admin.post(`${HR}/attendance/${id}/correct`, { cameAt, leftAt: later(540), reason: 'Stayed longer', ...more });
  const entryNow = async () => (await dayOf()).entries[0];
  await correct(entry.id);
  assert.deepEqual([(await dayOf()).workedMinutes, (await entryNow()).breakMinutes], [480, 60]);
  assert.equal((await correct((await entryNow()).id, { breakMinutes: 541 })).status, 400);
  assert.equal((await correct((await entryNow()).id, { breakMinutes: 30 })).status, 200);
  assert.deepEqual([(await dayOf()).workedMinutes, (await dayOf()).breakMinutes], [510, 30]);

  // Someone on a break whose coming is corrected stays on it
  await press(true);
  const { breakSince } = (await rest(true)).work.clock;
  const open = await prisma.attendance.findFirst({ where: { userId: nurse.id, leftAt: null, cancelledAt: null } });
  assert.equal((await admin.post(`${HR}/attendance/${open.id}/correct`, { cameAt: open.cameAt, reason: 'A minute off' })).status, 200);
  assert.equal((await nurse.me.get(`${HR}/me/clock`)).clock.breakSince, breakSince);
});

test('work day reports: written when leaving or after, and read by the admin', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE', 'Nira');
  const desk = await newStaff(admin, 'RECEPTIONIST', 'Bina');
  const doctor = await newDoctor(admin, { name: 'Anil' });
  const write = (who, more) => who.me.put(`${HR}/me/report`, { day: today, ...more });

  // Leaving brings it along, all or nothing
  const leave = (report) => nurse.me.post(`${HR}/me/clock`, { isHere: false, report: { day: today, ...report } });
  assert.equal((await leave({ rating: 'AWFUL' })).status, 400);
  assert.ok((await nurse.me.get(`${HR}/me/clock`)).clock.hereSince);
  const { clock } = (await leave({ text: '  Six dressings ', rating: 'OK' })).work;
  assert.deepEqual([clock.hereSince, clock.report.text, clock.report.rating, clock.report.blocker, clock.report.editedAt], [null, 'Six dressings', 'OK', null, null]);

  // Changed later, saved again as it is, and emptied
  assert.ok((await write(nurse, { text: 'Seven dressings', rating: 'DIFFICULT' })).work.clock.report.editedAt);
  assert.equal((await write(desk, { text: 'Forms' })).work.clock.report.editedAt, null);
  assert.equal((await write(desk, { text: 'Forms' })).work.clock.report.editedAt, null);
  assert.equal((await write(desk, { text: ' ' })).work.clock.report, null);
  assert.equal(await prisma.workReport.count({ where: { userId: desk.id } }), 0);
  for (const day of [soon(1), soon(-2), 'x']) assert.equal((await write(desk, { day, text: 'Late' })).status, 400);
  assert.equal((await write(desk, { day: soon(-1), text: 'Yesterday' })).status, 200);
  await Promise.all([write(doctor, { blocker: 'No gloves' }), write(doctor, { blocker: 'No gloves' })]);

  // The admin reads who is held up first, then the difficult day, then who wrote nothing
  const { reports: board } = await admin.get(`${HR}/reports`);
  assert.deepEqual(board.people.slice(0, 2).map((person) => [person.name, person.isHere, person.report.blocker ?? person.report.rating]), [['Anil', true, 'No gloves'], ['Nira', false, 'DIFFICULT']]);
  assert.deepEqual(board.people.slice(2).map((person) => person.report), [null, null]);
  assert.deepEqual((await admin.get(`${HR}/reports?day=${soon(-1)}`)).reports.people.map((person) => [person.name, person.workedMinutes, person.report.text]), [['Bina', 0, 'Yesterday']]);

  // A person's month, for themselves and the admin. Nobody else reads it, and the audit log says nothing of it.
  const month = soon(-1).slice(0, 7);
  const own = (await desk.me.get(`${HR}/me/reports?month=${month}`)).reports;
  assert.equal(own.days.find((item) => item.day === soon(-1)).report.text, 'Yesterday');
  assert.deepEqual((await admin.get(`${HR}/people/${desk.id}/reports?month=${month}`)).reports, own);
  assert.deepEqual((await desk.me.get(`${HR}/me/reports?month=2020-01`)).reports, { month: '2020-01', days: [] });
  for (const path of ['reports', `people/${nurse.id}/reports`]) assert.equal((await desk.me.get(`${HR}/${path}`)).status, 403);
  await new Promise((done) => { setTimeout(done, 200); });
  assert.ok(!JSON.stringify(await prisma.auditEntry.findMany({ where: { userId: { in: [nurse.id, desk.id, doctor.id] } } })).includes('dressings'));
});

test('the same salary sent twice is one salary', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  const salary = { amount: 30000, lines: [{ name: 'Dearness', kind: 'EARNING', isPercent: true, amount: 10 }] };
  await hire(admin, nurse, salary);
  await Promise.all([1, 2].map(() => hire(admin, nurse, salary)));
  assert.equal((await admin.get(`${HR}/people/${nurse.id}`)).person.salaries.length, 1);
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
  await admin.post(`${HR}/attendance`, { staffId: hourly.id, cameAt: on('03', '08:00'), leftAt: on('03', '17:00'), breakMinutes: 30, note: 'Paper' }); // a break is not paid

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

test('payroll: a draft says whose account is switched off, and the last day ends their pay', async () => {
  const { admin } = await newHospital();
  const gone = await newStaff(admin, 'NURSE', 'A');
  await hire(admin, gone, { amount: 30000 });
  await hire(admin, await newStaff(admin, 'NURSE', 'B'), { amount: 30000 });
  await admin.patch(`/hospital/staff/${gone.id}`, { isActive: false });

  const { payroll } = await admin.post(`${HR}/payroll`, november());
  assert.deepEqual(payroll.payslips.map((slip) => [slip.person.isActive, slip.net]), [[false, 30000], [true, 30000]]);
  await hire(admin, gone, null, { leftOn: '2026-11-10' });
  assert.deepEqual((await admin.post(`${HR}/payroll/${payroll.id}/refresh`)).payroll.payslips.map((slip) => slip.net), [10000, 30000]);
});
