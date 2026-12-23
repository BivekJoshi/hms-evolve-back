import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { calculateBill } from '../src/utils/billMath.js';
import { localDay, toDateColumn } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp, writeOff } from './helpers.js';

before(startApp);
after(stopApp);

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offset) => localDay(new Date(Date.now() + offset * DAY_MS));
const statuses = (answers) => answers.map((answer) => answer.status).sort();
let keys = 0;
const key = () => `key-${++keys}`;
const pay = (expectedTotal, more = {}) => ({ method: 'CASH', requestKey: key(), expectedTotal, ...more });

/** A hospital with a pharmacy. `stock(n)` adds a medicine with n tablets at NPR 10; `prescribe` a finished prescription. */
async function newPharmacy() {
  const { admin, adminId, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin);
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: pharmacist, id: pharmacistId } = await newStaff(admin, 'PHARMACIST');
  const patient = await newPatient(desk);

  const add = async (values = {}) =>
    (await pharmacist.post('/hospital/pharmacy/medicines', { name: `Medicine ${key()}`, strength: '500 mg', form: 'TABLET', price: 10, ...values })).medicine;
  const receive = (medicineId, quantity, more = {}) =>
    pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId, quantity, batchNo: key(), expiresOn: day(400), requestKey: key(), ...more });
  const stock = async (quantity, values) => {
    const medicine = await add(values);
    if (quantity) await receive(medicine.id, quantity);
    return medicine;
  };
  const available = async (id) => (await pharmacist.get(`/hospital/pharmacy/medicines/${id}`)).medicine.available;

  const prescribe = async (medicines) => {
    const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
    const path = `/hospital/appointments/${appointment.id}`;
    const { visit } = await doctor.me.put(`${path}/consultation`, { diagnosis: 'Secret diagnosis', complaint: 'Secret complaint', medicines, finish: true });
    const { prescription } = await pharmacist.get(`/hospital/pharmacy/prescriptions/${visit.consultation.id}`);
    return { ...prescription, path };
  };
  /** Give out `lines`; the total follows from NPR 10 each unless told otherwise. */
  const give = (lines, { payment, total, ...more } = {}) =>
    pharmacist.post('/hospital/pharmacy/dispense', {
      lines,
      allergiesAsked: true,
      payment: payment ?? pay(total ?? lines.reduce((sum, line) => sum + line.quantity * 10, 0)),
      ...more,
    });
  const queue = async (query = '') => (await pharmacist.get(`/hospital/pharmacy/prescriptions${query}`)).rows;
  return { admin, adminId, hospitalId, doctor, desk, pharmacist, pharmacistId, patient, add, receive, stock, available, prescribe, give, queue };
}

/** The batch a medicine has, as a delivery names it. */
const firstBatch = async (medicineId) => {
  const { batchNo, expiresOn } = await prisma.stockBatch.findFirst({ where: { medicineId } });
  return { batchNo, expiresOn: expiresOn.toISOString().slice(0, 10) };
};

/** Stock that expired on the shelf: it can't be received like that, so put it there directly. */
async function expiredStock({ hospitalId, pharmacistId }, medicineId, quantity) {
  await prisma.$transaction(async (tx) => {
    const batch = await tx.stockBatch.create({ data: { hospitalId, medicineId, batchNo: key(), expiresOn: toDateColumn(day(-1)), quantity } });
    await tx.stockMovement.create({ data: { hospitalId, batchId: batch.id, change: 'RECEIVED', quantity, balance: quantity, createdById: pharmacistId } });
  });
}

test('sums: a price printed on the pack is never taxed, whatever the rule', () => {
  const printed = { kind: 'MEDICINE', quantity: 2, unitPrice: 50, taxIncluded: true };
  const own = { kind: 'MEDICINE', quantity: 1, unitPrice: 100 };
  const visit = { kind: 'CONSULTATION', quantity: 1, unitPrice: 500 };
  const all = { name: 'A', ratePercent: 13, appliesTo: 'ALL' };
  const medicines = { name: 'M', ratePercent: 5, appliesTo: 'MEDICINE' };
  assert.deepEqual(calculateBill([printed], [all, medicines]).taxes, []);
  assert.deepEqual(calculateBill([printed, own], [all, medicines]).taxes.map((tax) => tax.amount), [13, 5]);
  assert.deepEqual(calculateBill([visit, printed, own], [all]).total, 778);
  // Half off everything: half the tax, shared out to the paisa.
  assert.equal(calculateBill([visit, printed, own], [all, medicines], 350).total, 350 + 39 + 2.5);
});

