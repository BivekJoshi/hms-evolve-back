import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `leaving-${++keys}`;
const pharmacy = '/hospital/pharmacy';

/** A patient in a bed who was given 20 tablets out of two batches of 12. */
async function newStay() {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin, { name: 'Dr Rai' });
  const people = {};
  for (const [name, role] of Object.entries({ desk: 'RECEPTIONIST', nurse: 'NURSE', pharmacist: 'PHARMACIST', accountant: 'ACCOUNTANT' })) people[name] = (await newStaff(admin, role, name)).me;
  const { desk, pharmacist } = people;
  const { wards: [ward] } = await admin.post('/hospital/wards', { name: 'General', dailyPrice: 1000, bedCount: 2 });
  const patient = await newPatient(desk, { name: 'Mina' });
  const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: ward.beds[0].id });
  const path = `/hospital/admissions/${admission.id}`;
  const { medicine } = await pharmacist.post(`${pharmacy}/medicines`, { name: 'Amlodipine', strength: '5 mg', form: 'TABLET', price: 10, saleRule: 'PRESCRIPTION' });
  for (const [batchNo, expiresOn] of [['A', '2030-01-01'], ['B', '2031-01-01']]) await pharmacist.post(`${pharmacy}/stock/receive`, { medicineId: medicine.id, batchNo, expiresOn, quantity: 12, unitCost: 3.33, requestKey: key() });
  await doctor.me.post(`${path}/rounds`, { findings: 'x', medicines: [{ medicineId: medicine.id, name: 'Amlodipine 5 mg', quantity: 24 }], editor: key() });
  const { id: consultationId } = await prisma.consultation.findFirst({ where: { admissionId: admission.id } });
  const { prescription } = await pharmacist.get(`${pharmacy}/prescriptions/${consultationId}`);
  const give = (quantity) => pharmacist.post(`${pharmacy}/dispense`, { onStay: true, requestKey: key(), consultationId, allergiesAsked: true, lines: [{ medicineId: medicine.id, prescribedId: prescription.lines[0].id, quantity }] });
  assert.equal((await give(20)).status, 201);
  const read = async (who = desk) => (await who.get(path)).admission;
  const shelf = async () => (await pharmacist.get(`${pharmacy}/medicines/${medicine.id}`)).medicine;
  const queue = async () => (await pharmacist.get(`${pharmacy}/prescriptions`)).rows[0].status;
  return { admin, doctor: doctor.me, ...people, patient, medicine, path, consultationId, give, read, shelf, queue };
}

test('some of the medicines come back: only those leave the account, and the rest stay on it', async () => {
  const { pharmacist, desk, read, shelf, queue, give } = await newStay();
  const [charge] = (await read(pharmacist)).charges;
  assert.deepEqual([await queue(), (await shelf()).batches.map((batch) => batch.quantity)], ['PART', [4]]);
  const back = (returned, more) => pharmacist.post(`${pharmacy}/dispenses/${charge.dispenseId}/return`, { returned, backToStock: true, reason: 'Left over', ...more });
  for (const bad of ['x', [], [{ chargeId: charge.id, quantity: 21 }], [{ chargeId: charge.id, quantity: -1 }], [{ chargeId: charge.id + 50, quantity: 1 }]]) assert.equal((await back(bad)).status, 400, JSON.stringify(bad));
  const some = [{ chargeId: charge.id, quantity: 9 }];
  const twice = await Promise.all([back(some), back(some)]);
  assert.deepEqual(twice.map((answer) => answer.status).sort(), [200, 409]);

  // 8 of them had come from the batch that expires later, and one from the other.
  const { batches, available } = await shelf();
  assert.deepEqual([available, batches.map((batch) => [batch.batchNo, batch.quantity])], [13, [['A', 1], ['B', 12]]]);
  const admission = await read(pharmacist);
  assert.deepEqual(admission.charges.map((item) => [item.quantity, Boolean(item.cancelledAt)]), [[11, false], [20, true]]);
  assert.equal((await read()).total, 1000 + 110);
  assert.deepEqual(admission.leaving.medicines, { given: 20, returned: 9 });
  assert.equal(await queue(), 'DONE');
  const values = await prisma.stockMovement.aggregate({ _sum: { value: true }, where: { batch: { medicine: { name: 'Amlodipine' } } } });
  assert.equal(Number(values._sum.value), 43.29, '13 at 3.33');

  // What was kept can come back as well, and broken ones don't go on the shelf.
  const [kept] = admission.charges;
  const last = await pharmacist.post(`${pharmacy}/dispenses/${kept.dispenseId}/return`, { returned: [{ chargeId: kept.id, quantity: 1 }], backToStock: false, reason: 'Broken' });
  assert.equal(last.status, 200);
  assert.equal((await shelf()).available, 13);
  assert.deepEqual((await read(desk)).leaving.medicines, { given: 20, returned: 10 });
  assert.equal((await give(3)).status, 201, 'more can be given if the doctor’s number allows it');
});

