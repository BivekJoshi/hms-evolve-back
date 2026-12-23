import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { judgeControl } from '../src/utils/controlRules.js';
import { isCritical } from '../src/utils/labRange.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `safety-${++keys}`;
const DAY = 24 * 60 * 60 * 1000;
const dayFromNow = (days) => localDay(new Date(Date.now() + days * DAY));

/** A lab with free tests: potassium, with critical limits, and a culture answered in words. */
async function newLab() {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin);
  const other = await newDoctor(admin, { name: 'Dr Other' });
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: lab } = await newStaff(admin, 'LAB_TECHNICIAN', 'Lab Person');
  const { me: nurse } = await newStaff(admin, 'NURSE');
  const patient = await newPatient(desk);
  const add = async (values) => (await admin.post('/hospital/lab/tests', { price: 0, sample: 'BLOOD', ...values })).test;
  const potassium = await add({ name: 'Potassium', parts: [{ name: 'Potassium', unit: 'mmol/L', menLow: 3.5, menHigh: 5.1, womenLow: 3.5, womenHigh: 5.1, criticalLow: 2.5, criticalHigh: 6.5 }] });
  const culture = await add({ name: 'Blood culture', parts: [{ name: 'Growth', isText: true, normalText: 'None', criticalText: 'Seen, Heavy' }] });
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  const visit = `/hospital/appointments/${appointment.id}`;
  /** Ordered by the doctor, and the sample taken. */
  const atBench = async (testIds) => {
    const { visit: opened } = await doctor.me.post(`${visit}/lab-orders`, { testIds });
    return (await lab.post(`/hospital/lab/orders/${opened.labOrders[0].id}/samples`)).order;
  };
  const enter = (order, values, more = {}) => lab.put(`/hospital/lab/orders/${order.id}/results`, { tests: order.tests.map((item, i) => ({ id: item.id, values: { 1: values[i] } })).filter((item) => item.values[1]), ...more });
  const waiting = async (me) => (await me.get('/hospital/lab/critical')).rows;
  return { admin, hospitalId, doctor, other, desk, lab, nurse, patient, potassium, culture, visit, atBench, enter, waiting };
}

test('critical: at or beyond the limits, in numbers and in words', () => {
  const part = { isText: false, criticalLow: 2.5, criticalHigh: 6.5 };
  assert.deepEqual(['2.5', '2.6', '6.4', '6.5', '<2', '>7', '<7', '>2', 'x'].map((value) => isCritical(value, part)), [true, false, false, true, true, true, false, false, false]);
  assert.equal(isCritical('0', { isText: false, criticalLow: null, criticalHigh: 5 }), false);
  const words = { isText: true, criticalText: 'Seen, Heavy' };
  assert.deepEqual([' seen ', 'HEAVY', 'None'].map((value) => isCritical(value, words)), [true, true, false]);
  assert.equal(isCritical('anything', { isText: true, criticalText: null }), false);
});

