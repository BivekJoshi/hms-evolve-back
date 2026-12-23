import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { calculateBill } from '../src/utils/billMath.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const DAY_MS = 24 * 60 * 60 * 1000;
const at = (time, days = 1) => new Date(`${localDay(new Date(Date.now() + days * DAY_MS))}T${time}:00+05:45`).toISOString();
const statuses = (answers) => answers.map((answer) => answer.status).sort();
let keys = 0;
const pay = (expectedTotal, more = {}) => ({ method: 'CASH', requestKey: `key-${++keys}`, expectedTotal, ...more });

/** A hospital with a doctor who charges, a receptionist, and a patient. */
async function newClinic(consultationFee = 500) {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin, { consultationFee });
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const patient = await newPatient(desk);
  const book = async (time, doctorId = doctor.id) =>
    (await desk.post('/hospital/appointments', { ...HERE, patientId: patient.id, doctorId, startsAt: at(time) })).appointment;
  /** Booked for this moment, so it can be checked in. Each gets its own second of the doctor's time. */
  const bookForNow = async (time) => {
    const appointment = await book(time);
    const startsAt = new Date(Date.now() - 60_000 + appointment.id * 1000);
    await prisma.appointment.update({ where: { id: appointment.id }, data: { startsAt, endsAt: new Date(startsAt.getTime() + 1000) } });
    return appointment;
  };
  const checkIn = (id, body) => desk.post(`/hospital/appointments/${id}/check-in`, body);
  return { admin, desk, doctor, patient, hospitalId, book, bookForNow, checkIn };
}

test('sums: exact to the paisa, tax after discount, only on what a rule covers', () => {
  const visit = { kind: 'CONSULTATION', quantity: 1, unitPrice: 500 };
  const ecg = { kind: 'SERVICE', quantity: 3, unitPrice: 0.1 };
  assert.deepEqual(calculateBill([visit], []), { subtotal: 500, discount: 0, taxes: [], taxTotal: 0, total: 500, medicineTotal: 0 });
  assert.equal(calculateBill([ecg], []).total, 0.3); // 0.1 * 3 is 0.30000000000000004 in floating point

  const all = { name: 'A', ratePercent: 13, appliesTo: 'ALL' };
  const visits = { name: 'B', ratePercent: 5, appliesTo: 'CONSULTATION' };
  const services = { name: 'C', ratePercent: 10, appliesTo: 'SERVICE' };
  const test = { kind: 'SERVICE', quantity: 2, unitPrice: 250 };
  const both = calculateBill([visit, test], [all, visits, services]);
  assert.deepEqual(both.taxes.map((tax) => tax.amount), [130, 25, 50]);
  assert.equal(both.total, 1205);

  const less = calculateBill([visit, test], [all, visits], 100);
  assert.deepEqual(less.taxes.map((tax) => tax.amount), [117, 22.5]); // 13% of 900, 5% of 450
  assert.equal(less.total, 1039.5);
  assert.equal(calculateBill([visit], [all], 500).total, 0);
  assert.deepEqual(calculateBill([visit], [services]).taxes, []);
});

test('tax rules: none means no tax; the admin adds one and new bills carry it, old ones do not change', async () => {
  const { admin, desk, patient, book } = await newClinic();
  const { service } = await admin.post('/hospital/services', { name: 'ECG', price: 1000 });
  const bill = (total) => desk.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id }], ...pay(total) });

  const untaxed = await bill(1000);
  assert.equal(untaxed.status, 201);
  assert.equal(untaxed.bill.taxTotal, 0);

  const { taxRule } = await admin.post('/hospital/tax-rules', { name: 'VAT', ratePercent: '13' });
  assert.equal(taxRule.appliesTo, 'ALL');
  assert.equal((await bill(1000)).code, 'TOTAL_CHANGED');
  const taxed = await bill(1130);
  assert.deepEqual(taxed.bill.taxes, [{ name: 'VAT', ratePercent: 13, amount: 130 }]);
  // The ticket must name the amount the desk will ask for.
  const unpaid = await book('09:00');
  assert.equal(unpaid.amountDue, 565);
  assert.equal((await desk.post('/hospital/bills', { appointmentId: unpaid.id, ...pay(unpaid.amountDue) })).status, 201);

  await admin.patch(`/hospital/tax-rules/${taxRule.id}`, { ratePercent: 5 });
  assert.equal((await desk.get(`/hospital/bills/${taxed.bill.id}`)).bill.total, 1130);
  assert.equal((await bill(1050)).status, 201);
  await admin.patch(`/hospital/tax-rules/${taxRule.id}`, { isActive: false });
  assert.equal((await bill(1000)).status, 201);

  for (const bad of [{ name: 'X', ratePercent: 101 }, { name: 'X', ratePercent: -1 }, { name: 'X', ratePercent: 'lots' }, { name: 'X' }, { name: 'X', ratePercent: 5, appliesTo: 'SOME' }]) {
    assert.equal((await admin.post('/hospital/tax-rules', bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await admin.post('/hospital/tax-rules', { name: 'vat', ratePercent: 1 })).status, 409);
});

