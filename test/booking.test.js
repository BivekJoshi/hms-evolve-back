import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { browser, HERE, newAdmin, newDoctor, newHospital, newPatient, newStaff, PASSWORD, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const DAY_MS = 24 * 60 * 60 * 1000;
const tomorrow = localDay(new Date(Date.now() + DAY_MS));
/** A time tomorrow on the hospital's clock. */
const at = (time) => new Date(`${tomorrow}T${time}:00+05:45`).toISOString();
const times = (answer) => answer.slots.map((slot) => slot.startsAt);
const together = (n, work) => Promise.all(Array.from({ length: n }, (_, i) => work(i)));
const statuses = (answers) => answers.map((answer) => answer.status).sort();

/** Move an appointment to this moment, so it can be checked in whatever time the tests run. */
const makeItNow = (id) =>
  prisma.appointment.update({ where: { id }, data: { startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 1000 * id) } });

test('staff: the admin adds people, who can sign in with their own role', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  assert.equal((await nurse.me.get('/auth/check-auth')).user.role, 'NURSE');
  assert.equal((await nurse.me.get('/hospital/staff')).status, 403);

  const person = { name: 'X', email: 'x1@hospital.test', password: PASSWORD };
  assert.equal((await admin.post('/hospital/staff', { ...person, role: 'SUPER_ADMIN' })).status, 400);
  assert.equal((await admin.post('/hospital/staff', { ...person, role: 'NURSE', password: 'short' })).status, 400);
  assert.equal((await admin.post('/hospital/staff', { ...person, role: 'NURSE', email: nurse.email })).status, 409);

  const found = await admin.get(`/hospital/staff?search=${nurse.email}`);
  assert.equal(found.total, 1);
  assert.equal(found.rows[0].password, undefined);
  assert.equal((await admin.get('/hospital/staff?pageSize=1')).rows.length, 1);
});

test('staff: switching an account off or setting a password ends its sign-ins; admins cannot lock themselves out', async () => {
  const { admin, adminId } = await newHospital();
  const { me, id, email } = await newStaff(admin, 'RECEPTIONIST');

  await admin.patch(`/hospital/staff/${id}`, { password: 'set-by-admin-1' });
  assert.equal((await me.get('/auth/check-auth')).status, 401);
  assert.equal((await me.post('/auth/login', { email, password: 'set-by-admin-1' })).status, 200);

  assert.equal((await admin.patch(`/hospital/staff/${id}`, { isActive: false })).staff.isActive, false);
  assert.equal((await me.get('/auth/check-auth')).status, 401);

  assert.equal((await admin.patch(`/hospital/staff/${adminId}`, { isActive: false })).status, 400);
  assert.equal((await admin.patch(`/hospital/staff/${adminId}`, { role: 'NURSE' })).status, 400);
  assert.equal((await admin.patch(`/hospital/staff/${adminId}`, { name: 'New Name', role: 'ADMIN' })).status, 200);
});

test("staff: the plan's limit counts active accounts", async () => {
  const { admin, hospitalId } = await newHospital();
  await prisma.hospital.update({ where: { id: hospitalId }, data: { plan: { create: { code: 'SMALL', name: 'Small', maxUsers: 2 } } } });
  const { id } = await newStaff(admin, 'NURSE');
  const another = { name: 'Y', email: 'y1@hospital.test', password: PASSWORD, role: 'NURSE' };
  assert.equal((await admin.post('/hospital/staff', another)).code, 'PLAN_LIMIT');
  await admin.patch(`/hospital/staff/${id}`, { isActive: false });
  assert.equal((await admin.post('/hospital/staff', another)).status, 201);
  assert.equal((await admin.patch(`/hospital/staff/${id}`, { isActive: true })).code, 'PLAN_LIMIT');
});

test('departments: names are unique whatever the capitals', async () => {
  const { admin } = await newHospital();
  const { department } = await admin.post('/hospital/departments', { name: 'Cardiology' });
  assert.equal((await admin.post('/hospital/departments', { name: ' cardiology ' })).status, 409);
  assert.equal((await admin.patch(`/hospital/departments/${department.id}`, { name: 'cardiology' })).status, 200);
  assert.equal((await admin.patch(`/hospital/departments/${department.id}`, { isActive: false })).department.isActive, false);
});