test('before going home: who ticked what, what changed since, and what was still open', async () => {
  const { desk, nurse, pharmacist, accountant, doctor, path, read, give } = await newStay();
  const steps = async () => Object.fromEntries((await read()).leaving.steps.map(({ step, check }) => [step, check && (check.isOutdated ? 'outdated' : check.doneBy)]));
  assert.deepEqual(await steps(), { LINES_OUT: null, MEDICINES_BACK: null, EXPLAINED: null, PAPERS_GIVEN: null, BELONGINGS: null });
  const tick = (who, step, more) => who.post(`${path}/leaving`, { step, ...more });
  assert.equal((await tick(nurse, 'DANCED')).status, 400);
  for (const me of [accountant]) assert.equal((await tick(me, 'BELONGINGS')).status, 403);
  const both = await Promise.all([tick(nurse, 'LINES_OUT', { note: 'Cannula left hand' }), tick(nurse, 'LINES_OUT')]);
  assert.deepEqual(both.map((answer) => answer.status), [201, 201]);
  await tick(nurse, 'EXPLAINED');
  assert.equal((await tick(pharmacist, 'MEDICINES_BACK')).status, 201);
  assert.deepEqual(await steps(), { LINES_OUT: 'nurse', MEDICINES_BACK: 'pharmacist', EXPLAINED: 'nurse', PAPERS_GIVEN: null, BELONGINGS: null });

  await give(2);
  assert.equal((await steps()).MEDICINES_BACK, 'outdated');
  await tick(nurse, 'MEDICINES_BACK');
  assert.equal((await steps()).MEDICINES_BACK, 'nurse');
  const explained = (await read()).leaving.steps.find((item) => item.step === 'EXPLAINED').check;
  assert.equal((await desk.delete(`${path}/leaving/${explained.id}`)).status, 200);
  assert.equal((await desk.delete(`${path}/leaving/${explained.id}`)).status, 404);

  await doctor.post(`${path}/summary`, { diagnosis: 'Better', editor: key() });
  const { account } = await read();
  const left = await desk.post(`${path}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: account.total } });
  assert.equal(left.status, 201);
  assert.deepEqual(left.admission.openAtLeaving, ['EXPLAINED', 'PAPERS_GIVEN', 'BELONGINGS']);
  assert.equal((await tick(desk, 'PAPERS_GIVEN')).status, 201, 'the papers are often given right after paying');
  assert.deepEqual((await read()).openAtLeaving, ['EXPLAINED', 'PAPERS_GIVEN', 'BELONGINGS'], 'what was open then stays written');
  const { id } = await prisma.leavingCheck.findFirst({ where: { undoneAt: { not: null } } });
  await assert.rejects(prisma.leavingCheck.update({ where: { id }, data: { note: 'x' } }));
});
