import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { judge, rangeFor, readNumber } from '../src/utils/labRange.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const statuses = (answers) => answers.map((answer) => answer.status).sort();
let keys = 0;
const pay = (expectedTotal, more = {}) => ({ payment: { method: 'CASH', requestKey: `key-${++keys}`, expectedTotal, ...more } });

const HAEMOGLOBIN = { name: 'Haemoglobin', unit: 'g/dL', menLow: 13, menHigh: 17, womenLow: 12, womenHigh: 15, childLow: 11, childHigh: 14 };
const PLATELETS = { name: 'Platelets', unit: '/µL', menLow: 150000, menHigh: 450000, womenLow: 150000, womenHigh: 450000 };

/** A hospital with a lab, a patient waiting for the doctor, and two tests: blood (300) and urine (200). */
async function newLab() {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin);
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: lab } = await newStaff(admin, 'LAB_TECHNICIAN');
  const patient = await newPatient(desk, { gender: 'FEMALE', dateOfBirth: '1990-01-01' });
  const addTest = async (values) => (await admin.post('/hospital/lab/tests', values)).test;
  const blood = await addTest({ name: 'Blood count', sample: 'BLOOD', price: 300, parts: [HAEMOGLOBIN, PLATELETS] });
  const urine = await addTest({ name: 'Urine test', sample: 'URINE', price: 200, parts: [{ name: 'Protein', isText: true, normalText: 'Negative' }] });

  const arrive = async (patientId = patient.id) => {
    const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId, doctorId: doctor.id });
    return `/hospital/appointments/${appointment.id}`;
  };
  const visit = await arrive();
  const order = async (testIds, more = {}, path = visit) => {
    const answer = await doctor.me.post(`${path}/lab-orders`, { testIds, ...more });
    return answer.visit?.labOrders[0] ?? answer;
  };
  const payFor = (id, total, more) => desk.post(`/hospital/lab/orders/${id}/pay`, pay(total, more));
  const sample = (id, body) => lab.post(`/hospital/lab/orders/${id}/samples`, body);
  const results = (id, tests) => lab.put(`/hospital/lab/orders/${id}/results`, { tests });
  /** Ordered, paid and sampled: ready for results. */
  const atBench = async (testIds, total) => {
    const { id } = await order(testIds);
    await payFor(id, total);
    return (await sample(id)).order;
  };
  return { admin, hospitalId, doctor, desk, lab, patient, blood, urine, visit, arrive, addTest, order, payFor, sample, results, atBench };
}

test('ranges: men, women, children, and nobody guessed at', () => {
  const part = { isText: false, ...HAEMOGLOBIN };
  const born = (years) => `${Number(localDay().slice(0, 4)) - years}-01-01`;
  assert.deepEqual(rangeFor(part, { gender: 'MALE', dateOfBirth: born(40) }), { low: 13, high: 17 });
  assert.deepEqual(rangeFor(part, { gender: 'FEMALE', dateOfBirth: null }), { low: 12, high: 15 });
  assert.deepEqual(rangeFor(part, { gender: 'MALE', dateOfBirth: born(8) }), { low: 11, high: 14 });
  assert.deepEqual(rangeFor({ ...part, childLow: null, childHigh: null }, { gender: 'MALE', dateOfBirth: born(8) }), { low: null, high: null });
  assert.deepEqual(rangeFor(part, { gender: 'OTHER', dateOfBirth: born(40) }), { low: null, high: null });
  assert.deepEqual(rangeFor({ isText: false, ...PLATELETS }, { gender: 'OTHER', dateOfBirth: null }), { low: 150000, high: 450000 });

  const range = { isText: false, low: 5, high: 10 };
  const flags = { 4.99: 'LOW', 5: 'NORMAL', 10: 'NORMAL', 10.01: 'HIGH', '<5': 'LOW', '<7': null, '>10': 'HIGH', '>7': null };
  for (const [value, flag] of Object.entries(flags)) assert.equal(judge(value, range), flag, value);
  assert.equal(judge('<0.5', { isText: false, low: null, high: 1 }), 'NORMAL');
  assert.equal(judge('7', { isText: false, low: null, high: null }), null);
  assert.equal(judge(' negative ', { isText: true, normalText: 'Negative' }), 'NORMAL');
  assert.equal(judge('Trace', { isText: true, normalText: 'Negative' }), 'UNUSUAL');
  assert.equal(readNumber('1,50,000').text, '150000');
  assert.equal(readNumber('12.5.1'), null);
});

