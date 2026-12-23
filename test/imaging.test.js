import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const statuses = (answers) => answers.map((answer) => answer.status).sort();
let keys = 0;
const pay = (total, more) => ({ payment: { method: 'CASH', requestKey: `imaging-${++keys}`, expectedTotal: total, ...more } });
const REPORT = { findings: 'Both lungs are clear.', impression: 'Normal chest.' };

/** A hospital with two examinations on its list and a patient in front of the doctor. */
async function newRadiology() {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: radiology } = await newStaff(admin, 'RADIOGRAPHER');
  const doctor = await newDoctor(admin);
  const add = async (values) => (await admin.post('/hospital/imaging/studies', values)).study;
  const chest = await add({ name: 'Chest X-ray', kind: 'XRAY', price: 500 });
  const belly = await add({ name: 'Ultrasound, abdomen', kind: 'ULTRASOUND', price: 1200, preparation: 'Nothing to eat for 6 hours' });
  const patient = await newPatient(desk);
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  const visit = `/hospital/appointments/${appointment.id}`;
  const order = async (studyIds, more) => (await doctor.me.post(`${visit}/imaging-orders`, { studyIds, ...more })).visit.imagingOrders[0];
  const path = (id) => `/hospital/imaging/orders/${id}`;
  const payFor = (id, total, more) => desk.post(`${path(id)}/pay`, pay(total, more));
  const take = (id, studyId, body = {}) => radiology.post(`${path(id)}/studies/${studyId}/pictures`, body);
  const report = (id, studyId, body = REPORT) => radiology.put(`${path(id)}/studies/${studyId}/report`, body);
  return { admin, hospitalId, desk, radiology, doctor, patient, visit, chest, belly, order, path, payFor, take, report };
}

test('the list of examinations: radiology and the admin keep it, names are unique', async () => {
  const { admin, desk, radiology, chest } = await newRadiology();
  assert.equal((await radiology.post('/hospital/imaging/studies', { name: 'chest x-ray', kind: 'XRAY', price: 1 })).status, 409);
  assert.equal((await radiology.post('/hospital/imaging/studies', { name: 'Knee', kind: 'PHOTO', price: 1 })).status, 400);
  assert.equal((await radiology.post('/hospital/imaging/studies', { name: 'Knee', kind: 'XRAY', price: -1 })).status, 400);
  assert.equal((await radiology.patch(`/hospital/imaging/studies/${chest.id}`, { name: 'Chest X-ray', kind: 'XRAY', price: 650 })).study.price, 650);
  await admin.patch(`/hospital/imaging/studies/${chest.id}`, { isActive: false });
  assert.deepEqual((await desk.get('/hospital/imaging/studies?active=true')).rows.map((row) => row.name), ['Ultrasound, abdomen']);
  assert.equal((await desk.post('/hospital/imaging/studies', { name: 'Knee', kind: 'XRAY', price: 1 })).status, 403);
});

test('from order to report: paid first, then pictures, then the report reaches the doctor', async () => {
  const { radiology, doctor, visit, chest, belly, order, payFor, take, report, path } = await newRadiology();
  const { id, studies, amountDue } = await order([chest.id, belly.id], { note: 'Cough for 3 weeks', isUrgent: true });
  assert.equal(amountDue, 1700);
  assert.equal((await take(id, studies[0].id)).code, 'PAYMENT_REQUIRED');
  assert.equal((await payFor(id, 1700)).order.status, 'WAITING');
  assert.equal((await doctor.me.get(visit)).appointment.imaging, 'IN_LAB');

  assert.equal((await report(id, studies[0].id)).code, 'NOT_TAKEN');
  const both = await Promise.all([take(id, studies[0].id, { note: 'Portable' }), take(id, studies[0].id)]);
  assert.deepEqual(statuses(both), [201, 409]);
  assert.equal((await radiology.get(path(id))).order.status, 'WAITING'); // one of two
  assert.equal((await take(id, studies[1].id)).order.status, 'TAKEN');

  assert.equal((await report(id, studies[0].id, { findings: 'x' })).status, 400);
  assert.equal((await report(id, studies[0].id, { ...REPORT, readBy: 'Dr Karki' })).order.status, 'TAKEN');
  const done = await report(id, studies[1].id, { findings: 'Gallstone, 8 mm.', impression: 'Gallstone.' });
  assert.equal(done.order.status, 'DONE');
  assert.ok(done.order.doneAt);

  const seen = (await doctor.me.get(`${visit}/visit`)).visit.imagingOrders[0];
  assert.deepEqual(seen.studies.map((study) => study.report.impression), ['Normal chest.', 'Gallstone.']);
  assert.equal(seen.studies[0].report.readBy, 'Dr Karki');
  assert.equal((await doctor.me.get(visit)).appointment.imaging, 'READY');
});