test('doctors: free times follow the weekly hours on the hospital clock', async () => {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin, { start: '09:00', end: '10:00' });
  const slots = `/hospital/doctors/${doctor.id}/slots`;

  assert.deepEqual(times(await admin.get(`${slots}?day=${tomorrow}`)), [at('09:00'), at('09:15'), at('09:30'), at('09:45')]);
  assert.deepEqual((await admin.get(`${slots}?day=2020-01-01`)).slots, []);
  assert.equal((await admin.get(`${slots}?day=2026-02-30`)).status, 400);

  const off = await admin.post(`/hospital/doctors/${doctor.id}/time-off`, { startsAt: at('09:00'), endsAt: at('09:20') });
  assert.equal(off.bookedDuring, 0);
  assert.deepEqual(times(await admin.get(`${slots}?day=${tomorrow}`)), [at('09:30'), at('09:45')]);
  await admin.delete(`/hospital/doctors/${doctor.id}/time-off/${off.doctor.timeOff[0].id}`);
  assert.equal((await admin.get(`${slots}?day=${tomorrow}`)).slots.length, 4);

  const save = (hours, slotMinutes = 15) => admin.put(`/hospital/doctors/${doctor.id}`, { slotMinutes, hours });
  assert.equal((await save([{ weekday: 1, start: '09:00', end: '12:00' }, { weekday: 1, start: '11:00', end: '13:00' }])).status, 400);
  assert.equal((await save([{ weekday: 1, start: '12:00', end: '09:00' }])).status, 400);
  assert.equal((await save([{ weekday: 7, start: '09:00', end: '10:00' }])).status, 400);
  assert.equal((await save([null])).status, 400);
  assert.equal((await save([], 1)).status, 400);
});

test('doctors: a day shows the times that are taken, and says why none is free', async () => {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin, { start: '09:00', end: '09:45' });
  const patient = await newPatient(admin);
  const path = `/hospital/doctors/${doctor.id}`;
  const day = (value = tomorrow) => admin.get(`${path}/slots?day=${value}`);
  const book = (time) => admin.post('/hospital/appointments', { ...HERE, patientId: patient.id, doctorId: doctor.id, startsAt: at(time) });
  const takenIn = ({ taken }) => taken.map(({ startsAt, isAway }) => [startsAt, isAway]);

  const open = await day();
  assert.deepEqual([open.taken, open.noneFree], [[], null]);
  assert.equal((await day('2020-01-01')).noneFree, 'OVER');

  const { appointment } = await book('09:15');
  const { doctor: away } = await admin.post(`${path}/time-off`, { startsAt: at('09:30'), endsAt: at('12:00') });
  const partly = await day();
  assert.deepEqual(times(partly), [at('09:00')]);
  assert.deepEqual(takenIn(partly), [[at('09:15'), false], [at('09:30'), true]]);
  assert.equal(partly.noneFree, null);

  await book('09:00');
  assert.equal((await day()).noneFree, 'FULL');

  // A cancelled booking gives its time back
  await admin.post(`/hospital/appointments/${appointment.id}/cancel`, {});
  assert.deepEqual(times(await day()), [at('09:15')]);

  await admin.delete(`${path}/time-off/${away.timeOff[0].id}`);
  await admin.post(`${path}/time-off`, { startsAt: at('00:00'), endsAt: at('23:00') });
  const leave = await day();
  assert.deepEqual([leave.slots, leave.noneFree], [[], 'AWAY']);

  await admin.put(path, { hours: [] });
  const none = await day();
  assert.deepEqual([none.slots, none.taken, none.noneFree], [[], [], 'NO_HOURS']);
});

test('doctors: a change leaves the rest alone, and the desk reads the page but changes nothing', async () => {
  const { admin } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const doctor = await newDoctor(admin, { start: '09:00', end: '10:00', consultationFee: 500, name: 'Dr Rai' });
  const { department } = await admin.post('/hospital/departments', { name: 'Skin' });
  const path = `/hospital/doctors/${doctor.id}`;
  const save = async (values) => admin.put(path, values);

  // Two admins, each with their own change.
  await Promise.all([save({ room: 'Room 4', phone: '9800000001' }), save({ departmentId: department.id, specialty: 'Skin' })]);
  const { doctor: seen } = await desk.get(path);
  assert.deepEqual([seen.room, seen.phone, seen.department.name, seen.specialty, seen.consultationFee, seen.hours.length], ['Room 4', '9800000001', 'Skin', 'Skin', 500, 7]);

  assert.equal((await save({ hours: [{ weekday: 1, start: '08:00', end: '09:00' }] })).doctor.room, 'Room 4');
  assert.equal((await save({ name: 'Dr Asha Rai' })).doctor.hours.length, 1);
  assert.equal((await admin.get(`/hospital/staff?search=${doctor.email}`)).rows[0].name, 'Dr Asha Rai');
  assert.equal((await save({ departmentId: '', room: '' })).doctor.department, null);
  for (const wrong of [{ name: ' ' }, { consultationFee: '' }, { consultationFee: -1 }, { slotMinutes: '' }, { departmentId: 999999 }, { hours: null }]) {
    assert.equal((await save({ ...wrong, specialty: 'Lost' })).status, 400, JSON.stringify(wrong));
  }
  assert.equal((await desk.get(path)).doctor.specialty, 'Skin', 'a refused change saves nothing');
  assert.equal((await desk.put(path, { room: 'Mine' })).status, 403);
  assert.equal((await desk.post(`${path}/time-off`, {})).status, 403);
});

