import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { atMinute, localDay } from '../src/utils/localTime.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp, writeOff } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `report-${++keys}`;
const cents = (amount) => Math.round(amount * 100);

/** Put a record at another moment. The database refuses this to everyone, so its rules are set aside for it. */
const moveTo = (table, column, id, moment) =>
  prisma.$transaction([
    prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    prisma.$executeRawUnsafe(`UPDATE ${table} SET ${column} = $1 WHERE id = $2`, moment, id),
  ]);

async function newBooks() {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: accountant } = await newStaff(admin, 'ACCOUNTANT');
  const patient = await newPatient(desk);
  const { service } = await admin.post('/hospital/services', { name: 'X-ray', price: 500 });
  const bill = async (quantity, expectedTotal, more = {}) =>
    (await admin.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity }], method: 'CASH', requestKey: key(), expectedTotal, ...more })).bill;
  const refund = (id) => admin.post(`/hospital/bills/${id}/refund`, { reason: 'x', method: 'CASH' });
  const deposit = (body) => desk.post(`/hospital/deposits/${patient.id}`, { method: 'CASH', requestKey: key(), ...body });
  return { admin, hospitalId, desk, accountant, patient, service, bill, refund, deposit };
}

test('who sees reports, and which days can be asked for', async () => {
  const { admin, desk, accountant } = await newBooks();
  for (const name of ['income', 'deposits', 'beds', 'medicines', 'theatre', 'waiting']) {
    assert.equal((await desk.get(`/hospital/reports/${name}`)).status, 403);
    for (const who of [admin, accountant]) {
      const answer = await who.get(`/hospital/reports/${name}`);
      assert.deepEqual([answer.status, answer.from, answer.to], [200, `${localDay().slice(0, 8)}01`, localDay()], name);
    }
  }
  for (const bad of ['from=x', 'from=2026-02-30', 'from=2026-02-02&to=2026-02-01', 'from=2024-01-01&to=2026-01-01']) {
    assert.equal((await admin.get(`/hospital/reports/income?${bad}`)).status, 400, bad);
  }
  assert.equal((await admin.get('/hospital/reports/income?from=2024-01-01&to=2024-12-31')).status, 200); // a leap year
});

test('income: by day in Nepal, with refunds on their own day, and every part adds up', async () => {
  const { admin, bill, refund, deposit } = await newBooks();
  await admin.post('/hospital/tax-rules', { name: 'VAT', ratePercent: 13, appliesTo: 'ALL' });
  const at = (day, time) => atMinute(day, time * 60);
  const late = await bill(1, 565); // 500 + 13%
  await moveTo('bills', 'created_at', late.id, at('2026-03-31', 23.9));
  const early = await bill(2, 1017, { discount: 100, discountReason: 'Staff' }); // (1000 - 100) + 13%
  await moveTo('bills', 'created_at', early.id, at('2026-04-01', 0.1));
  await refund(late.id);
  const { id } = await prisma.refund.findUnique({ where: { billId: late.id } });
  await moveTo('refunds', 'created_at', id, at('2026-04-02', 12));
  await deposit({ treatment: 5000 });

  const march = await admin.get('/hospital/reports/income?from=2026-03-01&to=2026-03-31');
  assert.deepEqual(march.days, [{ day: '2026-03-31', bills: 1, refunded: 0, discount: 0, tax: 65, earned: 565 }]); // not changed by April's refund
  const april = await admin.get('/hospital/reports/income?from=2026-04-01&to=2026-04-30');
  assert.deepEqual(april.days, [
    { day: '2026-04-01', bills: 1, refunded: 0, discount: 100, tax: 117, earned: 1017 },
    { day: '2026-04-02', bills: 0, refunded: 565, discount: 0, tax: -65, earned: -565 },
  ]);
  for (const report of [march, april]) {
    const { discount, tax, earned } = report.totals;
    const kinds = report.kinds.reduce((sum, row) => sum + cents(row.amount), 0);
    assert.equal(kinds - cents(discount) + cents(tax), cents(earned));
    assert.equal(report.days.reduce((sum, row) => sum + cents(row.earned), 0), cents(earned));
  }
  assert.deepEqual(april.before, { from: march.from, to: march.to, totals: march.totals });
  // A deposit is money in the till, not income.
  const now = await admin.get('/hospital/reports/income');
  assert.deepEqual([now.totals.earned, now.takings.collected, now.takings.depositsIn], [0, { CASH: 5000 }, 5000]);
  const { admin: other } = await newHospital();
  assert.equal((await other.get('/hospital/reports/income?from=2026-04-01&to=2026-04-30')).days.length, 0);
});