test('medicines: one entry per name, strength and form; words in any order find it', async () => {
  const { pharmacist, admin, doctor, desk, add } = await newPharmacy();
  const medicine = await add({ name: 'Paracetamol', strength: '500 mg' });
  const again = { name: ' paracetamol', strength: '500 MG', form: 'TABLET', price: 2 };
  assert.equal((await pharmacist.post('/hospital/pharmacy/medicines', again)).status, 409);
  assert.equal((await pharmacist.post('/hospital/pharmacy/medicines', { ...again, form: 'SYRUP' })).status, 201);
  assert.equal((await pharmacist.post('/hospital/pharmacy/medicines', { ...again, strength: '', price: -1 })).status, 400);
  assert.equal((await pharmacist.patch(`/hospital/pharmacy/medicines/${medicine.id}`, { price: 3, pricePrinted: true })).medicine.price, 3);
  assert.equal((await admin.patch(`/hospital/pharmacy/medicines/${medicine.id}`, { lowStockAt: 5 })).status, 200);

  const found = await doctor.me.get('/hospital/pharmacy/medicines?active=true&search=500 para');
  assert.equal(found.total, 2);
  assert.equal((await doctor.me.post('/hospital/pharmacy/medicines', again)).status, 403);
  assert.equal((await desk.get('/hospital/pharmacy/medicines')).status, 403);
});