test('patients: registering at several desks at once never repeats a number', async () => {
  const { admin } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const patients = await together(8, () => newPatient(desk));
  assert.deepEqual(patients.map((patient) => patient.patientNo).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);

  const sita = { name: 'Sita Rai', phone: '9811111111', gender: 'FEMALE', dateOfBirth: '1990-04-13' };
  assert.equal((await newPatient(desk, sita)).dateOfBirth, '1990-04-13');
  const again = await desk.post('/hospital/patients', { ...sita, name: 'sita rai' });
  assert.equal(again.code, 'PATIENT_EXISTS');
  assert.equal(again.patient.patientNo, 9);

  for (const search of ['sita', '98111', '9']) {
    const { rows } = await desk.get(`/hospital/patients?search=${search}`);
    assert.ok(rows.some((row) => row.name === 'Sita Rai'), search);
  }
  assert.equal((await desk.post('/hospital/patients', { ...sita, dateOfBirth: '2999-01-01' })).status, 400);
  assert.equal((await desk.post('/hospital/patients', { name: 'No gender' })).status, 400);
});

test('booking: of ten people taking one time at once, exactly one gets it', async () => {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin);
  const patients = await together(10, () => newPatient(admin));
  const answers = await Promise.all(
    patients.map((patient) => admin.post('/hospital/appointments', { patientId: patient.id, doctorId: doctor.id, startsAt: at('09:30') })),
  );
  assert.deepEqual(statuses(answers), [201, ...Array(9).fill(409)]);
  assert.ok(answers.filter((answer) => answer.status === 409).every((answer) => answer.code === 'SLOT_TAKEN'));

  const { appointment } = answers.find((answer) => answer.status === 201);
  assert.match(appointment.bookingCode, /^[2-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(appointment.tokenNo, null);
  const { slots } = await admin.get(`/hospital/doctors/${doctor.id}/slots?day=${tomorrow}`);
  assert.ok(!slots.some((slot) => slot.startsAt === at('09:30')));
});

test('booking: only times the doctor offers, and longer appointments avoid ones already booked', async () => {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin, { start: '09:00', end: '10:00' });
  const patient = await newPatient(admin);
  const book = (startsAt) => admin.post('/hospital/appointments', { ...HERE, patientId: patient.id, doctorId: doctor.id, startsAt });

  assert.equal((await book(at('09:05'))).status, 409);
  assert.equal((await book(at('15:00'))).status, 409);
  assert.equal((await book(new Date(Date.now() - DAY_MS).toISOString())).status, 409);
  assert.equal((await book('whenever')).status, 400);
  assert.equal((await book(at('09:15'))).status, 201);

  const hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '09:00', end: '10:00' }));
  await admin.put(`/hospital/doctors/${doctor.id}`, { slotMinutes: 20, hours });
  assert.deepEqual(times(await admin.get(`/hospital/doctors/${doctor.id}/slots?day=${tomorrow}`)), [at('09:40')]);
});

test('reschedule keeps the code; cancelling frees the time; a busy doctor cannot be switched off', async () => {
  const { admin } = await newHospital();
  const first = await newDoctor(admin);
  const second = await newDoctor(admin);
  const patient = await newPatient(admin);
  const book = (startsAt) => admin.post('/hospital/appointments', { ...HERE, patientId: patient.id, doctorId: first.id, startsAt });
  const { appointment } = await book(at('09:00'));
  const other = (await book(at('09:15'))).appointment;
  const path = `/hospital/appointments/${appointment.id}`;

  assert.equal((await admin.post(`${path}/reschedule`, { startsAt: at('09:15') })).code, 'SLOT_TAKEN');
  const moved = await admin.post(`${path}/reschedule`, { startsAt: at('10:00'), doctorId: second.id });
  assert.equal(moved.appointment.doctor.id, second.id);
  assert.equal(moved.appointment.bookingCode, appointment.bookingCode);
  assert.equal((await admin.patch(`/hospital/staff/${second.id}`, { isActive: false })).code, 'HAS_APPOINTMENTS');

  // Two moves to one free time at once: the database lets one through.
  const race = await Promise.all([appointment, other].map(({ id }) => admin.post(`/hospital/appointments/${id}/reschedule`, { startsAt: at('10:30'), doctorId: first.id })));
  assert.deepEqual(statuses(race), [200, 409]);

  const winner = race.find((answer) => answer.status === 200).appointment;
  assert.equal((await admin.post(`/hospital/appointments/${winner.id}/cancel`, { reason: 'Patient called' })).appointment.status, 'CANCELLED');
  assert.equal((await admin.post(`/hospital/appointments/${winner.id}/cancel`)).code, 'WRONG_STATUS');
  assert.equal((await admin.post(`/hospital/appointments/${winner.id}/reschedule`, { startsAt: at('09:45') })).status, 409);
  assert.equal((await book(at('10:30'))).status, 201);
});