test('deposits: what was held before, what changed, and what is held', async () => {
  const { admin, patient, bill, deposit, refund } = await newBooks();
  await deposit({ treatment: 1000, medicine: 300 });
  const [first] = await prisma.depositEntry.findMany({ where: { patientId: patient.id, pot: 'TREATMENT' } });
  await moveTo('deposit_entries', 'created_at', first.id, atMinute('2026-03-31', 600));
  await deposit({ treatment: 500 });
  const paid = await bill(1, 500, { fromDeposit: 500 });
  await refund(paid.id);
  await bill(2, 1000, { fromDeposit: 700 });
  await admin.post(`/hospital/deposits/${patient.id}/give-back`, { pot: 'MEDICINE', amount: 100, method: 'CASH', requestKey: key() });

  const { pots, patientsNow } = await admin.get('/hospital/reports/deposits');
  assert.deepEqual(pots, [
    { pot: 'TREATMENT', opening: 1000, paidIn: 500, used: -1200, refunded: 500, paidOut: 0, closing: 800 },
    { pot: 'MEDICINE', opening: 0, paidIn: 300, used: 0, refunded: 0, paidOut: -100, closing: 200 },
  ]);
  const held = await prisma.patient.findUnique({ where: { id: patient.id } });
  assert.deepEqual([Number(held.depositTreatment), Number(held.depositMedicine), patientsNow], [800, 200, 1]);
  const before = await admin.get('/hospital/reports/deposits?from=2026-03-01&to=2026-03-31');
  assert.deepEqual(before.pots.map((row) => [row.opening, row.paidIn, row.closing]), [[0, 1000, 1000], [0, 0, 0]]);
});

test('beds: days charged, how full, and who came and went', async () => {
  const { admin, hospitalId, desk } = await newBooks();
  const { id: doctorId } = await newDoctor(admin);
  const { wards } = await admin.post('/hospital/wards', { name: 'General', dailyPrice: 1000, bedCount: 2 });
  const [first, second] = wards[0].beds;
  await prisma.bed.updateMany({ where: { wardId: wards[0].id }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } });
  const stay = async (beds, status = 'DISCHARGED') => {
    const { id: patientId } = await newPatient(desk);
    const admittedAt = beds[0][1];
    const endedAt = beds.at(-1)[2];
    const no = ++keys;
    return prisma.admission.create({
      data: {
        hospitalId, patientId, doctorId, status, admissionNo: no, admittedAt, createdById: doctorId, dischargedAt: status === 'DISCHARGED' ? endedAt : null,
        stays: { create: beds.map(([bed, startedAt, end]) => ({ bedId: bed.id, startedAt, endedAt: end, wardName: 'General', bedName: bed.name, dailyPrice: 1000, createdById: doctorId })) },
      },
    });
  };
  const at = (day, hour) => atMinute(day, hour * 60);
  await stay([[first, at('2026-04-01', 10), at('2026-04-03', 9)]]); // 3 days, 2 nights
  await stay([[first, at('2026-04-03', 11), at('2026-04-03', 18)]]); // the same bed, the same day: 1 day, no night
  await stay([[second, at('2026-03-30', 10), at('2026-04-02', 12)], [first, at('2026-04-04', 0), at('2026-04-05', 9)]]); // from March, then moved
  await stay([[second, at('2026-04-06', 10), at('2026-04-07', 10)]], 'CANCELLED'); // never happened

  const april = await admin.get('/hospital/reports/beds?from=2026-04-01&to=2026-04-10');
  // Charged: 3 + 1, and of the third 1-3 April in the second bed and 4-5 April in the first.
  // Nights: 2, 0, and 1 April (second) with 4 April (first), out of 2 beds on 10 nights.
  assert.deepEqual(april.wards[0], { id: wards[0].id, name: 'General', beds: 2, takenNow: 0, chargedDays: 9, fullPercent: 20 });
  assert.deepEqual([april.admitted, april.discharged, april.averageDays], [2, 3, 3.7]); // 3, 1 and 7 days
  const march = await admin.get('/hospital/reports/beds?from=2026-03-01&to=2026-03-31');
  assert.deepEqual([march.totals.chargedDays, march.admitted, march.discharged, march.averageDays], [2, 1, 0, null]);

  // Days still to come are not counted as empty.
  const { id: patientId } = await newPatient(desk);
  await desk.post('/hospital/admissions', { patientId, doctorId, bedId: first.id });
  const today = localDay();
  const ahead = localDay(new Date(Date.now() + 5 * 24 * 60 * 60 * 1000));
  const now = await admin.get(`/hospital/reports/beds?from=${today}&to=${ahead}`);
  assert.deepEqual([now.totals.fullPercent, now.totals.takenNow, now.totals.chargedDays], [50, 1, 1]);
});