test('the test list: checked, and editable by the admin and the lab only', async () => {
  const { admin, lab, desk, doctor, blood } = await newLab();
  const valid = { name: 'Sugar', sample: 'BLOOD', price: 100, parts: [{ name: 'Glucose', unit: 'mg/dL', menLow: 70, menHigh: 100 }] };
  for (const bad of [{ name: 'blood COUNT' }, { parts: [] }, { sample: 'TEARS' }, { price: -1 }, { parts: [{ name: '' }] }, { parts: [{ name: 'x', menLow: 9, menHigh: 1 }] }, { parts: [null] }]) {
    assert.ok([400, 409].includes((await lab.post('/hospital/lab/tests', { ...valid, ...bad })).status), JSON.stringify(bad));
  }
  assert.equal((await lab.post('/hospital/lab/tests', valid)).status, 201);
  assert.equal((await admin.put(`/hospital/lab/tests/${blood.id}`, { ...valid, name: 'Blood count' })).test.parts.length, 1);
  assert.equal((await doctor.me.get('/hospital/lab/tests?active=true&search=count')).total, 1);
  for (const who of [desk, doctor.me]) assert.equal((await who.post('/hospital/lab/tests', valid)).status, 403);
});

test('from the doctor and back: ordered, paid, sampled, reported', async () => {
  const { doctor, desk, lab, blood, urine, visit, order, payFor, sample, results } = await newLab();
  const { id, status, amountDue } = await order([blood.id, urine.id], { isUrgent: true, note: 'Fasting' });
  assert.deepEqual([status, amountDue], ['UNPAID', 500]);
  assert.equal((await desk.get(visit)).appointment.lab, 'TO_PAY');
  assert.equal((await sample(id)).code, 'PAYMENT_REQUIRED');

  const paid = await payFor(id, 500);
  assert.equal(paid.status, 201);
  assert.equal(paid.order.status, 'WAITING');
  const opened = (await lab.get(`/hospital/lab/orders/${id}`)).order;
  const [count, protein] = opened.tests;
  assert.deepEqual([count.parts[0].low, count.parts[0].high], [12, 15]); // a woman's range
  assert.equal((await results(id, [{ id: count.id, values: { 1: '11' } }])).code, 'NO_SAMPLE');

  // Blood first: its results can go in while the urine is still to come.
  const first = (await sample(id, { types: ['BLOOD'] })).order;
  assert.deepEqual([first.status, first.samples.length], ['WAITING', 1]);
  assert.equal((await results(id, [{ id: count.id, values: { 1: '11', 2: '1,50,000' } }])).order.status, 'WAITING');
  const seen = (await doctor.me.get(`${visit}/visit`)).visit.labOrders[0];
  assert.deepEqual(seen.tests[0].report.results.map((row) => [row.name, row.value, row.flag]), [['Haemoglobin', '11', 'LOW'], ['Platelets', '150000', 'NORMAL']]);
  assert.equal(seen.tests[1].report, null);
  assert.equal((await desk.get(visit)).appointment.lab, 'IN_LAB');

  assert.equal((await sample(id)).order.status, 'SAMPLED');
  assert.equal((await sample(id)).code, 'ALREADY_SAMPLED');
  const done = await results(id, [{ id: protein.id, values: { 1: 'Trace' } }]);
  assert.equal(done.order.status, 'DONE');
  assert.equal(done.order.tests[1].report.results[0].flag, 'UNUSUAL');
  assert.equal((await doctor.me.get(visit)).appointment.lab, 'READY');
});

