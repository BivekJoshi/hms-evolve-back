import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** Check-up packages: tests, examinations and services sold together, at one price, on one bill. */

before(startApp);
after(stopApp);

const PACKAGES = '/hospital/packages';
const SALES = `${PACKAGES}/sales`;
const today = localDay();
const key = () => crypto.randomUUID();
const pay = (expectedTotal, more) => ({ method: 'CASH', requestKey: key(), expectedTotal, ...more });
const statuses = (answers) => answers.map((answer) => answer.status).sort();

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}
async function refused(answer, code, status = 409) {
  const result = await answer;
  assert.deepEqual([result.status, result.code], [status, code], result.message);
  return result;
}

/** 'Whole body': blood 300, urine 200, chest 500 and two dressings of 100. 1,200 singly, 900 together. */
async function newClinic({ price = 900 } = {}) {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: lab } = await newStaff(admin, 'LAB_TECHNICIAN');
  const { me: radiology } = await newStaff(admin, 'RADIOGRAPHER');
  const doctor = await newDoctor(admin);
  const newTest = async (name, cost) => (await must(admin.post('/hospital/lab/tests', { name, sample: 'BLOOD', price: cost, parts: [{ name: 'Value' }] }))).test;
  const [blood, urine] = [await newTest('Blood count', 300), await newTest('Urine test', 200)];
  const { study: chest } = await must(admin.post('/hospital/imaging/studies', { name: 'Chest X-ray', kind: 'XRAY', price: 500 }));
  const { service: dressing } = await must(admin.post('/hospital/services', { name: 'Dressing', price: 100 }));
  const body = { name: 'Whole body', price, note: 'Come without breakfast.', testIds: [blood.id, urine.id], studyIds: [chest.id], services: [{ serviceId: dressing.id, quantity: 2 }] };
  const { package: whole } = await must(admin.post(PACKAGES, body));
  const patient = await newPatient(desk);
  const read = async (id = whole.id) => (await must(desk.get(PACKAGES))).packages.find((item) => item.id === id);
  const sell = async (payment, { item, person = patient, who = desk, ...more } = {}) => {
    const chosen = item ?? (await read());
    return who.post(SALES, { patientId: person.id, packageId: chosen.id, seenAt: chosen.updatedAt, payment, ...more });
  };
  const refund = (bill) => admin.post(`/hospital/bills/${bill.id}/refund`, { reason: 'Went home', method: 'CASH', requestKey: key() });
  const sampleAll = (id) => lab.post(`/hospital/lab/orders/${id}/samples`);
  const writeAll = async (id) => {
    const { order } = await must(lab.get(`/hospital/lab/orders/${id}`));
    return must(lab.put(`/hospital/lab/orders/${id}/results`, { tests: order.tests.map((item) => ({ id: item.id, values: { 1: '12' } })) }));
  };
  const scanAll = async (id) => {
    const { order } = await must(radiology.get(`/hospital/imaging/orders/${id}`));
    await must(radiology.post(`/hospital/imaging/orders/${id}/studies/${order.studies[0].id}/pictures`, {}));
    return must(radiology.put(`/hospital/imaging/orders/${id}/studies/${order.studies[0].id}/report`, { findings: 'Clear lungs.', impression: 'Nothing unusual.' }));
  };
  return { admin, hospitalId, desk, lab, radiology, doctor, blood, urine, chest, dressing, body, whole, patient, read, sell, refund, sampleAll, writeAll, scanAll };
}