test('medicines: what left the shelf, what is on it, and what it is worth', async () => {
  const { admin } = await newBooks();
  const { me: pharmacist } = await newStaff(admin, 'PHARMACIST');
  const add = async (name, price) => (await pharmacist.post('/hospital/pharmacy/medicines', { name, strength: '5 mg', form: 'TABLET', price, saleRule: 'ANYONE' })).medicine;
  const receive = (medicineId, quantity, more = {}) => pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId, batchNo: key(), expiresOn: '2030-01-01', quantity, requestKey: key(), ...more });
  const [quiet, busy] = [await add('Aspirin', 2), await add('Zinc', 10)];
  await receive(quiet.id, 50);
  await receive(busy.id, 100, { unitCost: 6 });
  const sell = (quantity) =>
    pharmacist.post('/hospital/pharmacy/dispense', { allergiesAsked: true, lines: [{ medicineId: busy.id, quantity }], payment: { method: 'CASH', requestKey: key(), expectedTotal: quantity * 10 } });
  await sell(30);
  const { bill } = await sell(20);
  await pharmacist.post(`/hospital/pharmacy/bills/${bill.id}/return`, { reason: 'x', method: 'CASH', backToStock: true });
  const batch = await prisma.stockBatch.findFirst({ where: { medicineId: busy.id } });
  await writeOff(pharmacist, admin, batch.id, { quantity: 5 });

  const { rows, totals, total } = await admin.get('/hospital/reports/medicines');
  assert.equal(total, 2);
  assert.deepEqual(rows, [
    { id: busy.id, name: 'Zinc 5 mg', price: 10, onShelf: 65, expired: 0, received: 100, given: 30, writtenOff: 5 },
    { id: quiet.id, name: 'Aspirin 5 mg', price: 2, onShelf: 50, expired: 0, received: 50, given: 0, writtenOff: 0 },
  ]);
  assert.deepEqual(totals, { saleValue: 750, cost: 390, withoutCost: 50, expiredValue: 0 });
  assert.equal((await admin.get('/hospital/reports/medicines?pageSize=1&page=2')).rows[0].name, 'Aspirin 5 mg');
  const last = await admin.get('/hospital/reports/medicines?from=2026-01-01&to=2026-01-31');
  assert.deepEqual(last.rows.map((row) => [row.name, row.given]), [['Aspirin 5 mg', 0], ['Zinc 5 mg', 0]]);
});
