import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay, weekdayOf } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** What goes wrong at a busy front desk: the same person twice, doctors who are away, patients who come late. */

before(startApp);
after(stopApp);

const tomorrow = moveDay(localDay(), 1);
const at = (time, day = tomorrow) => new Date(`${day}T${time}:00+05:45`).toISOString();
const statuses = (answers) => answers.map((answer) => answer.status).sort();
const key = () => crypto.randomUUID();
const cash = (total) => ({ payment: { method: 'CASH', expectedTotal: total, requestKey: key() } });

/** Move a booking to this moment. */
const makeItNow = (id) => prisma.appointment.update({ where: { id }, data: { startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 1000 * id) } });

async function newDesk(doctorValues) {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin, { name: 'Dr Asha Rai', ...doctorValues });
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: accountant } = await newStaff(admin, 'ACCOUNTANT');
  const book = (patient, time, values) => desk.post('/hospital/appointments', { patientId: patient.id, doctorId: doctor.id, startsAt: at(time), ...values });
  const walkIn = (patient, values) => desk.post('/hospital/appointments/walk-in', { patientId: patient.id, doctorId: doctor.id, ...values });
  const noticesOf = async (who) => (await who.get('/hospital/notifications')).rows.map((notice) => notice.text);
  return { admin, hospitalId, doctor, desk, accountant, book, walkIn, noticesOf };
}

test('a patient is found however the name or number is typed', async () => {
  const { desk } = await newDesk();
  const zed = await newPatient(desk, { name: ' Zed  Bahadur Thapa', phone: '98415 95884' });
  await newPatient(desk, { name: 'Someone Else', phone: '9800000000' });
  assert.deepEqual([zed.name, zed.phone], ['Zed Bahadur Thapa', '9841595884']);

  for (const path of ['/hospital/patients', '/hospital/records', '/hospital/deposits']) {
    for (const typed of ['zed thapa', 'Thapa Zed', 'Zed  Bahadur', '98415 95884', '984-1595884', '+977 9841595884', '009779841595884', '९८४१५९५८८४', 'zed 9588', `#${zed.patientNo}`, `No. ${zed.patientNo}`]) {
      assert.deepEqual((await desk.get(`${path}?search=${encodeURIComponent(typed)}`)).rows.map((row) => row.name), ['Zed Bahadur Thapa'], `${path} ${typed}`);
    }
    for (const typed of ['%', '_', 'zed rai', '\\']) assert.equal((await desk.get(`${path}?search=${encodeURIComponent(typed)}`)).total, 0, `${path} ${typed}`);
  }
  assert.equal((await desk.post('/hospital/patients', { name: 'X', gender: 'MALE', phone: 'abc' })).status, 400);
  assert.equal((await newPatient(desk, { phone: '01-4412345 / 9841000009' })).phone, '014412345, 9841000009');
});

test('one person is registered once, and two people editing one patient both keep their changes', async () => {
  const { desk } = await newDesk();
  const person = { name: 'Zed Thapa', gender: 'MALE', phone: '9841595884', dateOfBirth: '1980-02-02' };
  const zed = await newPatient(desk, person);
  const register = (values) => desk.post('/hospital/patients', { ...person, ...values });
  for (const same of [{}, { phone: '98415 95884' }, { name: 'zed  thapa' }, { phone: '+9779841595884' }]) {
    const refused = await register(same);
    assert.deepEqual([refused.code, refused.patient.id], ['PATIENT_EXISTS', zed.id], JSON.stringify(same));
  }
  // Without the phone it is most likely the same person, but somebody may know better.
  assert.equal((await register({ phone: '' })).code, 'SAME_BIRTHDAY');
  assert.equal((await register({ phone: '', anyway: ['SAME_BIRTHDAY'] })).status, 201);
  assert.deepEqual(statuses(await Promise.all([1, 2, 3].map(() => register({ name: 'Two Desks', phone: '9841000001' })))), [201, 409, 409]);

  const other = await newPatient(desk, { name: 'Other Person', phone: '9841000002' });
  assert.equal((await desk.put(`/hospital/patients/${other.id}`, { name: 'Zed Thapa', phone: '9841595884' })).code, 'PATIENT_EXISTS');
  await desk.put(`/hospital/patients/${other.id}`, { phone: '9841000003', bloodGroup: 'O+' });
  const { patient } = await desk.put(`/hospital/patients/${other.id}`, { address: 'Butwal 5' });
  assert.deepEqual([patient.name, patient.phone, patient.bloodGroup, patient.address], ['Other Person', '9841000003', 'O+', 'Butwal 5']);
});