test('results: checked as typed, corrected with a reason, and the first one stays on record', async () => {
  const { lab, blood, urine, atBench, results } = await newLab();
  const { id, tests } = await atBench([blood.id, urine.id], 500);
  const [count] = tests;
  const enter = (values, more) => results(id, [{ id: count.id, values, ...more }]);
  assert.equal((await enter({ 1: 'twelve' })).message, 'Haemoglobin must be a number, such as 12.5 or <0.1');
  assert.equal((await enter({ 1: ' ' })).status, 400);
  assert.equal((await enter({ 1: 12 })).status, 400);
  assert.equal((await results(id, [{ id: 999999, values: { 1: '1' } }])).status, 400);

  await enter({ 1: '1.25' });
  await enter({ 1: '1.25' }); // sent twice: one report
  assert.equal((await enter({ 1: '12.5' })).code, 'CHANGED_ELSEWHERE');
  assert.equal((await enter({ 1: '12.5' }, { version: 1 })).status, 400); // why?
  const fixed = await enter({ 1: '12.5' }, { version: 1, reason: 'Typing mistake' });
  const { report, replaced } = fixed.order.tests[0];
  assert.deepEqual([report.version, report.results[0].value, report.reason], [2, '12.5', 'Typing mistake']);
  assert.deepEqual([replaced.length, replaced[0].results[0].value], [1, '1.25']);
  assert.equal((await enter({ 1: '13' }, { version: 1, reason: 'Old window' })).code, 'CHANGED_ELSEWHERE');

  const refused = /cannot be changed/;
  await assert.rejects(prisma.labResult.updateMany({ where: { report: { orderTestId: count.id } }, data: { value: '1' } }), refused);
  await assert.rejects(prisma.labReport.deleteMany({ where: { orderTestId: count.id } }), refused);
  await assert.rejects(prisma.labSample.updateMany({ where: { orderId: id }, data: { sampleNo: 99 } }), refused);
  assert.ok(lab);
});

test('changing a range later does not change what an old report says', async () => {
  const { admin, lab, blood, atBench, results } = await newLab();
  const { id, tests } = await atBench([blood.id], 300);
  await results(id, [{ id: tests[0].id, values: { 1: '12.2' } }]);
  await admin.put(`/hospital/lab/tests/${blood.id}`, { name: 'Blood count', sample: 'BLOOD', price: 900, parts: [{ ...HAEMOGLOBIN, womenLow: 12.5 }] });
  const { order } = await lab.get(`/hospital/lab/orders/${id}`);
  assert.deepEqual([order.tests[0].report.results[0].low, order.tests[0].report.results[0].flag, order.tests[0].price], [12, 'NORMAL', 300]);
  assert.equal(order.tests[0].parts[0].low, 12.5);
});

test('a bad sample is recorded and replaced, and sample numbers are never repeated', async () => {
  const { lab, desk, arrive, blood, urine, order, payFor, sample, results } = await newLab();
  const { id } = await order([blood.id]);
  await payFor(id, 300);
  const { samples } = (await sample(id)).order;
  const reject = (sampleId, reason = 'Clotted') => lab.post(`/hospital/lab/samples/${sampleId}/reject`, { reason });
  assert.equal((await reject(samples[0].id, '')).status, 400);
  assert.equal((await reject(samples[0].id)).order.status, 'WAITING');
  assert.equal((await reject(samples[0].id)).code, 'REJECTED');
  const again = (await sample(id)).order;
  assert.deepEqual(again.samples.map((row) => [row.sampleNo, row.rejectReason]), [[1, 'Clotted'], [2, null]]);
  await results(id, [{ id: again.tests[0].id, values: { 1: '13' } }]);
  assert.equal((await reject(again.samples[1].id)).code, 'HAS_RESULTS');

  // Several at the same moment, each needing two samples.
  const orders = [];
  for (let i = 0; i < 4; i++) {
    const other = await newPatient(desk);
    const { id: next } = await order([blood.id, urine.id], {}, await arrive(other.id));
    await payFor(next, 500);
    orders.push(next);
  }
  const taken = await Promise.all([...orders, orders[0]].map((next) => sample(next)));
  assert.deepEqual(statuses(taken), [201, 201, 201, 201, 409]);
  const numbers = taken.filter((answer) => answer.order).flatMap((answer) => answer.order.samples.map((row) => row.sampleNo));
  assert.deepEqual(numbers.sort((a, b) => a - b), [3, 4, 5, 6, 7, 8, 9, 10]);
});

test('without a doctor: the desk orders for someone who came only for tests', async () => {
  const { desk, doctor, lab, admin, patient, blood, payFor } = await newLab();
  const add = (testIds, patientId = patient.id) => desk.post('/hospital/lab/orders', { patientId, testIds, note: 'Sent by City Hospital' });
  const made = await Promise.all([add([blood.id]), add([blood.id])]);
  assert.deepEqual(statuses(made), [201, 409]); // clicked twice: one order
  assert.equal(made.find((answer) => answer.status === 409).code, 'ALREADY_ORDERED');
  const { order } = made.find((answer) => answer.status === 201);
  assert.equal(order.tests[0].name, 'Blood count');
  const { bill } = await payFor(order.id, 300);
  assert.equal(bill.lines[0].description, 'Blood count');

  assert.equal((await add([])).status, 400);
  assert.equal((await add([999999])).status, 400);
  await admin.patch(`/hospital/lab/tests/${blood.id}`, { isActive: false });
  assert.equal((await add([blood.id], (await newPatient(desk)).id)).status, 400);
  // A doctor orders during a visit, not for just anyone; the lab does not order.
  assert.equal((await doctor.me.post('/hospital/lab/orders', { patientId: patient.id, testIds: [blood.id] })).status, 403);
  assert.equal((await lab.post('/hospital/lab/orders', { patientId: patient.id, testIds: [blood.id] })).status, 403);
});

