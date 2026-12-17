import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, PASSWORD, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `off-${++keys}`;
const pharmacy = '/hospital/pharmacy';
const day = (n) => localDay(new Date(Date.now() + n * 24 * 60 * 60_000));

/** A pharmacist with 100 paracetamol at 2 each in one batch. */
async function newShelf({ expiresOn = day(400) } = {}) {
  const { admin, hospitalId } = await newHospital();
  const { me: pharmacist, id: pharmacistId } = await newStaff(admin, 'PHARMACIST', 'Nabin');
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { medicine } = await pharmacist.post(`${pharmacy}/medicines`, { name: 'Paracetamol', strength: '500 mg', form: 'TABLET', price: 5, saleRule: 'ANYONE' });
  await pharmacist.post(`${pharmacy}/stock/receive`, { medicineId: medicine.id, batchNo: 'P1', expiresOn, quantity: 100, unitCost: 2, requestKey: key() });
  const batch = await prisma.stockBatch.findFirst({ where: { medicineId: medicine.id } });
  const off = (quantity, more, who = pharmacist) => who.post(`${pharmacy}/stock/${batch.id}/write-off`, { kind: 'DAMAGED', quantity, reason: 'Got wet', requestKey: key(), ...more });
  const list = async (name = 'WAITING', who = admin) => who.get(`${pharmacy}/write-offs?list=${name}`);
  const read = async () => (await pharmacist.get(`${pharmacy}/medicines/${medicine.id}`)).medicine;
  const sell = (quantity, more) => pharmacist.post(`${pharmacy}/dispense`, { allergiesAsked: true, lines: [{ medicineId: medicine.id, quantity }], payment: { method: 'CASH', requestKey: key(), expectedTotal: quantity * 5 }, ...more });
  return { admin, hospitalId, pharmacist, pharmacistId, desk, medicine, batch, off, list, read, sell };
}