test('ticket: the code finds the booking however it is typed, and checking in twice gives one number', async () => {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin);
  const patient = await newPatient(admin, { name: 'Hari Thapa' });
  const { appointment } = await admin.post('/hospital/appointments', { patientId: patient.id, doctorId: doctor.id, startsAt: at('09:00') });
  const typed = `${appointment.bookingCode.slice(0, 4)}-${appointment.bookingCode.slice(4)}`.toLowerCase();
  const ticket = await admin.get(`/hospital/tickets/${typed}`);
  assert.equal(ticket.appointment.patient.name, 'Hari Thapa');
  assert.equal((await admin.get('/hospital/tickets/AAAAAAAA')).status, 404);
  assert.equal((await admin.get('/hospital/tickets/nonsense-0O')).status, 404);

  const checkIn = () => admin.post(`/hospital/appointments/${appointment.id}/check-in`);
  assert.equal((await checkIn()).code, 'WRONG_DAY');
  assert.equal((await admin.post(`/hospital/appointments/${appointment.id}/no-show`)).code, 'TOO_EARLY');
  assert.equal((await admin.post(`/hospital/appointments/${appointment.id}/complete`)).status, 409);

  await makeItNow(appointment.id);
  const twice = await together(2, checkIn);
  assert.deepEqual(twice.map((answer) => answer.appointment.tokenNo), [1, 1]);
  assert.deepEqual(twice.map((answer) => answer.alreadyCheckedIn).sort(), [false, true]);

  assert.equal((await admin.post(`/hospital/appointments/${appointment.id}/complete`)).appointment.status, 'COMPLETED');
  assert.equal((await checkIn()).code, 'WRONG_STATUS');
});

test('tokens: no number is given twice, each doctor has their own queue, and walk-ins take no time slot', async () => {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin);
  const patients = await together(6, () => newPatient(admin));
  const walkIn = (patientId, doctorId = doctor.id) => admin.post('/hospital/appointments/walk-in', { ...HERE, patientId, doctorId });

  const booked = [];
  for (const [i, patient] of patients.slice(0, 3).entries()) {
    const { appointment } = await admin.post('/hospital/appointments', { ...HERE, patientId: patient.id, doctorId: doctor.id, startsAt: at(`10:${i * 15 || '00'}`) });
    booked.push(appointment.id);
    // One after another: these hold the doctor's time, so they can't overlap.
    const startsAt = new Date(Date.parse(`${localDay()}T00:00:00+05:45`) + i * 60_000);
    await prisma.appointment.update({ where: { id: appointment.id }, data: { startsAt, endsAt: new Date(startsAt.getTime() + 60_000) } });
  }
  const answers = await Promise.all([
    ...booked.map((id) => admin.post(`/hospital/appointments/${id}/check-in`)),
    ...patients.slice(3).map((patient) => walkIn(patient.id)),
  ]);
  assert.deepEqual(answers.map((answer) => answer.appointment.tokenNo).sort(), [1, 2, 3, 4, 5, 6]);

  const other = await newDoctor(admin);
  assert.equal((await walkIn(patients[0].id, other.id)).appointment.tokenNo, 1);
  // A counter from yesterday doesn't carry over.
  await prisma.$executeRaw`UPDATE token_counters SET day = day - 1 WHERE doctor_id = ${other.id}`;
  await prisma.$executeRaw`UPDATE appointments SET token_day = token_day - 1 WHERE doctor_id = ${other.id}`;
  assert.equal((await walkIn(patients[1].id, other.id)).appointment.tokenNo, 1);

  const queue = await admin.get(`/hospital/appointments?day=${localDay()}&doctorId=${doctor.id}&status=CHECKED_IN`);
  assert.deepEqual(queue.rows.map((row) => row.tokenNo), [1, 2, 3, 4, 5, 6]);
  assert.equal(queue.counts.CHECKED_IN, 6);

  const now = Date.now();
  await admin.post(`/hospital/doctors/${doctor.id}/time-off`, { startsAt: new Date(now - 1000).toISOString(), endsAt: new Date(now + 60_000).toISOString() });
  assert.equal((await walkIn(patients[0].id)).code, 'DOCTOR_AWAY');
});

