import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { browser, HERE, newDoctor, newHospital, newPatient, newStaff, PASSWORD, startApp, stopApp } from './helpers.js';

/** Notices, tasks, calls to patients, and the log of who did what. */

let keys = 0;
const key = () => `together-${++keys}`;
const dayFrom = (days) => localDay(new Date(Date.now() + days * 24 * 60 * 60 * 1000));

let admin;
let adminId;
let hospitalId;
let desk;
let nurse;
let doctor;
let lab;

before(async () => {
  await startApp();
  ({ admin, adminId, hospitalId } = await newHospital());
  desk = await newStaff(admin, 'RECEPTIONIST', 'Dipa Desk');
  nurse = await newStaff(admin, 'NURSE', 'Nita Nurse');
  lab = await newStaff(admin, 'LAB_TECHNICIAN', 'Lal Lab');
  doctor = await newDoctor(admin, { name: 'Dr Own' });
});
after(stopApp);

const walkIn = async (values) => {
  const patient = await newPatient(desk.me, values);
  const { appointment } = await desk.me.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  return { patient, visit: `/hospital/appointments/${appointment.id}`, appointmentId: appointment.id };
};
const newest = async (person) => (await person.me.get('/hospital/notifications')).rows[0];

test('the doctor hears that results are ready, and again when they are corrected', async () => {
  const { test: blood } = await admin.post('/hospital/lab/tests', { name: 'Blood count', sample: 'BLOOD', price: 0, parts: [{ name: 'Haemoglobin', unit: 'g/dL' }] });
  const { visit, patient, appointmentId } = await walkIn();
  await doctor.me.post(`${visit}/lab-orders`, { testIds: [blood.id] });
  const order = await prisma.labOrder.findFirst({ where: { patientId: patient.id }, include: { tests: true } });
  await lab.me.post(`/hospital/lab/orders/${order.id}/samples`);
  const results = (value, more) => lab.me.put(`/hospital/lab/orders/${order.id}/results`, { tests: [{ id: order.tests[0].id, values: { 1: value }, ...more }] });

  await results('12');
  const ready = await newest(doctor);
  assert.equal(ready.text, `Lab results of ${patient.name} are ready`);
  assert.deepEqual([ready.page, ready.targetId], ['VISIT', appointmentId]);
  await results('12');
  assert.equal((await doctor.me.get('/hospital/notifications/unread')).unread, 1, 'the same again is no news');
  await results('13', { version: 1, reason: 'Typed wrong' });
  assert.match((await newest(doctor)).text, /were corrected/);

  assert.equal((await doctor.me.post('/hospital/notifications/read', { id: ready.id })).unread, 1);
  assert.equal((await doctor.me.post('/hospital/notifications/read')).unread, 0);
  assert.equal((await nurse.me.get('/hospital/notifications')).total, 0, 'nobody else is told');
});

/** A free test and a free scan, and what the lab and radiology do with an order for them. */
async function newAnswers() {
  const { me: radiology } = await newStaff(admin, 'RADIOGRAPHER');
  const { test: culture } = await admin.post('/hospital/lab/tests', { name: `Culture ${key()}`, sample: 'BLOOD', price: 0, parts: [{ name: 'Growth', isText: true, criticalText: 'Growth' }] });
  const { study } = await admin.post('/hospital/imaging/studies', { name: `Chest ${key()}`, kind: 'XRAY', price: 0 });
  const answer = async (patientId, growth) => {
    const { id, tests } = await prisma.labOrder.findFirst({ where: { patientId }, orderBy: { id: 'desc' }, include: { tests: true } });
    await lab.me.post(`/hospital/lab/orders/${id}/samples`);
    assert.equal((await lab.me.put(`/hospital/lab/orders/${id}/results`, { tests: [{ id: tests[0].id, values: { 1: growth } }] })).status, 200);
  };
  const report = async (patientId) => {
    const { id, studies } = await prisma.imagingOrder.findFirst({ where: { patientId }, orderBy: { id: 'desc' }, include: { studies: true } });
    const path = `/hospital/imaging/orders/${id}/studies/${studies[0].id}`;
    await radiology.post(`${path}/pictures`);
    assert.equal((await radiology.put(`${path}/report`, { findings: 'A shadow', impression: 'Look again' })).status, 200);
  };
  return { orderOf: { lab: { testIds: [culture.id] }, scan: { studyIds: [study.id] } }, answer, report };
}