test('a critical result goes to the doctor who ordered it, then to every doctor, and is answered once', async () => {
  const { lab, doctor, other, nurse, desk, enter, atBench, waiting, potassium, culture } = await newLab();
  const order = await atBench([potassium.id, culture.id]);
  const saved = await enter(order, ['Seen', '6.9']); // by name: the culture comes first
  assert.equal(saved.status, 200, saved.message);
  assert.deepEqual(saved.order.tests.map((item) => item.report.critical.status), ['OPEN', 'OPEN']);

  const [mine] = await waiting(doctor.me);
  assert.equal((await doctor.me.get('/hospital/notifications/unread')).critical, 2);
  assert.ok((await doctor.me.get('/hospital/notifications')).rows.some((row) => row.isUrgent && row.text.startsWith('Critical:') && row.text.includes('6.9')));
  assert.equal(mine.page, 'VISIT');
  assert.equal((await waiting(other.me)).length, 0, 'not yet everyone’s');
  assert.equal((await waiting(lab)).length, 2);
  assert.equal((await nurse.get('/hospital/lab/critical')).status, 403);
  assert.equal((await desk.get('/hospital/notifications/unread')).critical, 0);

  await prisma.$executeRaw`ALTER TABLE critical_results DISABLE TRIGGER USER`;
  await prisma.criticalResult.update({ where: { id: mine.id }, data: { createdAt: new Date(Date.now() - 31 * 60 * 1000) } });
  await prisma.$executeRaw`ALTER TABLE critical_results ENABLE TRIGGER USER`;
  assert.deepEqual((await waiting(other.me)).map((row) => row.id), [mine.id], 'half an hour later every doctor sees it');

  const path = `/hospital/lab/critical/${mine.id}/answer`;
  assert.equal((await doctor.me.post(path, {})).status, 400, 'a doctor says what they do');
  const both = await Promise.all([doctor.me.post(path, { answer: 'Calcium given' }), other.me.post(path, { answer: 'I will go' })]);
  assert.deepEqual(both.map((item) => item.status).sort(), [200, 409]);

  // The lab reaches someone by phone about the other.
  const [left] = await waiting(lab);
  const phone = `/hospital/lab/critical/${left.id}/answer`;
  assert.equal((await lab.post(phone, { toldName: 'Nurse Maya' })).status, 400, 'it has to be repeated back');
  assert.equal((await lab.post(phone, { toldName: 'Nurse Maya', repeated: true })).status, 200);
  assert.equal((await waiting(doctor.me)).length, 0);
  const past = (await lab.get('/hospital/lab/critical?list=ANSWERED')).rows;
  assert.deepEqual(past.map((row) => row.status).sort(), ['SEEN', 'TOLD']);
  await assert.rejects(prisma.criticalResult.update({ where: { id: left.id }, data: { toldName: 'Someone else' } }), 'final in the database too');
});

test('correcting a critical result takes it back; a walk-in test is every doctor’s at once', async () => {
  const { lab, desk, doctor, other, enter, atBench, waiting, potassium } = await newLab();
  const order = await atBench([potassium.id]);
  const { order: entered } = await enter(order, ['7']);
  const fixed = await lab.put(`/hospital/lab/orders/${order.id}/results`, { tests: [{ id: order.tests[0].id, values: { 1: '4.2' }, version: 1, reason: 'Typed wrong' }] });
  assert.equal(fixed.status, 200, fixed.message);
  assert.equal((await waiting(doctor.me)).length, 0);
  assert.equal(entered.tests[0].report.critical.status, 'OPEN');
  assert.equal(fixed.order.tests[0].replaced[0].critical.status, 'REPLACED');

  const someone = await newPatient(desk, { name: 'Only Tests' });
  const { order: walkIn } = await desk.post('/hospital/lab/orders', { patientId: someone.id, testIds: [potassium.id] });
  const { order: sampled } = await lab.post(`/hospital/lab/orders/${walkIn.id}/samples`);
  await enter(sampled, ['2.1']);
  assert.equal((await waiting(doctor.me)).length, 1);
  assert.equal((await waiting(other.me))[0].page, 'LAB_ORDER');
});

test('a critical result leads each doctor to a page they may open, or to none', async () => {
  const { lab, desk, doctor, other, enter, atBench, waiting, potassium, patient } = await newLab();
  const order = await atBench([potassium.id]);
  await enter(order, ['7']);
  await prisma.$executeRaw`ALTER TABLE critical_results DISABLE TRIGGER USER`;
  await prisma.criticalResult.updateMany({ where: { orderId: order.id }, data: { createdAt: new Date(Date.now() - 31 * 60 * 1000) } });
  await prisma.$executeRaw`ALTER TABLE critical_results ENABLE TRIGGER USER`;
  const place = async (me) => (await waiting(me)).map(({ page, canOpen }) => [page, canOpen])[0];
  assert.deepEqual(await place(doctor.me), ['VISIT', true]);
  assert.deepEqual(await place(other.me), ['VISIT', false], 'not their visit, and not their patient');
  assert.equal((await other.me.get(`/hospital/appointments/${(await waiting(other.me))[0].targetId}/visit`)).status, 404);
  await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: other.id });
  assert.deepEqual(await place(other.me), ['PATIENT_LAB', true], 'the patient comes to them too');
  assert.equal((await other.me.get(`/hospital/records/${(await waiting(other.me))[0].targetId}`)).status, 200);
  assert.equal((await place(lab))[1], true);

  const someone = await newPatient(desk, { name: 'Only Tests' });
  const { order: walkIn } = await desk.post('/hospital/lab/orders', { patientId: someone.id, testIds: [potassium.id] });
  await enter((await lab.post(`/hospital/lab/orders/${walkIn.id}/samples`)).order, ['2.1']);
  const [notice] = (await other.me.get('/hospital/notifications')).rows;
  assert.deepEqual([notice.page, notice.text.startsWith('Critical: Only Tests')], ['CRITICAL', true]);
});