test('a visit the patient already has is made twice only when somebody says so', async () => {
  const { admin, desk, doctor, book, walkIn } = await newDesk();
  const colleague = await newDoctor(admin);
  const patient = await newPatient(desk);
  const { appointment } = await book(patient, '09:00');

  const again = await book(patient, '10:00');
  assert.deepEqual([again.code, again.appointmentId], ['ALREADY_BOOKED', appointment.id]);
  assert.match(again.message, /is already booked with Dr Asha Rai: .* 9:00/);
  assert.equal((await book(patient, '09:00', { doctorId: colleague.id })).code, 'ALREADY_BOOKED', 'at the same time');
  assert.equal((await book(patient, '09:15', { doctorId: colleague.id })).status, 201);
  assert.equal((await book(patient, '10:00', { anyway: ['ALREADY_BOOKED'] })).status, 201);

  const anyHour = { anyway: ['DOCTOR_NOT_IN'] };
  const here = await newPatient(desk);
  const answers = await Promise.all([1, 2].map(() => walkIn(here, anyHour)));
  assert.deepEqual(statuses(answers), [201, 409], 'two desks at once');
  assert.match((await walkIn(here, anyHour)).message, /is already waiting for Dr Asha Rai, with token 1/);
  assert.equal((await walkIn(here, { ...anyHour, doctorId: colleague.id })).status, 201, 'two doctors on one day');
  assert.equal((await walkIn(here, HERE)).appointment.tokenNo, 2);
  assert.ok(doctor.id);
});

test('a walk-in for a doctor who isn’t in today is asked about first', async () => {
  const { admin, doctor, desk, walkIn } = await newDesk();
  const patient = await newPatient(desk);
  const save = (hours) => admin.put(`/hospital/doctors/${doctor.id}`, { hours });
  const today = weekdayOf(localDay());
  await save([{ weekday: (today + 1) % 7, start: '00:00', end: '24:00' }]);
  const refused = await walkIn(patient);
  assert.equal(refused.code, 'DOCTOR_NOT_IN');
  assert.match(refused.message, /doesn't see patients on \w+days/);

  await save([{ weekday: today, start: '00:00', end: '00:05' }]);
  // In the first five minutes of the day the doctor is still there.
  if (localDay(new Date(Date.now() - 5 * 60_000)) === localDay()) assert.match((await walkIn(patient)).message, /hours for today ended at 12:05/);
  assert.equal((await walkIn(patient, { anyway: ['DOCTOR_NOT_IN'] })).status, 201);

  const notIn = async () => (await desk.get('/hospital/doctors')).doctors.find((row) => row.id === doctor.id).notIn;
  assert.match(await notIn(), /ended at 12:05/);
  await save([]);
  assert.equal((await walkIn(await newPatient(desk))).status, 201, 'without weekly hours, patients come by number only');
  assert.equal(await notIn(), null);
  await admin.post(`/hospital/doctors/${doctor.id}/time-off`, { startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 600_000).toISOString() });
  assert.equal(await notIn(), 'Dr Asha Rai is away right now.');
  assert.equal((await walkIn(await newPatient(desk), HERE)).code, 'DOCTOR_AWAY');
});