test('pay before: no token until the fee is paid, and payment and check-in happen together', async () => {
  const { admin, bookForNow, checkIn, desk } = await newClinic(500);
  const appointment = await bookForNow('09:00');
  assert.equal(appointment.paymentDue, true);

  const refused = await checkIn(appointment.id);
  assert.equal(refused.code, 'PAYMENT_REQUIRED');
  assert.equal((await checkIn(appointment.id, { payment: pay(1) })).code, 'TOTAL_CHANGED');
  assert.equal((await checkIn(appointment.id, { payment: pay(500, { method: 'IOU' }) })).status, 400);
  assert.equal((await desk.get('/hospital/bills')).total, 0); // nothing half done

  const done = await checkIn(appointment.id, { payment: pay(500) });
  assert.equal(done.appointment.tokenNo, 1);
  assert.equal(done.appointment.paidBill.total, 500);
  assert.equal(done.appointment.paymentDue, false);

  // Paid at booking: the check-in later needs nothing more.
  const early = await bookForNow('09:15');
  assert.equal((await desk.post('/hospital/bills', { appointmentId: early.id, ...pay(500) })).status, 201);
  assert.equal((await checkIn(early.id)).appointment.tokenNo, 2);

  // A free doctor needs no payment.
  const free = await newDoctor(admin, {});
  const walkIn = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: done.appointment.patient.id, doctorId: free.id });
  assert.equal(walkIn.status, 201);
});

test('the same payment sent twice is taken once', async () => {
  const { desk, doctor, patient, book, bookForNow, checkIn } = await newClinic(500);
  const appointment = await book('09:00');
  const body = { appointmentId: appointment.id, ...pay(500) };
  const twice = await Promise.all([1, 2, 3].map(() => desk.post('/hospital/bills', body)));
  assert.deepEqual(statuses(twice), [201, 201, 201]);
  assert.equal(new Set(twice.map((answer) => answer.bill.id)).size, 1);
  assert.equal((await desk.post('/hospital/bills', body)).bill.id, twice[0].bill.id);
  // A different payment for a fee already paid has nothing to charge.
  assert.equal((await desk.post('/hospital/bills', { appointmentId: appointment.id, ...pay(500) })).status, 400);

  const walkIn = { ...HERE, patientId: patient.id, doctorId: doctor.id, payment: pay(500) };
  const arrivals = await Promise.all([1, 2, 3].map(() => desk.post('/hospital/appointments/walk-in', walkIn)));
  assert.equal(new Set(arrivals.map((answer) => answer.appointment.id)).size, 1);

  const now = await bookForNow('09:15');
  const payment = pay(500);
  const checkIns = await Promise.all([1, 2].map(() => checkIn(now.id, { payment })));
  assert.deepEqual(statuses(checkIns), [200, 200]);
  assert.equal((await desk.get('/hospital/bills')).total, 3);
});