test('what one person puts aside is not given out, and leaves the stock when another approves it', async () => {
  const { admin, pharmacist, desk, batch, off, list, read, sell } = await newShelf();
  const requestKey = key();
  for (const bad of [{ kind: 'EATEN' }, { reason: '' }, { kind: 'EXPIRED' }, { requestKey: '' }]) assert.equal((await off(10, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await off(10, {}, desk)).status, 403);
  const raised = await Promise.all([off(95, { requestKey }), off(95, { requestKey })]);
  assert.deepEqual(raised.map((answer) => [answer.status, answer.isApproved]), [[201, false], [201, false]]);

  let medicine = await read();
  assert.deepEqual([medicine.available, medicine.batches[0].quantity, medicine.batches[0].held, medicine.movements.length], [5, 100, 95, 1]);
  assert.equal((await off(6)).code, 'OUT_OF_STOCK');
  assert.equal((await sell(6)).code, 'OUT_OF_STOCK');
  assert.equal((await sell(5)).status, 201);
  assert.equal((await pharmacist.post(`${pharmacy}/stock/${batch.id}/correct`, { counted: 90, expected: 95, reason: 'x' })).code, 'PUT_ASIDE');
  assert.ok((await pharmacist.get(`${pharmacy}/stock/alerts`)).low.length, 'nothing left to give out');

  const own = await list('WAITING', pharmacist);
  assert.deepEqual([own.total, own.counts.WAITING, own.rows[0].canApprove], [1, 1, false]);
  const { rows: [waiting] } = await list();
  assert.deepEqual([waiting.canApprove, waiting.createdBy, waiting.medicine.name, waiting.batchNo], [true, 'Nabin', 'Paracetamol', 'P1']);
  const path = `${pharmacy}/write-offs/${waiting.id}`;
  assert.equal((await pharmacist.post(`${path}/approve`)).code, 'NEEDS_SOMEONE_ELSE');
  assert.equal((await pharmacist.post(`${path}/disposal`, { day: day(0), how: 'Burned' })).code, 'NOT_APPROVED');
  const twice = await Promise.all([admin.post(`${path}/approve`), admin.post(`${path}/approve`)]);
  assert.deepEqual(twice.map((answer) => answer.status).sort(), [200, 409]);
  assert.equal((await admin.post(`${path}/refuse`, { reason: 'x' })).code, 'ALREADY_DECIDED');

  medicine = await read();
  assert.deepEqual([medicine.available, medicine.batches.length], [0, 0]);
  const [{ change, quantity, createdBy }] = medicine.movements;
  assert.deepEqual([change, quantity, createdBy], ['WRITTEN_OFF', -95, 'Nabin']);
  assert.deepEqual((await list('TO_DISPOSE')).rows.map((row) => [row.value, row.decidedBy]), [[190, 'Asha Rai']]);

  // What became of them, once
  assert.equal((await pharmacist.post(`${path}/disposal`, { day: day(1), how: 'Burned' })).status, 400);
  assert.equal((await pharmacist.post(`${path}/disposal`, { day: day(0), how: 'Burned by the city', certificateNo: 'W-12' })).status, 201);
  assert.equal((await pharmacist.post(`${path}/disposal`, { day: day(0), how: 'Buried' })).code, 'ALREADY_RECORDED');
  const { rows: [done], counts } = await list('ALL');
  assert.deepEqual([done.disposal.how, done.disposal.certificateNo, done.disposal.recordedBy, counts], ['Burned by the city', 'W-12', 'Nabin', { WAITING: 0, TO_DISPOSE: 0 }]);
  await assert.rejects(prisma.writeOff.update({ where: { id: done.id }, data: { quantity: 1 } }));
  await assert.rejects(prisma.disposal.deleteMany({ where: { writeOffId: done.id } }));
});

test('refused, it is for sale again; with a colleague’s password it goes at once', async () => {
  const { admin, pharmacist, off, list, read } = await newShelf();
  const { id: nurseId } = await newStaff(admin, 'NURSE', 'Sita');
  await off(40);
  const { rows: [waiting] } = await list();
  assert.equal((await pharmacist.post(`${pharmacy}/write-offs/${waiting.id}/refuse`, {})).status, 400);
  assert.equal((await pharmacist.post(`${pharmacy}/write-offs/${waiting.id}/refuse`, { reason: 'Only the box was wet' })).status, 200, 'one may take back one’s own');
  assert.equal((await read()).available, 100);

  assert.equal((await off(10, { witnessId: nurseId, witnessPassword: 'wrong' })).code, 'WRONG_WITNESS');
  assert.equal((await off(10, { kind: 'MISSING', witnessId: nurseId, witnessPassword: PASSWORD })).isApproved, true);
  const { rows, counts } = await list('ALL');
  assert.deepEqual(rows.map((row) => [row.status, row.decidedBy, row.isToDispose]), [['APPROVED', 'Sita', false], ['REFUSED', 'Nabin', false]]);
  assert.equal(counts.TO_DISPOSE, 0);
  assert.equal((await pharmacist.post(`${pharmacy}/write-offs/${rows[0].id}/disposal`, { day: day(0), how: 'x' })).code, 'NOTHING_LEFT');
  assert.equal((await read()).available, 90);
});

test('someone who works alone needs nobody, and the record says so', async () => {
  const { admin } = await newHospital();
  const { medicine } = await admin.post(`${pharmacy}/medicines`, { name: 'Zinc', strength: '20 mg', form: 'TABLET', price: 1, saleRule: 'ANYONE' });
  await admin.post(`${pharmacy}/stock/receive`, { medicineId: medicine.id, batchNo: 'Z', expiresOn: day(30), quantity: 10, requestKey: key() });
  const batch = await prisma.stockBatch.findFirst({ where: { medicineId: medicine.id } });
  await prisma.$transaction([prisma.$executeRaw`UPDATE stock_batches SET expires_on = ${day(-1)}::date WHERE id = ${batch.id}`]);
  const gone = await admin.post(`${pharmacy}/stock/${batch.id}/write-off`, { kind: 'EXPIRED', quantity: 10, reason: 'Out of date', requestKey: key() });
  assert.equal(gone.isApproved, true);
  const { rows: [row] } = await admin.get(`${pharmacy}/write-offs?list=ALL`);
  assert.deepEqual([row.status, row.decidedBy, row.isToDispose], ['APPROVED', null, true]);
});

test('a batch that is called back: who got it, without those who brought it back', async () => {
  const { admin, pharmacist, desk, batch, medicine, sell } = await newShelf();
  const patient = await newPatient(desk, { name: 'Mina', phone: '9800000001' });
  await sell(3, { patientId: patient.id });
  await sell(2, { customerName: 'Walk-in Ram' });
  const { bill } = await sell(4);
  await pharmacist.post(`${pharmacy}/bills/${bill.id}/return`, { reason: 'x', method: 'CASH', backToStock: true });
  const found = await pharmacist.get(`${pharmacy}/stock/${batch.id}/patients`);
  assert.deepEqual([found.total, found.batch.batchNo, found.batch.medicine.id], [2, 'P1', medicine.id]);
  assert.deepEqual(found.rows.map((row) => [row.name, row.phone, row.quantity]), [['Walk-in Ram', null, 2], ['Mina', '9800000001', 3]]);
  assert.equal((await admin.get(`${pharmacy}/stock/${batch.id}/patients`)).status, 403, 'who takes what is not for the office');
});

test('going on in spite of a warning: a pharmacist looks at it again', async () => {
  const { admin, hospitalId, pharmacist, desk, medicine, sell } = await newShelf();
  const doctor = await newDoctor(admin, { name: 'Dr Rai' });
  const patient = await newPatient(desk, { name: 'Mina' });
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  const path = `/hospital/appointments/${appointment.id}`;
  await doctor.me.post(`${path}/allergies`, { substance: 'Paracetamol', reaction: 'Itching' });
  await doctor.me.put(`${path}/consultation`, { diagnosis: 'Fever', medicines: [{ medicineId: medicine.id, name: 'Paracetamol 500 mg', quantity: 2 }], warningReason: 'Mild, years ago', finish: true });
  assert.equal((await sell(1, { patientId: patient.id, allergyReason: 'The doctor agreed' })).status, 201);

  const reviews = async (query = '', who = pharmacist) => who.get(`${pharmacy}/reviews${query}`);
  for (const me of [admin, doctor.me, desk]) assert.equal((await reviews('', me)).status, 403);
  const { rows, open } = await reviews();
  assert.equal(open, 2);
  assert.deepEqual(rows.map((row) => [row.kind, row.by, row.patient.name, row.reason, row.medicines, row.canReview]), [
    ['GIVEN_OUT', 'Nabin', 'Mina', 'The doctor agreed', ['Paracetamol 500 mg'], true],
    ['PRESCRIBED', 'Dr Rai', 'Mina', 'Mild, years ago', ['Paracetamol 500 mg'], true],
  ]);
  assert.match(rows[1].warnings[0], /allergic to Paracetamol/);

  const write = (row, more, who = pharmacist) => who.post(`${pharmacy}/reviews`, { kind: row.kind, id: row.id, result: 'TALKED', note: 'Told the doctor', ...more });
  assert.equal((await write(rows[1], { note: '' })).status, 400);
  assert.equal((await write({ kind: 'PRESCRIBED', id: rows[1].id + 99 })).status, 404);
  const { me: second } = await newStaff(admin, 'PHARMACIST', 'Puja');
  assert.equal((await write(rows[0])).code, 'NEEDS_SOMEONE_ELSE');
  assert.equal((await write(rows[0], { result: 'FINE', note: '' }, second)).status, 201);
  const both = await Promise.all([write(rows[1]), write(rows[1], {}, second)]);
  assert.deepEqual(both.map((answer) => answer.status).sort(), [201, 409]);
  const done = await reviews('?list=DONE&kind=GIVEN_OUT');
  assert.deepEqual([done.total, done.open, done.rows[0].review.result, done.rows[0].review.reviewedBy], [1, 0, 'FINE', 'Puja']);
  await assert.rejects(prisma.review.updateMany({ where: { hospitalId }, data: { note: 'x' } }));
});
