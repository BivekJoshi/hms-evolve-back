import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { calculateBill } from '../src/utils/billMath.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const statuses = (answers) => answers.map((answer) => answer.status).sort();
let keys = 0;
const key = () => `key-${++keys}`;

/** A front desk with a patient, an X-ray for 500 on the price list, and no taxes. */
async function newDesk() {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const patient = await newPatient(desk);
  const { service } = await admin.post('/hospital/services', { name: 'X-ray', price: 500 });
  const payIn = (amounts, more = {}) => desk.post(`/hospital/deposits/${patient.id}`, { method: 'CASH', requestKey: key(), ...amounts, ...more });
  const bill = (quantity, more = {}) =>
    desk.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity }], method: 'CASH', requestKey: key(), expectedTotal: 500 * quantity, ...more });
  const held = async () => (await desk.get(`/hospital/deposits/${patient.id}`)).deposit.patient.deposit;
  return { admin, hospitalId, desk, patient, service, payIn, bill, held };
}

test('sums: the medicines part of a bill, after its share of discount and tax', () => {
  const bed = { kind: 'BED', quantity: 2, unitPrice: 1000 };
  const own = { kind: 'MEDICINE', quantity: 10, unitPrice: 100 };
  const printed = { kind: 'MEDICINE', quantity: 1, unitPrice: 500, taxIncluded: true };
  const vat = { name: 'VAT', ratePercent: 13, appliesTo: 'ALL' };
  const onBeds = { name: 'Bed tax', ratePercent: 5, appliesTo: 'BED' };
  assert.equal(calculateBill([bed, own, printed], [vat, onBeds]).medicineTotal, 1630); // 1000 + 13% + 500
  assert.equal(calculateBill([bed, own, printed], [], 350).medicineTotal, 1350); // 1500 of 3500 is 3/7 of the discount
  assert.equal(calculateBill([bed], [vat]).medicineTotal, 0);
  assert.deepEqual(calculateBill([bed, own], [onBeds]).taxes.map((tax) => tax.amount), [100]);
  assert.equal(calculateBill([own], [vat], 1000).medicineTotal, 0);
});