test('a test that is not done yet is asked about, and then ordered again: a second culture, or one never paid for', async () => {
  const { admin, desk, patient, blood, urine, order, payFor, sample } = await newLab();
  const { id: first } = await order([blood.id]);
  // Weeks later another doctor neither sees that order in the visit nor may cancel it.
  const other = await newDoctor(admin, { name: 'Dr Other' });
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: other.id });
  const again = (more) => other.me.post(`/hospital/appointments/${appointment.id}/lab-orders`, { testIds: [blood.id, urine.id], ...more });
  const refused = await again();
  assert.equal(refused.code, 'ALREADY_ORDERED');
  assert.match(refused.message, /^Already ordered for this patient: Blood count \(.+, \d+ \w+ \d{4}, not paid yet\)\.$/);
  const { visit } = await again({ anyway: ['ALREADY_ORDERED'] });
  assert.deepEqual(visit.labOrders.map((row) => [row.status, row.tests.length]), [['UNPAID', 2]]);

  await payFor(first, 300);
  await sample(first);
  assert.match((await again()).message, /Blood count \(.+, waiting for the results\), Blood count \(Dr Other, .+, not paid yet\), Urine test \(Dr Other, /);
  assert.equal((await desk.post('/hospital/lab/orders', { patientId: patient.id, testIds: [urine.id], anyway: ['ALREADY_ORDERED'] })).status, 201, 'the desk too');
});

test('money: paid once, taxed by the lab rule, refunded before the lab starts or after it is done', async () => {
  const { admin, desk, lab, blood, order, payFor, sample, results } = await newLab();
  await admin.post('/hospital/tax-rules', { name: 'Lab tax', ratePercent: 10, appliesTo: 'LAB' });
  const { id, amountDue } = await order([blood.id]);
  assert.equal(amountDue, 330);
  assert.equal((await payFor(id, 300)).code, 'TOTAL_CHANGED');
  const same = pay(330);
  const twice = await Promise.all([1, 2].map(() => desk.post(`/hospital/lab/orders/${id}/pay`, same)));
  assert.equal(new Set(twice.map((answer) => answer.bill.id)).size, 1);
  assert.equal((await payFor(id, 330)).code, 'NOT_PAYABLE');

  const refund = (billId) => admin.post(`/hospital/bills/${billId}/refund`, { reason: 'x', method: 'CASH' });
  assert.equal((await refund(twice[0].bill.id)).status, 200);
  assert.equal((await lab.get(`/hospital/lab/orders/${id}`)).order.status, 'UNPAID');
  const { bill } = await payFor(id, 330);
  const { tests } = (await sample(id)).order;
  assert.equal((await refund(bill.id)).code, 'LAB_WORKING');
  await results(id, [{ id: tests[0].id, values: { 1: '13' } }]);
  assert.equal((await refund(bill.id)).status, 200);
  assert.equal((await lab.get(`/hospital/lab/orders/${id}`)).order.status, 'DONE');
});

test('cancelling: only before the lab starts, and a doctor only their own', async () => {
  const { admin, doctor, desk, blood, urine, visit, order, payFor, sample } = await newLab();
  const first = await order([blood.id]);
  assert.equal((await doctor.me.post(`${visit}/lab-orders/${first.id}/cancel`, { reason: 'Not needed' })).visit.labOrders.length, 0);
  const second = await order([blood.id]);
  const { bill } = await payFor(second.id, 300);
  assert.equal((await desk.post(`/hospital/lab/orders/${second.id}/cancel`)).order.status, 'CANCELLED');
  const told = (await admin.get('/hospital/notifications')).rows.filter((notice) => notice.page === 'BILL');
  assert.deepEqual(told.map((notice) => notice.targetId), [bill.id], 'the money is to go back, not for the unpaid one');
  assert.ok(!told[0].text.includes('Blood count'));
  assert.equal((await sample(second.id)).code, 'CANCELLED');
  assert.equal((await admin.post(`/hospital/bills/${bill.id}/refund`, { reason: 'Cancelled', method: 'CASH' })).status, 200);

  const third = await order([blood.id]);
  await payFor(third.id, 300);
  await sample(third.id);
  assert.equal((await desk.post(`/hospital/lab/orders/${third.id}/cancel`)).code, 'LAB_WORKING');

  const { order: atDesk } = await desk.post('/hospital/lab/orders', { patientId: third.patient.id, testIds: [urine.id] });
  assert.equal((await doctor.me.post(`${visit}/lab-orders/${atDesk.id}/cancel`)).status, 404);
});