test('the next picture need not wait for the report of the last one', async () => {
  const { doctor, visit, chest, order, payFor, take } = await newRadiology();
  const { id, studies } = await order([chest.id]);
  await payFor(id, 500);
  await take(id, studies[0].id);
  const again = (more) => doctor.me.post(`${visit}/imaging-orders`, { studyIds: [chest.id], ...more });
  const refused = await again();
  assert.equal(refused.code, 'ALREADY_ORDERED');
  assert.match(refused.message, /Chest X-ray \(.+, waiting for the report\)\.$/);
  assert.deepEqual((await again({ anyway: ['ALREADY_ORDERED'] })).visit.imagingOrders.map((row) => row.status), ['UNPAID', 'TAKEN']);
});

test('the lists: urgent pictures first, but to pay the latest first', async () => {
  const { desk, radiology, doctor, chest, payFor } = await newRadiology();
  const ids = [];
  for (const isUrgent of [false, true, false]) {
    const { id: patientId } = await newPatient(desk);
    const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId, doctorId: doctor.id });
    const { visit } = await doctor.me.post(`/hospital/appointments/${appointment.id}/imaging-orders`, { studyIds: [chest.id], isUrgent });
    ids.push(visit.imagingOrders[0].id);
  }
  const list = async (status) => (await radiology.get(`/hospital/imaging/orders?status=${status}`)).rows.map((row) => row.id);
  assert.deepEqual(await list('UNPAID'), [ids[2], ids[1], ids[0]]);
  for (const id of ids) await payFor(id, 500);
  assert.deepEqual(await list('WAITING'), [ids[1], ids[0], ids[2]]);
});

test('a report is corrected with a reason, and the first one stays on record', async () => {
  const { chest, order, payFor, take, report } = await newRadiology();
  const { id, studies: [{ id: studyId }] } = await order([chest.id]);
  await payFor(id, 500);
  await take(id, studyId);
  await report(id, studyId);
  assert.equal((await report(id, studyId)).status, 200); // sent twice: one report
  const changed = { ...REPORT, impression: 'Small shadow on the left.' };
  assert.equal((await report(id, studyId, changed)).code, 'CHANGED_ELSEWHERE');
  assert.equal((await report(id, studyId, { ...changed, version: 1 })).status, 400); // why?
  const { report: now, replaced } = (await report(id, studyId, { ...changed, version: 1, reason: 'Read again' })).order.studies[0];
  assert.deepEqual([now.version, now.impression, replaced.length, replaced[0].impression], [2, 'Small shadow on the left.', 1, 'Normal chest.']);
  await assert.rejects(prisma.imagingReport.deleteMany({ where: { orderStudyId: studyId } }), /cannot be changed/);
});