test('the list: what is in a package, what it costs singly, and what may not be saved', async () => {
  const { admin, desk, lab, doctor, blood, chest, dressing, body, whole, read } = await newClinic();
  assert.deepEqual([whole.price, whole.partsTotal, whole.saves, whole.canSell, whole.note], [900, 1200, 300, true, 'Come without breakfast.']);
  assert.deepEqual(whole.parts.map(({ kind, name, price, quantity }) => [kind, name, price, quantity]), [
    ['LAB', 'Blood count', 300, 1],
    ['LAB', 'Urine test', 200, 1],
    ['IMAGING', 'Chest X-ray', 500, 1],
    ['SERVICE', 'Dressing', 100, 2],
  ]);
  const wrong = [
    { name: '' }, { name: 'x'.repeat(121) }, { price: -1 }, { price: 'x' }, { price: '' }, { note: 'x'.repeat(501) },
    { testIds: [], studyIds: [], services: [] }, { testIds: [blood.id, blood.id] }, { testIds: ['1'] }, { testIds: 'x' }, { testIds: [999999] }, { testIds: [null] },
    { studyIds: [chest.id, 999999] }, { services: 'x' }, { services: [null] }, { services: [{ serviceId: dressing.id, quantity: 0 }] }, { services: [{ serviceId: dressing.id, quantity: 1.5 }] },
    { services: [{ serviceId: dressing.id }, { serviceId: dressing.id }] }, { testIds: Array.from({ length: 31 }, (_, i) => i + 1) },
  ];
  for (const change of wrong) assert.equal((await admin.post(PACKAGES, { ...body, name: 'Other', ...change })).status, 400, JSON.stringify(change).slice(0, 80));
  assert.equal((await admin.post(PACKAGES, { ...body, name: 'whole BODY' })).status, 409);
  assert.equal((await admin.put(`${PACKAGES}/999999`, body)).status, 404);
  assert.equal((await admin.put(`${PACKAGES}/${whole.id}`, {})).status, 400);
  assert.equal((await admin.put(`${PACKAGES}/${whole.id}`, { ...body, name: 'WHOLE body' })).status, 200, 'its own name');

  assert.equal((await desk.post(PACKAGES, body)).status, 403);
  assert.equal((await desk.put(`${PACKAGES}/${whole.id}`, body)).status, 403);
  for (const who of [lab, doctor.me]) assert.equal((await who.get(PACKAGES)).status, 403);

  // Prices are those of today, and a part that is turned off stops the sale
  await must(admin.patch(`/hospital/services/${dressing.id}`, { name: 'Dressing', price: 150 }));
  assert.deepEqual([(await read()).partsTotal, (await read()).saves], [1300, 400]);
  await must(admin.patch(`/hospital/lab/tests/${blood.id}`, { isActive: false }));
  assert.deepEqual([(await read()).canSell, (await read()).notInUse], [false, ['Blood count']]);
  await must(admin.put(`${PACKAGES}/${whole.id}`, body), 'what is in it can stay');
  assert.equal((await admin.post(PACKAGES, { ...body, name: 'Other' })).status, 400, 'but it can’t come in');
  await must(admin.put(`${PACKAGES}/${whole.id}`, { ...body, testIds: [] }));
  assert.equal((await read()).canSell, true);
});

test('sold: one bill at list prices with the difference as its discount, and both orders paid', async () => {
  const { admin, desk, hospitalId, whole, patient, sell } = await newClinic();
  await must(admin.post('/hospital/tax-rules', { name: 'Health tax', ratePercent: 5, appliesTo: 'LAB' }));
  await refused(sell(pay(900)), 'TOTAL_CHANGED');
  // 1,200 less 300; the tests are 5 of 12 parts of it, so 375 of the 900 is taxed
  const { bill, sale } = await must(sell(pay(918.75)));
  assert.deepEqual([bill.subtotal, bill.discount, bill.discountReason, bill.total], [1200, 300, 'Whole body', 918.75]);
  assert.deepEqual(bill.lines.map(({ kind, description, quantity, unitPrice }) => [kind, description, quantity, unitPrice]).sort(), [
    ['IMAGING', 'Chest X-ray', 1, 500],
    ['LAB', 'Blood count', 1, 300],
    ['LAB', 'Urine test', 1, 200],
    ['SERVICE', 'Dressing', 2, 100],
  ]);
  assert.deepEqual(bill.package, { id: sale.id, name: 'Whole body', note: 'Come without breakfast.' });
  assert.deepEqual([sale.status, sale.lab.count, sale.lab.ready, sale.imaging.count, sale.bill.id, sale.patient.id], ['WAITING', 2, 0, 1, bill.id, patient.id]);
  for (const path of [`/hospital/lab/orders/${sale.lab.id}`, `/hospital/imaging/orders/${sale.imaging.id}`]) {
    const { order } = await must(desk.get(path));
    assert.deepEqual([order.status, order.paidBill.id, order.amountDue], ['WAITING', bill.id, 0]);
  }
  const saved = await prisma.packageSale.findMany({ where: { hospitalId } });
  assert.deepEqual(saved.map((row) => [row.packageId, row.billId]), [[whole.id, bill.id]]);
  await assert.rejects(prisma.packageSale.update({ where: { id: sale.id }, data: { name: 'x' } }));

  // Changing the package afterwards changes nothing that was sold
  await must(admin.put(`${PACKAGES}/${whole.id}`, { name: 'Small', price: 1, testIds: [], studyIds: [], services: [{ serviceId: whole.parts[3].id, quantity: 1 }] }));
  assert.equal((await must(desk.get(`${SALES}/${sale.id}`))).sale.name, 'Whole body');
});