test('a doctor who answered for somebody else hears when the result was wrong', async () => {
  const { lab, desk, doctor, other, enter, waiting, potassium } = await newLab();
  const someone = await newPatient(desk, { name: 'Only Tests' });
  const { order } = await desk.post('/hospital/lab/orders', { patientId: someone.id, testIds: [potassium.id] });
  await enter((await lab.post(`/hospital/lab/orders/${order.id}/samples`)).order, ['7']);
  const [{ id }] = await waiting(other.me);
  assert.equal((await other.me.post(`/hospital/lab/critical/${id}/answer`, { answer: 'Phoned, comes back' })).status, 200);
  const { tests: [test] } = order;
  assert.equal((await lab.put(`/hospital/lab/orders/${order.id}/results`, { tests: [{ id: test.id, values: { 1: '4.2' }, version: 1, reason: 'Other tube' }] })).status, 200);
  const told = async (me) => (await me.get('/hospital/notifications')).rows.filter((notice) => notice.text.startsWith('Corrected: Only Tests, Potassium 4.2 mmol/L') && notice.isUrgent).length;
  assert.deepEqual([await told(other.me), await told(doctor.me)], [1, 0]);
});

test('the rules for a control', () => {
  const verdict = (...runs) => { const { verdict: word, rule } = judgeControl(runs[0], runs.slice(1)); return rule ? `${word} ${rule}` : word; };
  assert.equal(verdict(1.9), 'OK');
  assert.equal(verdict(-2.1), 'WARNING 1-2s');
  assert.equal(verdict(3.1), 'OUT 1-3s');
  assert.equal(verdict(2.1, 2.2), 'OUT 2-2s');
  assert.equal(verdict(2.1, 0, 2.2), 'WARNING 1-2s', 'not in a row');
  assert.equal(verdict(-2.1, 2.2), 'OUT R-4s');
  assert.equal(verdict(1.1, 1.2, 1.3, 1.4), 'OUT 4-1s');
  assert.equal(verdict(1.1, 1.2, -1.3, 1.4), 'OK');
  assert.equal(verdict(...Array(10).fill(0.2)), 'OUT 10x');
  assert.equal(verdict(...Array(9).fill(0.2)), 'OK');
});

test('a control that is off, or not run, holds back results until there is a reason', async () => {
  const { admin, lab, doctor, atBench, enter, potassium, culture } = await newLab();
  const target = { testId: potassium.id, partName: 'Potassium', mean: 4, sd: 0.1 };
  const add = (more = {}) => lab.post('/hospital/lab/controls', { name: 'Level 1', lotNo: 'A1', expiresOn: dayFromNow(30), targets: [target], ...more });
  assert.equal((await add({ targets: [{ ...target, sd: 0 }] })).status, 400);
  assert.equal((await add({ targets: [{ testId: culture.id, partName: 'Growth', mean: 1, sd: 1 }] })).status, 400, 'words have no mean');
  assert.equal((await add({ expiresOn: dayFromNow(-1) })).status, 400);
  const { control } = await add();
  assert.ok(control.isDue);
  assert.equal((await add()).status, 409);
  assert.equal((await doctor.me.get('/hospital/lab/controls')).status, 403);

  const order = await atBench([potassium.id]);
  assert.match((await lab.get(`/hospital/lab/orders/${order.id}`)).order.tests[0].controlProblem, /not been run/);
  assert.equal((await enter(order, ['4.1'])).code, 'CONTROL_NEEDED');

  const run = (value, more = {}) => lab.post(`/hospital/lab/controls/${control.id}/runs`, { values: { [control.targets[0].id]: value }, ...more });
  assert.equal((await run('')).status, 400);
  assert.equal((await run('4.5')).control.targets[0].runs[0].rule, '1-3s');
  assert.equal((await enter(order, ['4.1'])).code, 'CONTROL_NEEDED', 'off');
  const ran = await run('4.05', { note: 'New reagent' });
  assert.equal(ran.control.targets[0].runs[0].verdict, 'OK');
  assert.equal(ran.control.isDue, false);
  assert.equal((await enter(order, ['4.1'])).status, 200);

  // Off again: with a reason it goes through, and the report says so.
  await run('4.5');
  const second = await atBench([potassium.id]);
  const { order: withReason } = await enter(second, ['4.2'], { controlReason: 'Measured on the other machine' });
  assert.equal(withReason.tests[0].report.controlReason, 'Measured on the other machine');

  // Switched off, the test goes on without one.
  assert.equal((await admin.patch(`/hospital/lab/controls/${control.id}`, { isActive: false })).control.isActive, false);
  assert.equal((await run('4')).code, 'CONTROL_OFF');
  const third = await atBench([potassium.id]);
  assert.equal((await enter(third, ['4.3'])).status, 200);
});