test('busy desks: every payment goes through, with no bill number repeated or skipped', async () => {
  const { desk, doctor, patient, bookForNow, book, checkIn } = await newClinic(100);
  const times = ['09:00', '09:15', '09:30', '09:45', '10:00', '10:15'];
  const arriving = [];
  for (const time of times.slice(0, 3)) arriving.push(await bookForNow(time));
  const paying = [];
  for (const time of times.slice(3)) paying.push(await book(time));

  // Two desks take money for one appointment in different ways: one wins.
  const contested = arriving[0].id;
  const answers = await Promise.all([
    ...arriving.map(({ id }) => checkIn(id, { payment: pay(100) })),
    desk.post('/hospital/bills', { appointmentId: contested, ...pay(100) }),
    ...paying.map(({ id }) => desk.post('/hospital/bills', { appointmentId: id, ...pay(100) })),
    ...[1, 2, 3].map(() => desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id, payment: pay(100) })),
  ]);
  assert.ok(answers.every((answer) => answer.status < 500), JSON.stringify(answers.filter((answer) => answer.status >= 500)));
  const { rows, total } = await desk.get('/hospital/bills?pageSize=50');
  assert.equal(total, 9);
  assert.deepEqual(rows.map((row) => row.billNo).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test('a finished bill cannot be changed or deleted, even directly in the database', async () => {
  const { desk, book } = await newClinic(500);
  const { bill } = await desk.post('/hospital/bills', { appointmentId: (await book('09:00')).id, ...pay(500) });
  await assert.rejects(prisma.bill.update({ where: { id: bill.id }, data: { discountReason: 'x' } }), /cannot be changed/);
  await assert.rejects(prisma.billLine.deleteMany({ where: { billId: bill.id } }), /cannot be changed/);
  await assert.rejects(prisma.$executeRaw`DELETE FROM bills WHERE id = ${bill.id}`, /cannot be changed/);
});

test('refunds: once, by the right people, and the visit is unpaid again', async () => {
  const { admin, desk, book, bookForNow, checkIn } = await newClinic(500);
  const appointment = await book('09:00');
  const { bill } = await desk.post('/hospital/bills', { appointmentId: appointment.id, ...pay(500, { method: 'CARD', reference: 'SLIP-9' }) });
  const refund = (who, id, body = { reason: 'Doctor away', method: 'CASH' }) => who.post(`/hospital/bills/${id}/refund`, body);

  assert.equal((await refund(desk, bill.id)).status, 403);
  assert.equal((await refund(admin, bill.id, { method: 'CASH' })).status, 400);
  assert.deepEqual(statuses(await Promise.all([refund(admin, bill.id), refund(admin, bill.id)])), [200, 409]);
  const after = await desk.get(`/hospital/bills/${bill.id}`);
  assert.equal(after.bill.total, 500);
  assert.equal(after.bill.refund.amount, 500);
  assert.equal((await desk.get(`/hospital/appointments/${appointment.id}`)).appointment.paymentDue, true);
  assert.equal((await desk.post('/hospital/bills', { appointmentId: appointment.id, ...pay(500) })).status, 201);

  const waiting = await bookForNow('09:15');
  const { appointment: here } = await checkIn(waiting.id, { payment: pay(500) });
  assert.equal((await refund(admin, here.paidBill.id)).code, 'PATIENT_WAITING');
  await desk.post(`/hospital/appointments/${here.id}/cancel`);
  assert.equal((await refund(admin, here.paidBill.id)).status, 200);

  const { takings } = await admin.get(`/hospital/bills?day=${localDay()}`);
  assert.deepEqual(takings, { collected: { CARD: 500, CASH: 1000 }, refunded: { CASH: 1000 }, depositsIn: 0, depositsOut: 0 });
});

test('discounts need an admin and a reason; a fully discounted visit counts as paid', async () => {
  const { admin, desk, book } = await newClinic(500);
  const { id } = await book('09:00');
  const bill = (who, total, more) => who.post('/hospital/bills', { appointmentId: id, ...pay(total, more) });
  assert.equal((await bill(desk, 400, { discount: 100, discountReason: 'Friend' })).status, 403);
  assert.equal((await bill(admin, 400, { discount: 100 })).status, 400);
  assert.equal((await bill(admin, -100, { discount: 600, discountReason: 'Too much' })).status, 400);
  assert.equal((await bill(admin, 0, { discount: 500, discountReason: 'Cannot pay' })).status, 201);
  assert.equal((await desk.get(`/hospital/appointments/${id}`)).appointment.paymentDue, false);
});

test('a paid visit moves to another doctor only for the same fee', async () => {
  const { admin, desk, book } = await newClinic(500);
  const dearer = await newDoctor(admin, { consultationFee: 800 });
  const same = await newDoctor(admin, { consultationFee: 500 });
  const { id } = await book('09:00');
  await desk.post('/hospital/bills', { appointmentId: id, ...pay(500) });
  const move = (doctorId) => desk.post(`/hospital/appointments/${id}/reschedule`, { doctorId, startsAt: at('10:00') });
  assert.equal((await move(dearer.id)).code, 'FEE_DIFFERS');
  assert.equal((await move(same.id)).appointment.paymentDue, false);
});

test('billing is kept to the right roles and the right hospital', async () => {
  const a = await newClinic();
  const b = await newClinic();
  const { service } = await a.admin.post('/hospital/services', { name: 'X-ray', price: 900 });
  const { taxRule } = await a.admin.post('/hospital/tax-rules', { name: 'VAT', ratePercent: 13 });
  const { bill } = await a.desk.post('/hospital/bills', { patientId: a.patient.id, services: [{ serviceId: service.id, quantity: 2 }], ...pay(2034) });

  assert.equal((await b.admin.get(`/hospital/bills/${bill.id}`)).status, 404);
  assert.equal((await b.admin.post(`/hospital/bills/${bill.id}/refund`, { reason: 'x', method: 'CASH' })).status, 404);
  assert.equal((await b.admin.patch(`/hospital/services/${service.id}`, { price: 1 })).status, 404);
  assert.equal((await b.admin.patch(`/hospital/tax-rules/${taxRule.id}`, { ratePercent: 0 })).status, 404);
  assert.equal((await b.desk.post('/hospital/bills', { patientId: a.patient.id, services: [], ...pay(0) })).status, 404);
  assert.equal((await b.desk.post('/hospital/bills', { patientId: b.patient.id, services: [{ serviceId: service.id }], ...pay(900) })).status, 400);
  assert.deepEqual((await b.desk.get('/hospital/billing-options')).taxRules, []);

  const { me: accountant } = await newStaff(a.admin, 'ACCOUNTANT');
  assert.equal((await accountant.get('/hospital/bills')).total, 1);
  assert.equal((await accountant.post('/hospital/bills', { patientId: a.patient.id, ...pay(1) })).status, 403);
  for (const path of ['bills', 'tax-rules', 'services', 'billing-options']) {
    assert.equal((await a.doctor.me.get(`/hospital/${path}`)).status, 403, path);
  }
  assert.equal((await a.desk.post('/hospital/tax-rules', { name: 'Mine', ratePercent: 1 })).status, 403);
});

test('who took how much today, for handing it over', async () => {
  const { admin, desk, patient, hospitalId } = await newClinic();
  const { me: second, id: secondId } = await newStaff(admin, 'RECEPTIONIST', 'Bina');
  const { service } = await admin.post('/hospital/services', { name: 'Dressing', price: 200.1 });
  const sell = async (who, quantity, more) => (await who.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity }], ...pay(Math.round(quantity * 20010) / 100, more) })).bill;
  await sell(desk, 1);
  const { id } = await sell(desk, 3);
  await sell(second, 2, { method: 'CARD', reference: 'SLIP-1' });
  await second.post(`/hospital/deposits/${patient.id}`, { treatment: 1000, method: 'CASH', requestKey: `key-${++keys}` });
  await sell(second, 1, { fromDeposit: 200.1 }); // no money in the till
  await admin.post(`/hospital/bills/${id}/refund`, { reason: 'Wrong patient', method: 'CASH' });

  const { takers, takings } = await desk.get(`/hospital/bills?day=${localDay()}`);
  assert.equal(takers.length, 3);
  assert.deepEqual(takers.find((person) => person.id === secondId), { id: secondId, name: 'Bina', amounts: { CARD: 400.2, CASH: 1000 } });
  assert.deepEqual(takers.map((person) => person.amounts.CASH).sort((a, b) => a - b), [-600.3, 800.4, 1000]);
  const cash = takers.reduce((sum, person) => sum + Math.round((person.amounts.CASH ?? 0) * 100), 0) / 100;
  assert.equal(cash, Math.round((takings.collected.CASH - takings.refunded.CASH) * 100) / 100, 'together it is what is in the till');
  assert.equal((await desk.get('/hospital/bills')).takers, null);
  assert.deepEqual((await (await newHospital()).admin.get(`/hospital/bills?day=${localDay()}`)).takers, [], `nothing of hospital ${hospitalId}`);
});