test('parts that cost less than the package cost what they cost; free and to the paisa', async () => {
  const dear = await newClinic({ price: 1500 });
  assert.equal(dear.whole.saves, 0);
  const { bill } = await must(dear.sell(pay(1200)));
  assert.deepEqual([bill.discount, bill.discountReason, bill.total], [0, null, 1200]);

  const free = await newClinic({ price: 0 });
  const { sale } = await must(free.sell(pay(0)));
  assert.equal(sale.bill.total, 0);
  await must(free.sampleAll(sale.lab.id));

  const odd = await newClinic({ price: 899.99 });
  assert.equal((await must(odd.sell(pay(899.99)))).bill.discount, 300.01);
});

test('sent twice it is sold once, and two desks at once are asked', async () => {
  const { desk, admin, sell, read, hospitalId } = await newClinic();
  const payment = pay(900);
  const twice = await Promise.all([sell(payment), sell(payment)]);
  assert.deepEqual(statuses(twice), [201, 201]);
  assert.equal(twice[0].sale.id, twice[1].sale.id);
  assert.equal((await must(sell(payment))).sale.id, twice[0].sale.id);
  const count = () => Promise.all(['packageSale', 'labOrder', 'imagingOrder', 'bill'].map((table) => prisma[table].count({ where: { hospitalId } })));
  assert.deepEqual(await count(), [1, 1, 1, 1]);
  // The same key for somebody else is not theirs, nor is a key an ordinary bill used
  const other = await newPatient(desk);
  await refused(sell(payment, { person: other }), 'ALREADY_SENT');

  // Other keys: the second one is told of every part that is on its way, in one question
  const { message } = await refused(sell(pay(900)), 'ALREADY_ORDERED');
  assert.match(message, /Blood count/);
  assert.match(message, /Chest X-ray/);
  assert.deepEqual(await count(), [1, 1, 1, 1]);
  await must(sell(pay(900), { anyway: ['ALREADY_ORDERED'] }));
  assert.deepEqual(await count(), [2, 2, 2, 2]);
  const both = await Promise.all([sell(pay(900), { person: other }), sell(pay(900), { person: other, who: admin })]);
  assert.deepEqual(statuses(both), [201, 409]);
  assert.equal(both.find((answer) => answer.status === 409).code, 'ALREADY_ORDERED');
  assert.equal((await read()).sold, 3);
});

test('changed or turned off in between: refused, and nothing is written', async () => {
  const { admin, desk, hospitalId, blood, dressing, body, whole, read, sell } = await newClinic();
  const seen = await read();
  await must(admin.put(`${PACKAGES}/${whole.id}`, { ...body, testIds: [blood.id], price: 900 }));
  await refused(sell(pay(900), { item: seen }), 'PACKAGE_CHANGED');
  await refused(sell(pay(900), { item: { id: whole.id } }), 'PACKAGE_CHANGED');
  // A list price that rises above changes the discount, not what the patient pays
  const again = await read();
  await must(admin.patch(`/hospital/services/${dressing.id}`, { name: 'Dressing', price: 10 }));
  await refused(sell(pay(900), { item: again }), 'TOTAL_CHANGED'); // now 820 singly
  await must(admin.patch(`/hospital/services/${dressing.id}`, { isActive: false }));
  assert.match((await refused(sell(pay(820), { item: again }), 'PACKAGE_CHANGED')).message, /Dressing/);
  await must(admin.patch(`/hospital/services/${dressing.id}`, { isActive: true }));
  await must(admin.put(`${PACKAGES}/${whole.id}`, { isActive: false }));
  await refused(sell(pay(820)), 'PACKAGE_CHANGED');
  await must(admin.put(`${PACKAGES}/${whole.id}`, { isActive: true }));

  for (const more of [{ discount: 10, discountReason: 'Friend' }, { insuranceId: 1 }, { services: [{ serviceId: dressing.id, quantity: 1 }] }]) {
    assert.equal((await sell(pay(820, more))).status, 400, JSON.stringify(more));
  }
  const now = await read();
  for (const wrong of [{}, { patientId: 999999, packageId: now.id }, { patientId: 1.5, packageId: now.id }, { packageId: now.id }]) {
    assert.ok([400, 404].includes((await desk.post(SALES, { seenAt: now.updatedAt, payment: pay(820), ...wrong })).status), JSON.stringify(wrong));
  }
  assert.deepEqual([await prisma.bill.count({ where: { hospitalId } }), await prisma.labOrder.count({ where: { hospitalId } }), await prisma.packageSale.count({ where: { hospitalId } })], [0, 0, 0]);
});