test('paying in: two pots on one slip, once, and by the right people', async () => {
  const { admin, desk, patient, payIn, held } = await newDesk();
  const body = { requestKey: key() };
  const { status, deposit } = await payIn({ treatment: 5000, medicine: 1500.5 }, body);
  assert.equal(status, 201);
  assert.deepEqual(deposit.patient.deposit, { TREATMENT: 5000, MEDICINE: 1500.5 });
  assert.deepEqual(deposit.entries.map((entry) => [entry.pot, entry.amount, entry.receiptNo]), [['MEDICINE', 1500.5, 1], ['TREATMENT', 5000, 1]]);
  // The same payment again, as after a lost reply.
  assert.equal((await payIn({ treatment: 5000, medicine: 1500.5 }, body)).deposit.entries.length, 2);
  assert.deepEqual(await held(), { TREATMENT: 5000, MEDICINE: 1500.5 });

  for (const bad of [{}, { treatment: 0 }, { treatment: -5 }, { treatment: 'x' }]) assert.equal((await payIn(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await payIn({ treatment: 10 }, { method: 'DEPOSIT' })).status, 400);
  assert.equal((await payIn({ treatment: 10 }, { requestKey: '' })).status, 400);

  const { me: accountant } = await newStaff(admin, 'ACCOUNTANT');
  const { me: nurse } = await newStaff(admin, 'NURSE');
  assert.equal((await accountant.get(`/hospital/deposits/${patient.id}`)).status, 200);
  assert.equal((await accountant.post(`/hospital/deposits/${patient.id}`, { treatment: 5 })).status, 403);
  assert.equal((await nurse.get(`/hospital/deposits/${patient.id}`)).status, 403);
  const { admin: other } = await newHospital();
  assert.equal((await other.get(`/hospital/deposits/${patient.id}`)).status, 404);
  assert.equal((await other.post(`/hospital/deposits/${patient.id}`, { treatment: 5, method: 'CASH', requestKey: key() })).status, 404);

  await newPatient(desk); // has nothing here, so isn't listed
  const list = await accountant.get('/hospital/deposits');
  assert.deepEqual([list.total, list.held], [1, { TREATMENT: 5000, MEDICINE: 1500.5 }]);
  assert.equal((await accountant.get('/hospital/deposits?search=Patient')).total, 2);
});

test('paying bills from the deposit: all, part, and never money for medicines on anything else', async () => {
  const { admin, desk, patient, payIn, bill, held } = await newDesk();
  await payIn({ treatment: 800, medicine: 1000 });
  assert.deepEqual((await desk.get(`/hospital/billing-options?patientId=${patient.id}`)).deposit, { TREATMENT: 800, MEDICINE: 1000 });

  const whole = await bill(1, { fromDeposit: 500, method: undefined });
  assert.deepEqual([whole.status, whole.bill.method, whole.bill.fromDeposit], [201, 'DEPOSIT', 500]);
  assert.deepEqual(await held(), { TREATMENT: 300, MEDICINE: 1000 });

  const tooMuch = await bill(1, { fromDeposit: 301 });
  assert.deepEqual([tooMuch.status, tooMuch.code], [409, 'DEPOSIT_CHANGED']);
  assert.equal((await bill(1, { fromDeposit: 501 })).status, 400);
  const part = await bill(1, { fromDeposit: 300, method: 'CARD' });
  assert.deepEqual([part.bill.method, part.bill.fromDeposit, part.bill.total], ['CARD', 300, 500]);
  assert.deepEqual(await held(), { TREATMENT: 0, MEDICINE: 1000 });

  // The till holds what was handed over: 1800 paid in, and 200 by card for the last bill.
  const { takings } = await admin.get(`/hospital/bills?day=${localDay()}`);
  assert.deepEqual(takings, { collected: { CASH: 1800, CARD: 200 }, refunded: {}, depositsIn: 1800, depositsOut: 0 });
});

test('refunds: the deposit gets its part back, and the rest too if the patient wants that', async () => {
  const { admin, payIn, bill, held } = await newDesk();
  await payIn({ treatment: 300 });
  const refund = (id, more) => admin.post(`/hospital/bills/${id}/refund`, { reason: 'Not done', method: 'CASH', ...more });

  const part = (await bill(1, { fromDeposit: 300 })).bill;
  const back = (await refund(part.id)).bill.refund;
  assert.deepEqual([back.amount, back.toDeposit, back.method], [500, 300, 'CASH']);
  assert.deepEqual(await held(), { TREATMENT: 300, MEDICINE: 0 });
  assert.equal((await refund(part.id)).code, 'ALREADY_REFUNDED');
  assert.deepEqual(await held(), { TREATMENT: 300, MEDICINE: 0 });

  const cash = (await bill(2)).bill;
  const kept = (await refund(cash.id, { method: undefined, keepAsDeposit: true })).bill.refund;
  assert.deepEqual([kept.toDeposit, kept.method], [1000, 'DEPOSIT']);
  assert.deepEqual(await held(), { TREATMENT: 1300, MEDICINE: 0 });

  const { takings } = await admin.get(`/hospital/bills?day=${localDay()}`);
  assert.deepEqual([takings.collected, takings.refunded], [{ CASH: 1500 }, { CASH: 200 }]); // 300 in, 200 and 1000 for bills; 200 out
});

test('giving back: no more than there is, once, and not by the front desk', async () => {
  const { admin, desk, patient, payIn, held } = await newDesk();
  await payIn({ treatment: 1000, medicine: 50 });
  const give = (who, body) => who.post(`/hospital/deposits/${patient.id}/give-back`, { pot: 'TREATMENT', method: 'CASH', requestKey: key(), ...body });
  assert.equal((await give(desk, { amount: 10 })).status, 403);
  assert.equal((await give(admin, { amount: 1000.01 })).code, 'DEPOSIT_CHANGED');
  for (const bad of [{ amount: 0 }, { amount: 10, pot: 'BED' }, { amount: 10, method: 'DEPOSIT' }]) assert.equal((await give(admin, bad)).status, 400);
  const once = { amount: 400, requestKey: key() };
  for (let i = 0; i < 2; i += 1) assert.equal((await give(admin, once)).deposit.patient.deposit.TREATMENT, 600);
  assert.deepEqual(await held(), { TREATMENT: 600, MEDICINE: 50 });
});

test('at the same moment: a deposit is never spent twice', async () => {
  const { admin, patient, payIn, bill, held } = await newDesk();
  await payIn({ treatment: 1200 });
  const answers = await Promise.all([1, 2, 3, 4].map(() => bill(1, { fromDeposit: 500, method: undefined })));
  assert.deepEqual(statuses(answers), [201, 201, 409, 409]);
  assert.deepEqual(await held(), { TREATMENT: 200, MEDICINE: 0 });

  const body = { requestKey: key() };
  await Promise.all([1, 2, 3].map(() => payIn({ treatment: 100 }, body)));
  assert.equal((await held()).TREATMENT, 300);
  const give = { pot: 'TREATMENT', amount: 300, method: 'CASH' };
  const out = await Promise.all([1, 2].map(() => admin.post(`/hospital/deposits/${patient.id}/give-back`, { ...give, requestKey: key() })));
  assert.deepEqual(statuses(out), [201, 409]);
});

test('a patient walking in pays the doctor from the deposit', async () => {
  const { admin, desk, patient, payIn, held } = await newDesk();
  const doctor = await newDoctor(admin, { consultationFee: 600 });
  await payIn({ treatment: 1000 });
  const arrive = { patientId: patient.id, doctorId: doctor.id };
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, ...arrive, payment: { fromDeposit: 600, requestKey: key(), expectedTotal: 600 } });
  assert.equal(appointment.tokenNo, 1);
  assert.equal((await held()).TREATMENT, 400);
  const refused = await desk.post('/hospital/appointments/walk-in', { ...HERE, ...arrive, payment: { fromDeposit: 600, requestKey: key(), expectedTotal: 600 } });
  assert.equal(refused.code, 'DEPOSIT_CHANGED');
});

test('the database keeps balances and their history together', async () => {
  const { patient, payIn } = await newDesk();
  await payIn({ treatment: 100 });
  await assert.rejects(prisma.patient.update({ where: { id: patient.id }, data: { depositTreatment: 5000 } }));
  await assert.rejects(prisma.patient.update({ where: { id: patient.id }, data: { depositTreatment: -1 } }));
  await assert.rejects(prisma.depositEntry.updateMany({ where: { patientId: patient.id }, data: { amount: 5 } }));
  await assert.rejects(prisma.depositEntry.deleteMany({ where: { patientId: patient.id } }));
});