test('when a doctor is away the desk is told, sees who is booked, and takes no fee without asking', async () => {
  const { admin, doctor, desk, book, noticesOf } = await newDesk({ consultationFee: 300 });
  const { appointment } = await book(await newPatient(desk), '09:30');
  const path = `/hospital/doctors/${doctor.id}`;

  const off = await admin.post(`${path}/time-off`, { startsAt: at('09:00'), endsAt: at('10:00') });
  assert.equal(off.bookedDuring, 1);
  assert.equal((await desk.get(path)).doctor.timeOff[0].booked, 1);
  assert.match((await noticesOf(desk))[0], /^Dr Asha Rai is away from .* 1 patient is booked then/);
  assert.equal((await desk.get(`/hospital/appointments?day=${tomorrow}`)).rows[0].doctorAway, true);
  assert.equal((await desk.get(`/hospital/appointments/${appointment.id}`)).appointment.doctorAway, true);
  assert.equal((await admin.post(`${path}/time-off`, { startsAt: at('09:00'), endsAt: at('09:00', moveDay(tomorrow, 4000)) })).status, 400);

  await admin.delete(`${path}/time-off/${off.doctor.timeOff[0].id}`);
  const saved = await admin.put(path, { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '10:00', end: '11:00' })) });
  assert.equal(saved.outsideHours, 1);
  assert.match(saved.message, /1 booked appointment is outside the new hours/);
  assert.equal((await noticesOf(desk)).length, 2);

  await makeItNow(appointment.id);
  await admin.post(`${path}/time-off`, { startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 600_000).toISOString() });
  const checkIn = (values) => desk.post(`/hospital/appointments/${appointment.id}/check-in`, { ...cash(300), ...values });
  assert.equal((await checkIn()).code, 'DOCTOR_AWAY');
  assert.equal((await desk.get('/hospital/bills')).total, 0);
  assert.equal((await checkIn({ anyway: ['DOCTOR_AWAY'] })).appointment.status, 'CHECKED_IN');
});

test('who comes late after all is checked in or moved, with the fee they paid', async () => {
  const { desk, book, walkIn, admin, doctor } = await newDesk({ consultationFee: 300 });
  const late = async (time) => {
    const { appointment } = await book(await newPatient(desk), time);
    await desk.post('/hospital/bills', { appointmentId: appointment.id, ...cash(300).payment });
    await makeItNow(appointment.id);
    assert.equal((await desk.post(`/hospital/appointments/${appointment.id}/no-show`)).appointment.status, 'NO_SHOW');
    return `/hospital/appointments/${appointment.id}`;
  };
  const first = await late('09:00');
  const { appointment } = await desk.post(`${first}/check-in`);
  assert.deepEqual([appointment.status, appointment.isWalkIn, appointment.tokenNo], ['CHECKED_IN', true, 1]);

  const second = await late('09:15');
  const moved = (await desk.post(`${second}/reschedule`, { startsAt: at('10:00') })).appointment;
  assert.deepEqual([moved.status, moved.paymentDue], ['BOOKED', false]);
  assert.equal((await desk.get('/hospital/bills')).total, 2, 'nobody paid twice');

  const third = await late('10:15');
  await prisma.appointment.update({ where: { id: Number(third.split('/').at(-1)) }, data: { startsAt: new Date(Date.now() - 2 * 86_400_000), endsAt: new Date(Date.now() - 2 * 86_400_000 + 1000) } });
  assert.equal((await desk.post(`${third}/check-in`)).code, 'WRONG_STATUS', 'not on another day');

  // Waiting patients keep a doctor from being switched off.
  await desk.post(`${second}/cancel`);
  assert.match((await admin.patch(`/hospital/staff/${doctor.id}`, { isActive: false })).message, /1 waiting now/);
  assert.ok(walkIn);
});

test('a paid visit that is cancelled is made known to those who can give the fee back', async () => {
  const { desk, accountant, book, noticesOf } = await newDesk({ consultationFee: 300 });
  const patient = await newPatient(desk, { name: 'Gita Rai' });
  const { appointment } = await book(patient, '09:00');
  const { bill } = await desk.post('/hospital/bills', { appointmentId: appointment.id, ...cash(300).payment });
  await desk.post(`/hospital/appointments/${appointment.id}/cancel`, { reason: 'Travelling' });
  const [notice] = (await accountant.get('/hospital/notifications')).rows;
  assert.deepEqual([notice.page, notice.targetId], ['BILL', bill.id]);
  assert.match(notice.text, /^The visit of Gita Rai was cancelled\. Bill 1 was paid/);

  const { appointment: unpaid } = await book(patient, '09:30');
  await desk.post(`/hospital/appointments/${unpaid.id}/cancel`);
  assert.equal((await noticesOf(accountant)).length, 1, 'nothing to give back');
});