test('nobody sells one for a patient who died, whatever is in it', async () => {
  const { admin, desk, dressing, patient, read, sell } = await newClinic();
  const { package: small } = await must(admin.post(PACKAGES, { name: 'Dressings', price: 150, services: [{ serviceId: dressing.id, quantity: 2 }] }));
  const item = await read(small.id);
  assert.equal((await must(sell(pay(150), { item }))).sale.status, 'NOTHING_TO_WAIT_FOR');
  await prisma.patient.update({ where: { id: patient.id }, data: { diedAt: new Date() } });
  await refused(sell(pay(150), { item }), 'PATIENT_DIED');
  assert.equal((await desk.get(SALES)).rows.length, 1);
});

test('how far it is, and who sees which part of it', async () => {
  const { admin, hospitalId, desk, lab, radiology, doctor, patient, sell, sampleAll, writeAll, scanAll } = await newClinic();
  const { sale } = await must(sell(pay(900)));
  const status = async () => (await must(desk.get(SALES))).rows[0].status;
  assert.equal(await status(), 'WAITING');
  const pharmacist = (await newStaff(admin, 'PHARMACIST')).me;
  const nurse = (await newStaff(admin, 'NURSE')).me;
  for (const who of [pharmacist, nurse]) {
    assert.equal((await who.get(SALES)).status, 403);
    assert.equal((await who.get(`${SALES}/${sale.id}`)).status, 403);
  }
  for (const who of [lab, radiology, doctor.me]) assert.equal((await who.post(SALES, {})).status, 403);

  await must(sampleAll(sale.lab.id));
  assert.equal(await status(), 'STARTED');
  await writeAll(sale.lab.id);
  assert.equal(await status(), 'STARTED');
  const half = (await must(desk.get(`${SALES}/${sale.id}`))).sale;
  assert.deepEqual([half.lab.ready, half.lab.count, half.imaging.ready], [2, 2, 0]);
  await scanAll(sale.imaging.id);
  assert.equal(await status(), 'READY');

  const open = async (who) => (await must(who.get(`${SALES}/${sale.id}`))).sale;
  for (const who of [desk, admin]) {
    const seen = await open(who);
    assert.deepEqual(seen.labOrder.tests.map((item) => item.name), ['Blood count', 'Urine test']);
    assert.doesNotMatch(JSON.stringify(seen), /"report"|"results"|Clear lungs|Nothing unusual/);
  }
  const forLab = await open(lab);
  assert.equal(forLab.labOrder.tests[0].report.results[0].value, '12');
  assert.deepEqual([forLab.imagingOrder, forLab.imaging, forLab.bill, forLab.isWhole], [null, null, null, false]);
  const forRadiology = await open(radiology);
  assert.equal(forRadiology.imagingOrder.studies[0].report.findings, 'Clear lungs.');
  assert.deepEqual([forRadiology.labOrder, forRadiology.lab], [null, null]);

  // A doctor sees those of their own patients
  assert.equal((await doctor.me.get(`${SALES}/${sale.id}`)).status, 404);
  assert.equal((await doctor.me.get(SALES)).total, 0);
  await must(desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id }));
  const forDoctor = await open(doctor.me);
  assert.equal(forDoctor.labOrder.tests[0].report.results[0].value, '12');
  assert.equal(forDoctor.imagingOrder.studies[0].report.impression, 'Nothing unusual.');
  assert.deepEqual([forDoctor.bill, forDoctor.isWhole], [null, true]);
  const opened = () => prisma.auditEntry.findFirst({ where: { hospitalId, text: 'Opened the results of a check-up package', userId: doctor.me.id ?? undefined } });
  for (let tries = 0; tries < 20 && !(await opened()); tries += 1) await new Promise((resolve) => setTimeout(resolve, 50)); // it is written after the answer
  assert.equal((await opened())?.patientId, patient.id);
});

test('a package of one kind only shows to those who work on it', async () => {
  const { admin, lab, radiology, blood, sell, read } = await newClinic();
  const { package: small } = await must(admin.post(PACKAGES, { name: 'Blood only', price: 100, testIds: [blood.id] }));
  const { sale } = await must(sell(pay(100), { item: await read(small.id) }));
  assert.equal(sale.imaging, null);
  assert.equal((await radiology.get(`${SALES}/${sale.id}`)).status, 404);
  assert.deepEqual([(await radiology.get(SALES)).total, (await lab.get(SALES)).total], [0, 1]);
});