test('stock: a delivery sent twice counts once, and every change leaves a record', async () => {
  const { admin, pharmacist, add, receive, available } = await newPharmacy();
  const medicine = await add();
  const delivery = { batchNo: 'B-1', expiresOn: day(300), requestKey: key() };
  const twice = await Promise.all([receive(medicine.id, 100, delivery), receive(medicine.id, 100, delivery)]);
  assert.deepEqual(statuses(twice), [201, 201]);
  assert.equal((await receive(medicine.id, 100, delivery)).medicine.available, 100);
  // More of the same batch later is the same batch.
  const more = await receive(medicine.id, 20, { ...delivery, requestKey: key(), unitCost: 4 });
  assert.deepEqual([more.medicine.available, more.medicine.batches.length], [120, 1]);

  const batchId = more.medicine.batches[0].id;
  const batch = `/hospital/pharmacy/stock/${batchId}`;
  assert.equal((await pharmacist.post(`${batch}/correct`, { counted: 118, expected: 100, reason: 'Counted' })).code, 'STOCK_CHANGED');
  assert.equal((await pharmacist.post(`${batch}/correct`, { counted: 118, expected: 120 })).status, 400);
  assert.equal((await pharmacist.post(`${batch}/correct`, { counted: 118, expected: 120, reason: 'Counted' })).medicine.available, 118);
  assert.equal((await writeOff(pharmacist, admin, batchId, { quantity: 119 })).code, 'OUT_OF_STOCK');
  assert.equal((await writeOff(pharmacist, admin, batchId, { quantity: 18 })).status, 200);
  const last = (await pharmacist.get(`/hospital/pharmacy/medicines/${medicine.id}`)).medicine;
  assert.equal(last.available, 100);
  assert.deepEqual(last.movements.map((row) => [row.change, row.quantity, row.balance]), [
    ['WRITTEN_OFF', -18, 100],
    ['CORRECTED', -2, 118],
    ['RECEIVED', 20, 120],
    ['RECEIVED', 100, 100],
  ]);

  for (const bad of [{ expiresOn: day(-1) }, { expiresOn: 'soon' }, { batchNo: '' }, { quantity: 0 }, { quantity: 1.5 }, { medicineId: 1e15 }]) {
    assert.equal((await receive(medicine.id, 5, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(await available(medicine.id), 100);
});

test('the database refuses stock that is below zero, unexplained, or rewritten', async () => {
  const { pharmacist, stock } = await newPharmacy();
  const medicine = await stock(10);
  const { batches } = (await pharmacist.get(`/hospital/pharmacy/medicines/${medicine.id}`)).medicine;
  const where = { id: batches[0].id };
  await assert.rejects(prisma.stockBatch.update({ where, data: { quantity: -1 } }), /stock_never_below_zero|stock_batches_held/);
  await assert.rejects(prisma.stockBatch.update({ where, data: { quantity: 500 } }), /records add up to/);
  await assert.rejects(prisma.stockMovement.updateMany({ where: { batchId: where.id }, data: { quantity: 1 } }), /cannot be changed/);
  await assert.rejects(prisma.stockMovement.deleteMany({ where: { batchId: where.id } }), /cannot be changed/);
});

test('a prescription is filled in parts, soonest to expire first, never more than prescribed', async () => {
  const { pharmacist, add, receive, prescribe, give, queue, available } = await newPharmacy();
  const medicine = await add();
  await receive(medicine.id, 10, { batchNo: 'LATE', expiresOn: day(300) });
  await receive(medicine.id, 4, { batchNo: 'SOON', expiresOn: day(30) });
  const { id, lines } = await prescribe([{ medicineId: medicine.id, name: 'As written', quantity: 12 }, { name: 'Typed by hand' }]);
  assert.equal(lines[0].medicine.available, 14);
  assert.equal(lines[0].remaining, 12);
  assert.equal(lines[1].medicine, null);
  assert.deepEqual((await queue()).map((row) => [row.id, row.status, row.medicineCount]), [[id, 'WAITING', 2]]);

  const line = (quantity, more) => [{ medicineId: medicine.id, prescribedId: lines[0].id, quantity, ...more }];
  assert.equal((await give(line(13), { consultationId: id })).code, 'MORE_THAN_PRESCRIBED');
  const first = await give(line(6), { consultationId: id });
  assert.equal(first.status, 201);
  assert.equal(first.bill.total, 60);
  const { batches } = (await pharmacist.get(`/hospital/pharmacy/medicines/${medicine.id}`)).medicine;
  assert.deepEqual(batches.map((batch) => [batch.batchNo, batch.quantity]), [['LATE', 8]]);
  assert.equal((await queue('?status=PART')).length, 1);

  assert.equal((await give(line(7), { consultationId: id })).code, 'MORE_THAN_PRESCRIBED');
  await give(line(6), { consultationId: id });
  assert.equal((await queue())[0].status, 'PART');

  // The doctor gave no number for the second: the pharmacist says 10, gives 4, then the rest.
  const other = await add();
  await receive(other.id, 50);
  const typed = (quantity, needed) => give([{ medicineId: other.id, prescribedId: lines[1].id, quantity, needed }], { consultationId: id });
  await typed(4, 10);
  const opened = (await pharmacist.get(`/hospital/pharmacy/prescriptions/${id}`)).prescription;
  assert.deepEqual([opened.lines[1].needed, opened.lines[1].given, opened.lines[1].remaining], [10, 4, 6]);
  assert.equal((await typed(7, 99)).code, 'MORE_THAN_PRESCRIBED');
  await typed(6);
  assert.equal((await queue())[0].status, 'DONE');
  assert.equal(await available(other.id), 40);
});

test('expired stock is not counted, never given out, and always shown as a problem', async () => {
  const clinic = await newPharmacy();
  const { pharmacist, stock, give, available } = clinic;
  const medicine = await stock(0, { saleRule: 'ANYONE', lowStockAt: 3 });
  await expiredStock(clinic, medicine.id, 50);
  assert.equal(await available(medicine.id), 0);
  assert.equal((await give([{ medicineId: medicine.id, quantity: 1 }])).code, 'OUT_OF_STOCK');

  const fine = await stock(100, { lowStockAt: 10 });
  const soon = await stock(0, { lowStockAt: 1 });
  await clinic.receive(soon.id, 5, { expiresOn: day(60) });
  const alerts = await pharmacist.get('/hospital/pharmacy/stock/alerts');
  assert.deepEqual(alerts.low.map((row) => row.id), [medicine.id]);
  assert.deepEqual(alerts.expiring.map((row) => [row.medicine.id, row.isExpired]), [[medicine.id, true], [soon.id, false]]);
  assert.ok(fine.id);
});

test('who may buy what: anyone, with a prescription, or not here', async () => {
  const { pharmacist, stock, give, prescribe } = await newPharmacy();
  const open = await stock(10, { saleRule: 'ANYONE' });
  const strict = await stock(10, { saleRule: 'PRESCRIPTION' });
  const controlled = await stock(10, { saleRule: 'CONTROLLED' });
  const sale = await give([{ medicineId: open.id, quantity: 2 }], { customerName: 'Someone passing' });
  assert.equal(sale.status, 201);
  assert.equal(sale.bill.customerName, 'Someone passing');
  assert.equal(sale.bill.patient, null);
  assert.equal((await give([{ medicineId: strict.id, quantity: 1 }])).code, 'NEEDS_PRESCRIPTION');
  assert.equal((await give([{ medicineId: controlled.id, quantity: 1 }])).code, 'CONTROLLED');

  const { id, lines } = await prescribe([{ medicineId: strict.id, name: 'x' }, { medicineId: controlled.id, name: 'y' }]);
  assert.equal((await give([{ medicineId: strict.id, quantity: 1, prescribedId: lines[0].id }])).status, 400); // which prescription?
  assert.equal((await give([{ medicineId: controlled.id, quantity: 1, prescribedId: lines[1].id }], { consultationId: id })).code, 'CONTROLLED');
  // One bill can hold the prescription and something extra.
  const both = await give([{ medicineId: strict.id, quantity: 1, prescribedId: lines[0].id }, { medicineId: open.id, quantity: 1 }], { consultationId: id });
  assert.equal(both.bill.lines.length, 2);

  await pharmacist.patch(`/hospital/pharmacy/medicines/${open.id}`, { isActive: false });
  assert.equal((await give([{ medicineId: open.id, quantity: 1 }])).code, 'NOT_SOLD');
});

test('prices: printed ones are final, your own get your tax, and old prices are refused', async () => {
  const { admin, pharmacist, stock, give } = await newPharmacy();
  await admin.post('/hospital/tax-rules', { name: 'VAT', ratePercent: 13 });
  const printed = await stock(10, { saleRule: 'ANYONE', pricePrinted: true, price: 100 });
  const own = await stock(10, { saleRule: 'ANYONE', price: 100 });
  const { bill } = await give([{ medicineId: printed.id, quantity: 1 }, { medicineId: own.id, quantity: 1 }], { total: 213 });
  assert.equal(bill.taxTotal, 13);
  assert.deepEqual(bill.lines.map((line) => line.taxIncluded), [true, false]);
  await pharmacist.patch(`/hospital/pharmacy/medicines/${printed.id}`, { price: 120 });
  assert.equal((await give([{ medicineId: printed.id, quantity: 1 }], { total: 100 })).code, 'TOTAL_CHANGED');
});

test('allergies: always asked, and a match needs a written reason', async () => {
  const { doctor, stock, give, prescribe } = await newPharmacy();
  const penicillin = await stock(10, { name: 'Penicillin V' });
  const { id, lines, path } = await prescribe([{ medicineId: penicillin.id, name: 'Penicillin V' }]);
  const line = [{ medicineId: penicillin.id, quantity: 1, prescribedId: lines[0].id }];
  assert.equal((await give(line, { consultationId: id, allergiesAsked: false })).status, 400);
  await doctor.me.post(`${path}/allergies`, { substance: 'penicillin' });
  const stopped = await give(line, { consultationId: id });
  assert.equal(stopped.code, 'ALLERGY_MATCH');
  assert.match(stopped.message, /allergic to penicillin/);
  assert.equal((await give(line, { consultationId: id, allergyReason: 'Doctor confirmed by phone' })).status, 201);
  assert.equal((await prisma.dispense.findFirst({ where: { consultationId: id } })).allergyReason, 'Doctor confirmed by phone');
});

test('at the same moment: the last box is sold once, a prescription is filled once, a payment is taken once', async () => {
  const { pharmacist, stock, give, prescribe, available } = await newPharmacy();
  const box = await stock(1, { saleRule: 'ANYONE' });
  assert.deepEqual(statuses(await Promise.all([1, 2, 3, 4].map(() => give([{ medicineId: box.id, quantity: 1 }])))), [201, 409, 409, 409]);
  assert.equal(await available(box.id), 0);

  const medicine = await stock(100);
  const { id, lines } = await prescribe([{ medicineId: medicine.id, name: 'x', quantity: 10 }]);
  const fill = [{ medicineId: medicine.id, quantity: 10, prescribedId: lines[0].id }];
  assert.deepEqual(statuses(await Promise.all([1, 2].map(() => give(fill, { consultationId: id })))), [201, 409]);
  assert.equal(await available(medicine.id), 90);

  // Two sales of the same two medicines, listed in opposite order, must not block each other.
  const a = await stock(50, { saleRule: 'ANYONE' });
  const b = await stock(50, { saleRule: 'ANYONE' });
  const basket = [{ medicineId: a.id, quantity: 1 }, { medicineId: b.id, quantity: 1 }];
  const sales = await Promise.all(Array.from({ length: 8 }, (_, i) => give(i % 2 ? basket : [...basket].reverse())));
  assert.ok(sales.every((sale) => sale.status === 201), JSON.stringify(sales.map((sale) => sale.message)));
  assert.deepEqual([await available(a.id), await available(b.id)], [42, 42]);

  const payment = pay(10);
  const same = await Promise.all([1, 2, 3].map(() => give([{ medicineId: a.id, quantity: 1 }], { payment })));
  assert.equal(new Set(same.map((answer) => answer.bill.id)).size, 1);
  assert.equal(await available(a.id), 41);
  assert.ok(pharmacist);
});

test('a sale, a delivery and a return of the same medicine never wait for each other in a circle', async () => {
  const { hospitalId, pharmacist, stock, receive, give, available } = await newPharmacy();
  /** Hold a row, start each of `calls` once the one before it is stuck, then let go: the unluckiest order there is. */
  const inTurn = async (lock, ...calls) => {
    const stuck = async (many) => {
      const [{ n }] = await prisma.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (n < many) await new Promise((resolve) => setTimeout(resolve, 20)).then(() => stuck(many));
    };
    const started = [];
    await prisma.$transaction(async (tx) => {
      await lock(tx);
      for (const call of calls) await stuck(started.push(call()));
    });
    return Promise.all(started);
  };

  // Both need a number: the delivery asks for its own first, then the sale.
  const medicine = await stock(10, { saleRule: 'ANYONE' });
  const old = await firstBatch(medicine.id);
  const { supplier } = await pharmacist.post('/hospital/purchasing/suppliers', { name: 'Himal Pharma' });
  const delivered = await inTurn(
    (tx) => tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`,
    () => pharmacist.post('/hospital/purchasing/deliveries', { supplierId: supplier.id, requestKey: key(), lines: [{ medicineId: medicine.id, ...old, quantity: 25, unitCost: 2 }] }),
    () => give([{ medicineId: medicine.id, quantity: 3 }]),
  );
  assert.deepEqual(statuses(delivered), [201, 201], JSON.stringify(delivered.map(({ message }) => message)));
  assert.equal(await available(medicine.id), 32);

  // Two batches, and the one that came first expires last.
  const two = await stock(0, { saleRule: 'ANYONE' });
  await receive(two.id, 10, { batchNo: 'LAST', expiresOn: day(400) });
  await receive(two.id, 10, { batchNo: 'SOON', expiresOn: day(100) });
  const { bill } = await give([{ medicineId: two.id, quantity: 15 }]);
  const { id: last } = await prisma.stockBatch.findFirst({ where: { medicineId: two.id, batchNo: 'LAST' } });
  await receive(two.id, 5, { batchNo: 'SOON', expiresOn: day(100) });
  const returned = await inTurn(
    (tx) => tx.$queryRaw`SELECT id FROM stock_batches WHERE id = ${last} FOR UPDATE`,
    () => pharmacist.post(`/hospital/pharmacy/bills/${bill.id}/return`, { reason: 'Not needed', method: 'CASH', backToStock: true }),
    () => give([{ medicineId: two.id, quantity: 9 }]),
  );
  assert.deepEqual(statuses(returned), [200, 201], JSON.stringify(returned.map(({ message }) => message)));
  assert.equal(await available(two.id), 16);
});

test('returns: refunded once, back on the shelf only if fit, and the prescription opens again', async () => {
  const { admin, pharmacist, desk, stock, give, prescribe, available, queue } = await newPharmacy();
  const medicine = await stock(20);
  const { id, lines } = await prescribe([{ medicineId: medicine.id, name: 'x', quantity: 5 }]);
  const fill = () => give([{ medicineId: medicine.id, quantity: 5, prescribedId: lines[0].id }], { consultationId: id });
  const back = (billId, body = {}) => pharmacist.post(`/hospital/pharmacy/bills/${billId}/return`, { reason: 'Not needed', method: 'CASH', backToStock: true, ...body });

  const { bill } = await fill();
  assert.equal((await admin.post(`/hospital/bills/${bill.id}/refund`, { reason: 'x', method: 'CASH' })).code, 'RETURN_TO_PHARMACY');
  assert.equal((await desk.post(`/hospital/pharmacy/bills/${bill.id}/return`, { reason: 'x', method: 'CASH', backToStock: true })).status, 403);
  assert.equal((await back(bill.id, { backToStock: undefined })).status, 400);
  assert.deepEqual(statuses(await Promise.all([back(bill.id), back(bill.id)])), [200, 409]);
  assert.equal(await available(medicine.id), 20);
  assert.equal((await queue())[0].status, 'WAITING');

  const second = await fill();
  assert.equal(second.status, 201);
  assert.equal((await back(second.bill.id, { backToStock: false, reason: 'Opened' })).bill.refund.amount, 50);
  assert.equal(await available(medicine.id), 15);
});

test('privacy: the pharmacy sees medicines but no notes; everyone else sees amounts but no medicines', async () => {
  const { admin, desk, doctor, pharmacist, stock, give, prescribe, patient, queue } = await newPharmacy();
  const medicine = await stock(10, { name: 'Telling Name' });
  const { id, lines, path, ...seen } = await prescribe([{ medicineId: medicine.id, name: 'Telling Name' }]);
  assert.ok(!JSON.stringify({ lines, ...seen, list: await queue() }).includes('Secret'));
  assert.equal((await pharmacist.get(`${path}/visit`)).status, 403);
  for (const who of [admin, desk, doctor.me]) {
    assert.equal((await who.get(`/hospital/pharmacy/prescriptions/${id}`)).status, 403);
    assert.equal((await who.get('/hospital/pharmacy/prescriptions')).status, 403);
  }

  const { bill } = await give([{ medicineId: medicine.id, quantity: 1, prescribedId: lines[0].id }], { consultationId: id });
  assert.equal(bill.lines[0].description, 'Telling Name 500 mg');
  const { me: accountant } = await newStaff(admin, 'ACCOUNTANT');
  for (const who of [admin, desk, accountant]) {
    assert.ok(!JSON.stringify([await who.get(`/hospital/bills/${bill.id}`), await who.get('/hospital/bills')]).includes('Telling'));
  }
  // Found again later by the patient, on any day.
  assert.deepEqual((await queue(`?search=${encodeURIComponent(patient.name.toLowerCase())}`)).map((row) => row.id), [id]);
  assert.equal((await queue(`?day=${day(-1)}`)).length, 0);
  // However the name or number is typed, as at the front desk.
  const inNepali = String(patient.patientNo).replace(/\d/g, (digit) => String.fromCodePoint(0x0966 + Number(digit)));
  for (const search of [patient.name.split(' ').reverse().join('  '), `No. ${patient.patientNo}`, inNepali]) {
    assert.deepEqual((await queue(`?search=${encodeURIComponent(search)}`)).map((row) => row.id), [id], search);
  }
  assert.equal((await queue('?search=%25')).length, 0, 'a % is not everybody');

  const other = await newPharmacy();
  assert.equal((await other.pharmacist.get(`/hospital/pharmacy/prescriptions/${id}`)).status, 404);
  assert.equal((await other.pharmacist.get(`/hospital/pharmacy/medicines/${medicine.id}`)).status, 404);
  assert.equal((await other.give([{ medicineId: medicine.id, quantity: 1 }])).status, 400);
  assert.equal((await other.receive(medicine.id, 5)).status, 404);
  assert.equal((await other.pharmacist.post(`/hospital/pharmacy/bills/${bill.id}/return`, { reason: 'x', method: 'CASH', backToStock: true })).status, 404);
  const theirs = await other.prescribe([{ name: 'ok' }]);
  assert.equal((await other.doctor.me.put(`${theirs.path}/consultation`, { medicines: [{ medicineId: medicine.id, name: 'x' }] })).status, 400);
});

test("a day's queue is the day in Nepal, whatever zone the database server is in", async () => {
  const [{ zone }] = await prisma.$queryRaw`SELECT current_setting('TimeZone') AS zone`;
  assert.equal(zone, 'UTC');
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin);
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: pharmacist } = await newStaff(admin, 'PHARMACIST');
  const finish = async (name, finishedAt) => {
    const { id: patientId } = await newPatient(desk, { name });
    const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId, doctorId: doctor.id });
    const { id } = await prisma.consultation.create({
      data: { hospitalId, patientId, appointmentId: appointment.id, doctorId: doctor.id, medicines: { create: { position: 1, name: 'Zinc' } } },
    });
    await prisma.consultation.update({ where: { id }, data: { finishedAt } });
  };
  await finish('Just after midnight', new Date('2026-04-01T00:05:00+05:45'));
  await finish('Just before midnight', new Date('2026-04-01T23:55:00+05:45'));
  await finish('The day before', new Date('2026-03-31T23:55:00+05:45'));
  const names = async (day) => (await pharmacist.get(`/hospital/pharmacy/prescriptions?day=${day}`)).rows.map((row) => row.patient.name);
  assert.deepEqual(await names('2026-04-01'), ['Just after midnight', 'Just before midnight']);
  assert.deepEqual(await names('2026-03-31'), ['The day before']);
});