const news = async (person) => (await person.me.get('/hospital/notifications')).rows.map(({ page, targetId, isUrgent }) => [page, targetId, ...(isUrgent ? ['urgent'] : [])]);

test('an answer that comes after the patient went home reaches who asked and the doctor of the stay, and both can open it', async () => {
  const { orderOf, answer, report } = await newAnswers();
  const [ofStay, onCall, other] = [await newDoctor(admin, { name: 'Dr Stay' }), await newDoctor(admin, { name: 'Dr Night' }), await newDoctor(admin, { name: 'Dr Nobody' })];
  const { wards } = await admin.post('/hospital/wards', { name: 'Ward H', dailyPrice: 0, bedCount: 1 });
  const patient = await newPatient(desk.me);
  const { admission } = await desk.me.post('/hospital/admissions', { patientId: patient.id, doctorId: ofStay.id, bedId: wards.find((ward) => ward.name === 'Ward H').beds[0].id });
  const stay = `/hospital/admissions/${admission.id}`;
  await onCall.me.post(`${stay}/imaging-orders`, orderOf.scan);
  await onCall.me.post(`${stay}/lab-orders`, orderOf.lab);
  await answer(patient.id, 'None');
  assert.deepEqual([await news(onCall), await news(ofStay)], [[['STAY', admission.id]], []], 'on the ward whoever asked is told, and the others go round');

  await onCall.me.post(`${stay}/lab-orders`, orderOf.lab);
  await ofStay.me.post(`${stay}/summary`, { diagnosis: 'Fever', editor: key() });
  assert.equal((await desk.me.post(`${stay}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: 0 } })).status, 201);
  await report(patient.id);
  await answer(patient.id, 'Growth');
  const late = [['STAY', admission.id, 'urgent'], ['STAY', admission.id]];
  assert.deepEqual([await news(ofStay), (await news(onCall)).slice(0, 2), await news(other)], [late, late, []]);
  for (const person of [ofStay, onCall]) {
    assert.equal((await person.me.get(stay)).admission.care.labOrders.length, 2);
    assert.equal((await person.me.get(`/hospital/records/${patient.id}/lab-orders`)).section.rows.length, 2);
  }
  assert.equal((await other.me.get(stay)).status, 404, 'they had nothing to do with it');
});

test('an answer to a visit that went to another doctor, or was cancelled, still reaches who asked', async () => {
  const { orderOf, answer, report } = await newAnswers();
  const [first, second] = [await newDoctor(admin, { name: 'Dr First' }), await newDoctor(admin, { name: 'Dr Second' })];
  const arrive = async () => {
    const { id } = await newPatient(desk.me);
    const { appointment } = await desk.me.post('/hospital/appointments/walk-in', { ...HERE, patientId: id, doctorId: first.id });
    return { patientId: id, visitId: appointment.id, visit: `/hospital/appointments/${appointment.id}` };
  };
  const moved = await arrive();
  await first.me.post(`${moved.visit}/lab-orders`, orderOf.lab);
  assert.equal((await desk.me.post(`${moved.visit}/change-doctor`, { ...HERE, doctorId: second.id })).status, 200);
  await answer(moved.patientId, 'None');
  assert.deepEqual([await news(first), await news(second)], [[['PATIENT_LAB', moved.patientId]], [['VISIT', moved.visitId]]]);
  assert.equal((await first.me.get(`/hospital/records/${moved.patientId}/lab-orders`)).section.rows.length, 1);
  assert.equal((await second.me.get(`${moved.visit}/visit`)).visit.labOrders.length, 1);

  const gone = await arrive();
  await first.me.post(`${gone.visit}/imaging-orders`, orderOf.scan);
  await first.me.post(`${gone.visit}/lab-orders`, orderOf.lab);
  assert.equal((await desk.me.post(`${gone.visit}/cancel`, {})).status, 200);
  await report(gone.patientId);
  await answer(gone.patientId, 'Growth');
  assert.deepEqual((await news(first)).slice(0, 2), [['PATIENT_LAB', gone.patientId, 'urgent'], ['PATIENT_IMAGING', gone.patientId]]);
  assert.equal((await first.me.get(`/hospital/records/${gone.patientId}/imaging-orders`)).section.rows.length, 1);
  const [critical] = (await first.me.get('/hospital/lab/critical')).rows.filter((row) => row.patient.id === gone.patientId);
  assert.deepEqual([critical.page, critical.targetId, critical.canOpen], ['PATIENT_LAB', gone.patientId, true]);
});

test("a sample that can't be used: whoever asked for it and the patient's nurse hear why, and that another is needed", async () => {
  const { orderOf } = await newAnswers();
  const asked = await newDoctor(admin, { name: 'Dr Sample' });
  const { me: bench } = await newStaff(admin, 'LAB_TECHNICIAN');
  const { wards } = await admin.post('/hospital/wards', { name: 'Ward S', dailyPrice: 0, bedCount: 1 });
  const patient = await newPatient(desk.me, { name: 'Sanu Rai' });
  const { admission } = await desk.me.post('/hospital/admissions', { patientId: patient.id, doctorId: asked.id, bedId: wards.find((ward) => ward.name === 'Ward S').beds[0].id });
  const stay = `/hospital/admissions/${admission.id}`;
  await nurse.me.put(`${stay}/nurse`, { nurseId: nurse.id });
  const spoil = async (reason) => {
    const { id } = await prisma.labOrder.findFirst({ where: { patientId: patient.id }, orderBy: { id: 'desc' } });
    const { order } = await bench.post(`/hospital/lab/orders/${id}/samples`);
    assert.equal((await bench.post(`/hospital/lab/samples/${order.samples.at(-1).id}/reject`, { reason })).status, 200);
    return id;
  };

  await asked.me.post(`${stay}/lab-orders`, orderOf.lab);
  await spoil('Clotted');
  for (const person of [asked, nurse]) {
    const { text, page, targetId } = await newest(person);
    assert.deepEqual([text, page, targetId], ["A new sample is needed from Sanu Rai. The last one can't be used: Clotted", 'STAY', admission.id]);
  }
  assert.equal((await asked.me.get(stay)).admission.care.labOrders[0].samples[0].rejectReason, 'Clotted');

  // Someone the front desk sent to the lab is phoned by the front desk.
  await desk.me.post('/hospital/lab/orders', { patientId: patient.id, ...orderOf.lab, anyway: ['ALREADY_ORDERED'] });
  const id = await spoil('Too little');
  const { text, page, targetId } = await newest(desk);
  assert.deepEqual([text, page, targetId], ["A new sample is needed from Sanu Rai. The last one can't be used: Too little", 'LAB_ORDER', id]);
});

test('a referral is heard of by the doctor asked, then the desk, then whoever asked', async () => {
  const other = await newDoctor(admin, { name: 'Dr Other' });
  const { patient } = await walkIn();
  const path = `/hospital/records/${patient.id}/referrals`;
  const letter = { toDoctorId: other.id, reason: 'x', summary: 'x', requestKey: key(), isUrgent: true };
  const { record } = await doctor.me.post(path, letter);
  await doctor.me.post(path, letter);
  const [{ id }] = record.notes.referrals;
  const asked = await other.me.get('/hospital/notifications');
  assert.deepEqual([asked.total, asked.rows[0].text, asked.rows[0].isUrgent], [1, `Dr Own asks you to see ${patient.name}`, true]);
  await other.me.post(`${path}/${id}/answer`, { answer: 'ACCEPT' });
  assert.equal((await newest(desk)).text, `${patient.name} needs a visit with Dr Other`);
  await other.me.post(`${path}/${id}/answer`, { answer: 'REPLY', reply: 'All well' });
  assert.equal((await newest(doctor)).text, `Dr Other wrote back about ${patient.name}`);
});

test('leave: the admin hears who asks, and the person what was decided', async () => {
  const { leaveType } = await admin.post('/hospital/hr/leave-types', { name: 'Home leave', isPaid: true, daysPerYear: 10 });
  await nurse.me.post('/hospital/hr/me/leave', { leaveTypeId: leaveType.id, fromDay: '2027-03-01', toDay: '2027-03-02', requestKey: key() });
  assert.equal((await newest({ me: admin })).text, 'Nita Nurse asks for leave from 1 Mar 2027 to 2 Mar 2027');
  const { rows } = await admin.get('/hospital/hr/leave');
  await admin.post(`/hospital/hr/leave/${rows[0].id}/decide`, { approve: true });
  assert.equal((await newest(nurse)).text, 'Your leave from 1 Mar 2027 to 2 Mar 2027 was approved');
});

test('a task for a role belongs to whoever takes it first, and whoever gave it hears how it went', async () => {
  const second = await newStaff(admin, 'NURSE', 'Nabin Nurse');
  const { patient } = await walkIn();
  const task = { title: 'Take the blood pressure again', role: 'NURSE', patientId: patient.id, dueOn: localDay(), requestKey: key() };
  assert.equal((await doctor.me.post('/hospital/tasks', task)).status, 201);
  await doctor.me.post('/hospital/tasks', task);
  const waiting = await nurse.me.get('/hospital/tasks?list=ROLE');
  assert.equal(waiting.total, 1, 'sent twice, given once');
  const [{ id }] = waiting.rows;
  assert.equal((await doctor.me.get('/hospital/tasks?list=GIVEN')).total, 1, 'nobody has taken it yet: still one I gave');
  assert.equal((await desk.me.post(`/hospital/tasks/${id}/take`)).status, 404, 'not for the desk');

  const takes = await Promise.all([nurse, second].map((person) => person.me.post(`/hospital/tasks/${id}/take`)));
  assert.deepEqual(takes.map((take) => take.status).sort(), [200, 409]);
  const taker = takes[0].status === 200 ? nurse : second;
  const other = taker === nurse ? second : nurse;
  assert.ok([404, 409].includes((await other.me.post(`/hospital/tasks/${id}/close`, { status: 'DONE' })).status), 'it is no longer theirs');

  assert.equal((await taker.me.post(`/hospital/tasks/${id}/close`, { status: 'CANCELLED' })).status, 400, 'not doing it needs a reason');
  assert.equal((await taker.me.post(`/hospital/tasks/${id}/close`, { status: 'DONE', result: '120/80' })).status, 200);
  assert.equal((await taker.me.post(`/hospital/tasks/${id}/close`, { status: 'DONE' })).status, 409);
  assert.match((await newest(doctor)).text, /finished: Take the blood pressure again\. 120\/80$/);
  assert.equal((await doctor.me.get('/hospital/tasks?list=CLOSED')).rows[0].result, '120/80');
});

test('a task about a patient shows in the record, and only for someone the giver may open', async () => {
  const stranger = await newPatient(desk.me);
  const { patient } = await walkIn();
  const give = (patientId) => doctor.me.post('/hospital/tasks', { title: 'Weigh them', assigneeId: nurse.id, patientId, requestKey: key() });
  assert.equal((await give(stranger.id)).status, 404);
  assert.equal((await give(patient.id)).status, 201);
  assert.equal((await lab.me.post('/hospital/tasks', { title: 'x', role: 'NURSE', patientId: patient.id, requestKey: key() })).status, 400);
  assert.equal((await nurse.me.get(`/hospital/records/${patient.id}/tasks`)).tasks.length, 1);
  assert.equal((await desk.me.get(`/hospital/records/${patient.id}/tasks`)).tasks.length, 0, 'the desk sees only its own');
});

test('what is left at the end of a shift goes to a colleague, and back to the role when someone leaves', async () => {
  const [going, coming] = [await newStaff(admin, 'NURSE', 'Gita Going'), await newStaff(admin, 'NURSE', 'Kamal Coming')];
  for (const title of ['One', 'Two']) await doctor.me.post('/hospital/tasks', { title, assigneeId: going.id, requestKey: key() });
  assert.equal((await going.me.post('/hospital/tasks/hand-over', { assigneeId: going.id })).status, 400);
  assert.equal((await going.me.post('/hospital/tasks/hand-over', { assigneeId: coming.id })).message, '2 tasks handed over');
  assert.equal((await going.me.post('/hospital/tasks/hand-over', { assigneeId: coming.id })).status, 409);
  assert.equal((await newest(coming)).text, 'Gita Going handed 2 tasks over to you');
  assert.equal((await coming.me.get('/hospital/tasks')).total, 2);

  const before = (await nurse.me.get('/hospital/tasks?list=ROLE')).total;
  await admin.patch(`/hospital/staff/${coming.id}`, { isActive: false });
  assert.equal((await nurse.me.get('/hospital/tasks?list=ROLE')).total, before + 2);
});

test('patients to phone: tomorrow, not yet back, and due for a vaccination', async () => {
  const list = (kind) => desk.me.get(`/hospital/reminders?kind=${kind}`);
  const call = (row, outcome, note) => desk.me.post('/hospital/reminders', { kind: row.kind, sourceId: row.id, outcome, note });

  const booked = await newPatient(desk.me, { phone: '9800000001' });
  await desk.me.post('/hospital/appointments', { patientId: booked.id, doctorId: doctor.id, startsAt: `${dayFrom(1)}T09:00:00+05:45` });
  const [tomorrow] = (await list('APPOINTMENT')).rows;
  assert.equal(tomorrow.patient.name, booked.name);

  await call(tomorrow, 'NO_ANSWER');
  const again = (await list('APPOINTMENT')).rows[0];
  assert.deepEqual([again.calls.length, again.calls[0].by], [1, 'Dipa Desk'], 'nobody picked up: still to call');
  assert.equal((await call(tomorrow, 'REACHED', 'Is coming')).status, 201);
  assert.equal((await list('APPOINTMENT')).total, 0);
  assert.equal((await call(tomorrow, 'REACHED')).status, 409);
  assert.equal((await desk.me.get('/hospital/reminders/calls')).rows[0].note, 'Is coming');

  const { patient, visit } = await walkIn();
  await doctor.me.post(`/hospital/records/${patient.id}/vaccinations`, { vaccine: 'Tetanus', givenOn: localDay(), givenHere: true, batchNo: 'T1', nextDueOn: dayFrom(5) });
  await doctor.me.put(`${visit}/consultation`, { diagnosis: 'x', medicines: [], followUpOn: dayFrom(2), finish: true });
  const [back] = (await list('FOLLOW_UP')).rows;
  assert.deepEqual([back.patient.name, back.day, back.doctor.name], [patient.name, dayFrom(2), 'Dr Own']);
  const due = await list('VACCINATION');
  assert.equal(due.rows[0].day, dayFrom(5));
  assert.ok(!JSON.stringify(due).includes('Tetanus'), 'which vaccine is for the record only');
  assert.deepEqual(due.counts, { APPOINTMENT: 0, FOLLOW_UP: 1, VACCINATION: 1 });

  await desk.me.post('/hospital/appointments', { patientId: patient.id, doctorId: doctor.id, startsAt: `${dayFrom(1)}T09:15:00+05:45` });
  assert.equal((await list('FOLLOW_UP')).total, 0, 'booked: no need to call');
  assert.equal((await nurse.me.get('/hospital/reminders')).status, 403);
});

test('the audit log has changes and opened records, without passwords or medical words', async () => {
  const { patient, visit } = await walkIn();
  await doctor.me.get(`/hospital/records/${patient.id}`);
  await doctor.me.get(`/hospital/records/${patient.id}`);
  await doctor.me.post(`${visit}/allergies`, { substance: 'Penicillin' });
  const { service } = await admin.post('/hospital/services', { name: 'Dressing', price: 100 });
  await admin.patch(`/hospital/services/${service.id}`, { price: 150 });
  await admin.patch(`/hospital/staff/${nurse.id}`, { phone: '9811111111', password: 'another-horse-1' });

  const about = await admin.get(`/hospital/audit?patientId=${patient.id}`);
  assert.deepEqual(about.rows.slice(0, 2).map((row) => row.text), ['Allergies updated', 'Opened the record'], 'newest first');
  assert.equal(about.rows.filter((row) => row.text === 'Opened the record').length, 1, 'opened again at once is one entry');
  assert.equal(about.rows.find((row) => row.text === 'Allergies updated').details, null);
  assert.equal(about.rows[0].user.name, 'Dr Own');

  const everything = await admin.get('/hospital/audit?pageSize=100');
  const price = everything.rows.find((row) => row.address === `PATCH /services/${service.id}`);
  assert.deepEqual([price.subject, price.details, price.user.id], ['Dressing', { price: 150 }, adminId]);
  const staff = everything.rows.find((row) => row.address === `PATCH /staff/${nurse.id}`);
  assert.deepEqual(staff.details, { phone: '9811111111' });
  assert.ok(!JSON.stringify(everything).match(/another-horse|Penicillin/));

  assert.equal((await doctor.me.get('/hospital/audit')).status, 403);
  await assert.rejects(prisma.auditEntry.deleteMany({ where: { hospitalId } }), /cannot be changed/);
});

test('sign-ins are in the log, also those that failed', async () => {
  const me = browser();
  await me.post('/auth/login', { email: lab.email, password: 'wrong-horse-1' });
  await me.post('/auth/login', { email: lab.email, password: PASSWORD });
  await me.post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'better-horse-2' });
  // The failed one is written after its answer.
  let texts = [];
  for (let tries = 0; tries < 50 && texts.length < 4; tries++) {
    texts = (await admin.get(`/hospital/audit?userId=${lab.id}`)).rows.filter((row) => row.address === 'Sign in').map((row) => row.text);
  }
  assert.deepEqual(texts.sort(), ['Changed their own password', 'Signed in', 'Signed in', 'Wrong password']);
  assert.equal((await admin.get(`/hospital/audit?userId=${lab.id}&kind=SIGN_IN_FAILED`)).total, 1);
});