test('refunded before the work starts or after it is done, as any bill for tests', async () => {
  const { desk, sell, refund, read, sampleAll, writeAll, scanAll } = await newClinic();
  const { bill, sale } = await must(sell(pay(900)));
  assert.equal((await read()).sold, 1);
  await must(refund(bill));
  const { rows } = await must(desk.get(SALES));
  assert.equal(rows[0].status, 'REFUNDED');
  assert.equal((await read()).sold, 0);
  assert.equal((await must(desk.get(`/hospital/lab/orders/${sale.lab.id}`))).order.status, 'UNPAID');
  // It can be paid again on its own at the list price, and the sale stays given back
  await must(desk.post(`/hospital/lab/orders/${sale.lab.id}/pay`, { payment: pay(500) }));
  assert.equal((await must(desk.get(SALES))).rows[0].status, 'REFUNDED');

  const next = await must(sell(pay(900), { anyway: ['ALREADY_ORDERED'] }));
  await must(sampleAll(next.sale.lab.id));
  await refused(refund(next.bill), 'LAB_WORKING');
  await writeAll(next.sale.lab.id);
  await scanAll(next.sale.imaging.id);
  await must(refund(next.bill));
  assert.equal((await desk.post(`/hospital/bills/${next.bill.id}/refund`, { reason: 'x', method: 'CASH', requestKey: key() })).status, 403);
});

test('the list by day and by patient, and the count of a period', async () => {
  const { desk, whole, patient, sell } = await newClinic();
  const other = await newPatient(desk, { name: 'Sita Gurung' });
  const [first, second] = [(await must(sell(pay(900)))).sale, (await must(sell(pay(900), { person: other }))).sale];
  const list = async (query = '') => (await must(desk.get(`${SALES}${query}`))).rows.map((row) => row.id);
  assert.deepEqual(await list(), [second.id, first.id]);
  assert.deepEqual(await list(`?patientId=${patient.id}`), [first.id]);
  assert.deepEqual(await list('?patientId=x'), []);
  assert.deepEqual(await list('?search=gurung'), [second.id]);
  assert.deepEqual(await list(`?day=${today}`), [second.id, first.id]);
  assert.deepEqual(await list(`?day=${moveDay(today, -1)}`), []);
  assert.deepEqual(await list('?page=2'), []);

  const sold = async (query) => (await must(desk.get(`${PACKAGES}${query}`))).packages.find((item) => item.id === whole.id).sold;
  assert.equal(await sold(`?from=${today}&to=${today}`), 2);
  assert.equal(await sold(`?from=${moveDay(today, -9)}&to=${moveDay(today, -1)}`), 0);
  assert.equal(await sold('?from=x&to=y'), 2);
});

test('a deposit pays for a package as for any bill, and has its money back after a refund', async () => {
  const { desk, patient, sell, refund } = await newClinic();
  const inDeposit = async () => (await must(desk.get(`/hospital/billing-options?patientId=${patient.id}`))).deposit?.TREATMENT;
  await must(desk.post(`/hospital/deposits/${patient.id}`, { treatment: 1000, method: 'CASH', requestKey: key() }));
  const { bill } = await must(sell({ requestKey: key(), expectedTotal: 900, fromDeposit: 900 }));
  assert.deepEqual([bill.fromDeposit, await inDeposit()], [900, 100]);
  await must(refund(bill));
  assert.equal(await inDeposit(), 1000);
});

test('sold to an unknown patient, it goes along when they turn out to have a record', async () => {
  const { desk, patient, sell } = await newClinic();
  const { visit } = await must(desk.post('/hospital/emergency', { unknown: { gender: 'MALE' }, cameBy: 'WALKED', complaint: 'Dizzy', requestKey: key() }));
  const { bill, sale } = await must(sell(pay(900), { person: visit.patient }));
  await must(desk.post(`/hospital/emergency/${visit.id}/identify`, { patientId: patient.id, reason: 'Citizenship card', anyway: ['DIFFERENT'] }));
  const { sale: now } = await must(desk.get(`${SALES}/${sale.id}`));
  assert.deepEqual([now.patient.id, now.bill.id, now.labOrder.patient.id, now.imagingOrder.patient.id], [patient.id, bill.id, patient.id, patient.id]);
  await refused(sell(pay(900), { person: visit.patient }), 'JOINED', 404);
});