test('samples sent to another lab come back by themselves, or are called back', async () => {
  const { admin, lab, desk, atBench, enter, potassium, culture } = await newLab();
  const { lab: outside } = await admin.post('/hospital/lab/outside-labs', { name: 'City Lab', phone: '01-555' });
  assert.equal((await admin.post('/hospital/lab/outside-labs', { name: 'city lab' })).status, 409);
  // Their control doesn't matter here: another lab measures.
  await lab.post('/hospital/lab/controls', { name: 'Level 1', lotNo: 'A1', expiresOn: dayFromNow(30), targets: [{ testId: potassium.id, partName: 'Potassium', mean: 4, sd: 0.1 }] });

  const order = await atBench([potassium.id, culture.id]);
  const away = order.tests.find((item) => item.name === 'Potassium');
  const here = order.tests.find((item) => item.name === 'Blood culture');
  const send = (more = {}) => lab.post(`/hospital/lab/orders/${order.id}/send-outs`, { labId: outside.id, testIds: [away.id], expectedOn: dayFromNow(0), carrier: 'Ram', reference: 'CL-9', requestKey: 'one', ...more });
  const twice = await Promise.all([send(), send()]);
  assert.deepEqual(twice.map((item) => item.status), [201, 201]);
  assert.equal(twice[0].order.sendOuts.length, 1, 'two clicks, one parcel');
  assert.equal((await send({ requestKey: 'two' })).code, 'SENT_OUT');
  assert.equal((await lab.post(`/hospital/lab/samples/${order.samples[0].id}/reject`, { reason: 'x' })).code, 'SENT_OUT');
  assert.equal((await desk.get('/hospital/lab/send-outs')).status, 403);

  const [{ id: first }] = twice[0].order.sendOuts;
  const called = await lab.post(`/hospital/lab/send-outs/${first}/cancel`, { reason: 'They are closed' });
  assert.equal(called.order.tests.find((item) => item.id === away.id).outsideLab, null);
  assert.equal((await lab.post(`/hospital/lab/send-outs/${first}/cancel`, { reason: 'again' })).status, 409);
  assert.equal((await send({ requestKey: 'three' })).status, 201);

  const { rows: waiting } = await lab.get('/hospital/lab/send-outs');
  assert.deepEqual(waiting.map((row) => [row.lab.name, row.isLate, row.tests[0].name]), [['City Lab', false, 'Potassium']]);
  const put = (item, value) => lab.put(`/hospital/lab/orders/${order.id}/results`, { tests: [{ id: item.id, values: { 1: value } }] });
  await put(here, 'None');
  assert.equal((await lab.get('/hospital/lab/send-outs')).total, 1);
  const done = await put(away, '4.4');
  assert.equal(done.status, 200, done.message);
  assert.equal(done.order.tests.find((item) => item.id === away.id).outsideLab, 'City Lab');
  assert.equal((await lab.get('/hospital/lab/send-outs')).total, 0);
  assert.equal((await lab.get('/hospital/lab/send-outs?list=BACK')).total, 1);
});