test('a death ends the waiting quietly, and whoever wrote it down can take it back', async () => {
  const { admin, doctor, desk, book, walkIn, noticesOf } = await newDesk();
  const patient = await newPatient(desk, { name: 'Died Waiting' });
  await book(patient, '09:00');
  const { me: colleague } = await newDoctor(admin);
  const death = { diedAt: new Date(Date.now() - 60_000).toISOString(), place: 'HERE', cause: 'Heart attack' };

  // The booking was all that opened the record to this doctor, and the death cancels it.
  const recorded = await doctor.me.post(`/hospital/records/${patient.id}/death`, death);
  assert.deepEqual([recorded.status, Boolean(recorded.record.patient.diedAt)], [201, true]);
  assert.equal((await colleague.post(`/hospital/records/${patient.id}/death/cancel`, { reason: 'x' })).status, 404);
  const taken = await doctor.me.post(`/hospital/records/${patient.id}/death/cancel`, { reason: 'Wrong record' });
  assert.deepEqual([taken.status, taken.record], [200, null], 'and then it is closed to them again');

  await walkIn(patient, HERE);
  const next = await newPatient(desk);
  await walkIn(next, HERE);
  await doctor.me.post(`/hospital/records/${patient.id}/death`, death);
  assert.equal((await desk.post('/hospital/appointments/call-next', { doctorId: doctor.id })).appointment.patient.id, next.id, 'not called out');
  assert.match((await noticesOf(desk))[0], /^Died Waiting has died while waiting for Dr Asha Rai with token 1/);
});

test('a referral can be declined by a doctor who never saw the patient', async () => {
  const { admin, doctor, desk, walkIn } = await newDesk();
  const colleague = await newDoctor(admin);
  const patient = await newPatient(desk);
  await walkIn(patient, HERE);
  const { record } = await doctor.me.post(`/hospital/records/${patient.id}/referrals`, { toDoctorId: colleague.id, reason: 'Please see', summary: 'A cough', requestKey: key() });
  const declined = await colleague.me.post(`/hospital/records/${patient.id}/referrals/${record.notes.referrals[0].id}/answer`, { answer: 'DECLINE', reply: 'Not my field' });
  assert.deepEqual([declined.status, declined.record], [200, null]);
});

test('calls: a moved appointment is a new one to call about, and a wrong number stays on the list', async () => {
  const { desk, doctor, book } = await newDesk();
  const patient = await newPatient(desk, { phone: '9841000001' });
  const { appointment } = await book(patient, '09:00');
  const list = async () => (await desk.get('/hospital/reminders?kind=APPOINTMENT')).rows;
  const call = (outcome) => desk.post('/hospital/reminders', { kind: 'APPOINTMENT', sourceId: appointment.id, outcome });

  assert.deepEqual((await list()).map((row) => [row.id, row.doctorAway]), [[appointment.id, false]]);
  await call('WRONG_NUMBER');
  assert.deepEqual((await list())[0].calls.map(({ outcome }) => outcome), ['WRONG_NUMBER']);
  await call('REACHED');
  assert.equal((await list()).length, 0);
  assert.equal((await call('REACHED')).code, 'ALREADY_CALLED');

  // Moved to a later day, and that day comes near.
  await prisma.reminderCall.updateMany({ where: { sourceId: appointment.id, kind: 'APPOINTMENT' }, data: { createdAt: new Date(Date.now() - 5 * 86_400_000) } });
  assert.equal((await list()).length, 1);
  assert.equal((await call('REACHED')).status, 201);
  assert.ok(doctor.id);
});

test('the list is searched by name and over several days, and says what was left open', async () => {
  const { desk, book } = await newDesk();
  const ram = await newPatient(desk, { name: 'Ram Thapa' });
  const { appointment } = await book(ram, '09:00');
  await book(await newPatient(desk, { name: 'Sita Rai' }), '09:15');
  const { appointment: later } = await book(ram, '09:00', { startsAt: at('09:00', moveDay(tomorrow, 3)) });
  const ids = async (params) => (await desk.get(`/hospital/appointments?${params}`)).rows.map((row) => row.id);
  assert.deepEqual(await ids(`day=${tomorrow}&search=thapa%20ram`), [appointment.id]);
  assert.deepEqual(await ids(`day=${tomorrow}&toDay=${moveDay(tomorrow, 5)}&search=ram`), [appointment.id, later.id]);

  const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
  await prisma.appointment.update({ where: { id: appointment.id }, data: { startsAt: twoDaysAgo, endsAt: new Date(twoDaysAgo.getTime() + 60_000) } });
  assert.deepEqual((await desk.get(`/hospital/appointments?day=${localDay()}`)).leftOpen, { BOOKED: 1 });
  assert.deepEqual((await desk.get(`/hospital/appointments?day=${tomorrow}`)).leftOpen, {});
});