test('roles: a doctor sees only their own appointments, a nurse only looks, the desk runs the day', async () => {
  const { admin } = await newHospital();
  const mine = await newDoctor(admin);
  const theirs = await newDoctor(admin);
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: nurse } = await newStaff(admin, 'NURSE');
  const patient = await newPatient(desk);
  const walkIn = async (doctorId) => (await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId })).appointment.id;
  const own = await walkIn(mine.id);
  const foreign = await walkIn(theirs.id);

  assert.deepEqual((await mine.me.get('/hospital/appointments')).rows.map((row) => row.id), [own]);
  assert.equal((await mine.me.get(`/hospital/appointments?doctorId=${theirs.id}`)).total, 0);
  assert.equal((await mine.me.get(`/hospital/appointments/${foreign}`)).status, 404);
  assert.equal((await mine.me.post(`/hospital/appointments/${foreign}/complete`)).status, 404);
  assert.equal((await mine.me.post(`/hospital/appointments/${own}/complete`)).status, 200);
  assert.equal((await mine.me.post(`/hospital/appointments/${own}/cancel`)).status, 403);
  assert.equal((await mine.me.get('/hospital/patients')).status, 403);

  assert.equal((await nurse.get('/hospital/appointments')).total, 2);
  for (const action of ['check-in', 'cancel', 'complete', 'no-show', 'reschedule']) {
    assert.equal((await nurse.post(`/hospital/appointments/${foreign}/${action}`)).status, 403, action);
  }
  assert.equal((await desk.put(`/hospital/doctors/${mine.id}`, {})).status, 403);
  assert.equal((await browser().get('/hospital/appointments')).status, 401);
});

test('one hospital can neither see nor use anything of another', async () => {
  const a = await newHospital();
  const b = await newHospital();
  const doctor = await newDoctor(a.admin);
  const patient = await newPatient(a.admin);
  const { department } = await a.admin.post('/hospital/departments', { name: 'Eye' });
  const { appointment } = await a.admin.post('/hospital/appointments', { patientId: patient.id, doctorId: doctor.id, startsAt: at('09:00') });
  const ownDoctor = await newDoctor(b.admin);
  const ownPatient = await newPatient(b.admin);
  assert.equal(ownPatient.patientNo, 1);

  for (const path of [`patients/${patient.id}`, `doctors/${doctor.id}`, `doctors/${doctor.id}/slots?day=${tomorrow}`, `appointments/${appointment.id}`, `tickets/${appointment.bookingCode}`]) {
    assert.equal((await b.admin.get(`/hospital/${path}`)).status, 404, path);
  }
  for (const action of ['check-in', 'cancel', 'complete', 'no-show', 'reschedule']) {
    assert.equal((await b.admin.post(`/hospital/appointments/${appointment.id}/${action}`, { startsAt: at('09:15') })).status, 404, action);
  }
  assert.equal((await b.admin.patch(`/hospital/staff/${doctor.id}`, { name: 'Mine now' })).status, 404);
  assert.equal((await b.admin.patch(`/hospital/departments/${department.id}`, { name: 'Mine now' })).status, 404);
  assert.equal((await b.admin.put(`/hospital/patients/${patient.id}`, { name: 'Mine now', gender: 'MALE' })).status, 404);
  assert.equal((await b.admin.put(`/hospital/doctors/${ownDoctor.id}`, { slotMinutes: 15, hours: [], departmentId: department.id })).status, 400);
  const book = (patientId, doctorId) => b.admin.post('/hospital/appointments', { patientId, doctorId, startsAt: at('09:30') });
  assert.equal((await book(patient.id, ownDoctor.id)).status, 404);
  assert.equal((await book(ownPatient.id, doctor.id)).status, 404);
  assert.equal((await b.admin.get('/hospital/appointments')).total, 0);
  assert.equal((await b.admin.get('/hospital/patients')).total, 1);
});

test('a hospital that is not verified yet cannot use any of it', async () => {
  const { me } = await newAdmin();
  for (const path of ['staff', 'departments', 'doctors', 'patients', 'appointments', 'tickets/AAAAAAAA']) {
    assert.equal((await me.get(`/hospital/${path}`)).code, 'KYB_REQUIRED', path);
  }
});