test('privacy: results for the lab and the doctor, names only where needed, nothing across hospitals', async () => {
  const { admin, desk, doctor, lab, visit, blood, atBench, results } = await newLab();
  const { me: nurse } = await newStaff(admin, 'NURSE');
  const { id, tests, paidBill, samples } = await atBench([blood.id], 300);
  await results(id, [{ id: tests[0].id, values: { 1: '7.7' } }]);

  for (const who of [desk, admin]) {
    const seen = JSON.stringify([await who.get(`/hospital/lab/orders/${id}`), await who.get('/hospital/lab/orders'), await who.get(`/hospital/bills/${paidBill.id}`), await who.get('/hospital/bills')]);
    assert.ok(!/Blood count|Haemoglobin|7\.7/.test(seen));
    assert.ok(seen.includes('Lab test'));
    assert.equal((await who.put(`/hospital/lab/orders/${id}/results`, { tests: [{ id: tests[0].id, values: { 1: '9' } }] })).status, 403);
  }
  assert.ok(!JSON.stringify(await nurse.get(`${visit}/visit`)).includes('labOrders'));
  assert.equal((await nurse.get(`/hospital/lab/orders/${id}`)).status, 403);
  assert.equal((await doctor.me.get(`/hospital/lab/orders/${id}`)).status, 403); // doctors read them on the visit
  assert.equal((await lab.get(`${visit}/visit`)).status, 403); // and the lab reads no notes

  const other = await newLab();
  assert.equal((await other.lab.get(`/hospital/lab/orders/${id}`)).status, 404);
  assert.equal((await other.results(id, [{ id: tests[0].id, values: { 1: '9' } }])).status, 404);
  assert.equal((await other.sample(id)).status, 404);
  assert.equal((await other.lab.post(`/hospital/lab/samples/${samples[0].id}/reject`, { reason: 'x' })).status, 404);
  assert.equal((await other.payFor(id, 300)).status, 404);
  assert.equal((await other.desk.post(`/hospital/lab/orders/${id}/cancel`)).status, 404);
  assert.equal((await other.admin.put(`/hospital/lab/tests/${blood.id}`, { name: 'x' })).status, 404);
  assert.equal((await other.order([blood.id])).status, 400);
  assert.equal((await other.lab.get('/hospital/lab/orders')).total, 0);
});

test('the queue: urgent first, found by patient or sample number', async () => {
  const { desk, lab, arrive, blood, order, payFor, sample } = await newLab();
  const ids = [];
  for (const isUrgent of [false, true, false]) {
    const patient = await newPatient(desk);
    const { id } = await order([blood.id], { isUrgent }, await arrive(patient.id));
    await payFor(id, 300);
    ids.push(id);
  }
  const queue = await lab.get('/hospital/lab/orders?status=WAITING');
  assert.deepEqual(queue.rows.map((row) => row.id), [ids[1], ids[0], ids[2]]);
  assert.equal(queue.counts.WAITING, 3);
  const { samples } = (await sample(ids[2])).order;
  assert.ok((await lab.get(`/hospital/lab/orders?search=${samples[0].sampleNo}`)).rows.some((row) => row.id === ids[2]));
});

test('to pay: the latest first, so orders nobody ever paid for do not push today off the first page', async () => {
  const { desk, arrive, blood, order } = await newLab();
  const ids = [];
  for (const isUrgent of [true, false, false]) {
    const patient = await newPatient(desk);
    ids.unshift((await order([blood.id], { isUrgent }, await arrive(patient.id))).id);
  }
  assert.deepEqual((await desk.get('/hospital/lab/orders?status=UNPAID')).rows.map((row) => row.id), ids);
});