test('money: taxed by its own rule, paid once, refunded before the pictures or after the report', async () => {
  const { admin, desk, radiology, chest, belly, order, payFor, take, report, path } = await newRadiology();
  await admin.post('/hospital/tax-rules', { name: 'Scan tax', ratePercent: 10, appliesTo: 'IMAGING' });
  const { id, studies, amountDue } = await order([chest.id]);
  assert.equal(amountDue, 550);
  assert.equal((await payFor(id, 500)).code, 'TOTAL_CHANGED');
  const same = pay(550);
  const twice = await Promise.all([1, 2].map(() => desk.post(`${path(id)}/pay`, same)));
  assert.equal(new Set(twice.map((answer) => answer.bill.id)).size, 1);

  const refund = (billId) => admin.post(`/hospital/bills/${billId}/refund`, { reason: 'x', method: 'CASH' });
  assert.equal((await refund(twice[0].bill.id)).status, 200);
  assert.equal((await radiology.get(path(id))).order.status, 'UNPAID');
  const { bill } = await payFor(id, 550);
  const other = await order([belly.id]);
  const paid = await payFor(other.id, other.amountDue);
  assert.equal((await desk.post(`${path(other.id)}/cancel`)).status, 200);
  assert.deepEqual((await admin.get('/hospital/notifications')).rows.filter((notice) => notice.page === 'BILL').map((notice) => notice.targetId), [paid.bill.id]);
  assert.equal((await refund(paid.bill.id)).status, 200);
  await take(id, studies[0].id);
  assert.equal((await refund(bill.id)).code, 'RADIOLOGY_WORKING');
  await report(id, studies[0].id);
  assert.equal((await refund(bill.id)).status, 200);
  const income = await admin.get('/hospital/reports/income');
  assert.equal(income.kinds.find((row) => row.kind === 'IMAGING').amount, 0);
});

test('an admitted patient: on the account of the stay, and off it again when cancelled', async () => {
  const { admin, desk, radiology, doctor, chest, belly, take, path } = await newRadiology();
  const { wards: [ward] } = await admin.post('/hospital/wards', { name: 'General', dailyPrice: 100, bedCount: 2 });
  const patient = await newPatient(desk);
  // Ordered at the desk first, then admitted: it can move to the stay.
  const before = (await desk.post('/hospital/imaging/orders', { patientId: patient.id, studyIds: [belly.id] })).order;
  assert.equal(before.studies[0].name, 'Ultrasound, abdomen');
  assert.equal((await desk.post(`${path(before.id)}/put-on-stay`)).code, 'NOT_ADMITTED');
  const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: ward.beds[0].id });
  assert.equal((await desk.post(`${path(before.id)}/put-on-stay`)).order.status, 'WAITING');

  const stay = `/hospital/admissions/${admission.id}`;
  const [made] = (await doctor.me.post(`${stay}/imaging-orders`, { studyIds: [chest.id] })).admission.care.imagingOrders;
  assert.equal(made.status, 'WAITING');
  const opened = (await desk.get(stay)).admission;
  assert.equal(opened.account.total, 100 + 1200 + 500);
  assert.equal(opened.leaving.resultsToCome, 2);
  assert.ok(!JSON.stringify(opened).includes('Chest'));
  assert.equal((await doctor.me.post(`${stay}/imaging-orders/${made.id}/cancel`)).status, 200);
  assert.equal((await desk.get(stay)).admission.account.total, 1300);
  await take(before.id, before.studies[0].id);
  assert.equal((await desk.post(`${path(before.id)}/cancel`)).code, 'RADIOLOGY_WORKING');
  assert.ok(radiology);
});

test('privacy: reports for radiology and the doctor only, and nothing across hospitals', async () => {
  const { admin, desk, doctor, visit, chest, order, payFor, take, report, path } = await newRadiology();
  const { me: nurse } = await newStaff(admin, 'NURSE');
  const { id, studies } = await order([chest.id], { note: 'Lump' });
  const { bill } = await payFor(id, 500);
  await take(id, studies[0].id);
  await report(id, studies[0].id);
  for (const who of [desk, admin]) {
    const seen = JSON.stringify([await who.get(path(id)), await who.get('/hospital/imaging/orders'), await who.get(`/hospital/bills/${bill.id}`)]);
    assert.ok(!/Chest|lungs|Lump/.test(seen));
    assert.ok(seen.includes('X-ray or scan'));
    assert.equal((await who.put(`${path(id)}/studies/${studies[0].id}/report`, REPORT)).status, 403);
  }
  assert.ok(!JSON.stringify(await nurse.get(`${visit}/visit`)).includes('imagingOrders'));
  assert.equal((await doctor.me.get(path(id))).status, 403);

  const other = await newRadiology();
  assert.equal((await other.radiology.get(path(id))).status, 404);
  assert.equal((await other.report(id, studies[0].id)).status, 404);
  // My own order with another order's examination in the address.
  const mine = await other.order([other.chest.id]);
  assert.equal((await other.take(mine.id, studies[0].id)).status, 404);
});