test('a patient who is waiting goes to another doctor with the fee they paid', async () => {
  const { admin, doctor, desk, walkIn } = await newDesk({ consultationFee: 300 });
  const colleague = await newDoctor(admin, { name: 'Dr Bina Shah', consultationFee: 300 });
  const dearer = await newDoctor(admin, { consultationFee: 500 });
  const patient = await newPatient(desk);
  const { appointment } = await walkIn(patient, { ...HERE, ...cash(300) });
  await desk.post('/hospital/appointments/walk-in', { patientId: (await newPatient(desk)).id, doctorId: colleague.id, ...HERE, ...cash(300) });
  const give = (doctorId, values) => desk.post(`/hospital/appointments/${appointment.id}/change-doctor`, { doctorId, ...values });

  assert.equal((await give(dearer.id, HERE)).code, 'FEE_DIFFERS');
  assert.equal((await give(doctor.id, HERE)).status, 400);
  assert.equal((await doctor.me.post(`/hospital/appointments/${appointment.id}/change-doctor`, { doctorId: colleague.id })).status, 403);
  await doctor.me.post(`/hospital/records/${patient.id}/referrals`, { toDoctorId: colleague.id, reason: 'Please see', summary: 'A cough', requestKey: key() });

  const moved = await give(colleague.id, HERE);
  assert.deepEqual([moved.appointment.doctor.name, moved.appointment.tokenNo, moved.appointment.calledAt, moved.appointment.paidBill !== null], ['Dr Bina Shah', 2, null, true]);
  assert.match(moved.message, /now waits for Dr Bina Shah with token 2/);
  assert.equal((await desk.get('/hospital/bills')).total, 2, 'nothing was paid twice');
  assert.ok((await colleague.me.get('/hospital/referrals')).rows[0].visitAt, 'the referral knows its visit');
  assert.equal((await desk.get(`/hospital/appointments?day=${localDay()}&doctorId=${doctor.id}&status=CHECKED_IN`)).total, 0);

  // Once the doctor is writing, the visit is theirs.
  await colleague.me.put(`/hospital/appointments/${appointment.id}/consultation`, { complaint: 'Cough', medicines: [] });
  assert.equal((await give(doctor.id, HERE)).code, 'VISIT_STARTED');
});

test('a referral has to be booked again when its booking goes to another doctor', async () => {
  const { admin, doctor, desk, walkIn } = await newDesk();
  const [heart, skin] = [await newDoctor(admin), await newDoctor(admin)];
  const patient = await newPatient(desk);
  await walkIn(patient, HERE);
  const refer = { toDoctorId: heart.id, reason: 'Please see', summary: 'A cough', requestKey: key() };
  const { record } = await doctor.me.post(`/hospital/records/${patient.id}/referrals`, refer);
  await heart.me.post(`/hospital/records/${patient.id}/referrals/${record.notes.referrals[0].id}/answer`, { answer: 'ACCEPT' });
  const { appointment } = await desk.post('/hospital/appointments', { patientId: patient.id, doctorId: heart.id, startsAt: at('09:00') });
  const toBook = async () => (await desk.get('/hospital/referrals')).total;
  const move = (doctorId, time) => desk.post(`/hospital/appointments/${appointment.id}/reschedule`, { doctorId, startsAt: at(time) });
  assert.equal(await toBook(), 0);
  await move(heart.id, '09:30');
  assert.equal(await toBook(), 0, 'another time, the same doctor');
  await move(skin.id, '09:30');
  assert.equal(await toBook(), 1);
  await move(heart.id, '10:00');
  assert.equal(await toBook(), 0);
});
