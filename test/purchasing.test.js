import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { newHospital, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `buy-${++keys}`;
const AT = '/hospital/purchasing';
const LATER = '2035-06-30';

async function newShop() {
  const { admin, hospitalId } = await newHospital();
  const { me: pharmacist } = await newStaff(admin, 'PHARMACIST');
  const { me: accountant } = await newStaff(admin, 'ACCOUNTANT');
  const add = async (name) => (await pharmacist.post('/hospital/pharmacy/medicines', { name, strength: '500 mg', form: 'TABLET', price: 5 })).medicine;
  const [para, amox] = [await add('Paracetamol'), await add('Amoxicillin')];
  const { supplier } = await pharmacist.post(`${AT}/suppliers`, { name: 'Himal Pharma', phone: '01-555' });
  const order = async (lines) => (await pharmacist.post(`${AT}/orders`, { supplierId: supplier.id, lines, requestKey: key() })).order;
  const deliver = (body) => pharmacist.post(`${AT}/deliveries`, { requestKey: key(), ...body });
  const stock = async (medicine) => (await pharmacist.get(`/hospital/pharmacy/medicines/${medicine.id}`)).medicine.available;
  const owed = async () => (await accountant.get(`${AT}/suppliers/${supplier.id}`)).supplier.owed;
  return { admin, hospitalId, pharmacist, accountant, para, amox, supplier, order, deliver, stock, owed };
}
const batch = (more) => ({ batchNo: 'B1', expiresOn: LATER, quantity: 10, unitCost: 2, ...more });

test('an order arrives in two deliveries, and what is owed follows', async () => {
  const { para, amox, order, deliver, stock, owed, pharmacist } = await newShop();
  const made = await order([{ medicineId: para.id, quantity: 100, unitCost: 2 }, { medicineId: amox.id, quantity: 50, unitCost: 8 }]);
  assert.deepEqual([made.orderNo, made.status, made.total], [1, 'ORDERED', 600]);
  const [p, a] = made.lines;

  const first = await deliver({ orderId: made.id, invoiceNo: 'INV-1', invoicedOn: '2026-12-01', discount: 10, tax: 5, lines: [batch({ purchaseLineId: p.id, quantity: 60, freeQuantity: 6 })] });
  assert.deepEqual([first.status, first.delivery.total, first.delivery.deliveryNo], [201, 115, 1]);
  assert.equal(await stock(para), 66);
  assert.equal((await pharmacist.get(`${AT}/orders/${made.id}`)).order.status, 'PART_RECEIVED');
  assert.equal(await owed(), 115);
  // What each one really cost, with the free ones: 120 / 66.
  assert.equal((await pharmacist.get(`/hospital/pharmacy/medicines/${para.id}`)).medicine.batches[0].unitCost, 1.82);

  assert.equal((await deliver({ orderId: made.id, invoiceNo: 'INV-1', lines: [batch({ purchaseLineId: a.id })] })).code, 'INVOICE_EXISTS');
  const second = await deliver({ orderId: made.id, invoiceNo: 'INV-2', lines: [batch({ purchaseLineId: p.id, quantity: 40 }), batch({ purchaseLineId: a.id, quantity: 20, unitCost: 8 }), batch({ purchaseLineId: a.id, quantity: 30, batchNo: 'B2', unitCost: 8 })] });
  assert.equal(second.status, 201);
  const done = (await pharmacist.get(`${AT}/orders/${made.id}`)).order;
  assert.deepEqual([done.status, done.lines.map((line) => line.received), done.deliveries.length], ['RECEIVED', [100, 50], 2]);
  assert.equal((await deliver({ orderId: made.id, lines: [batch({ purchaseLineId: p.id })] })).code, 'ORDER_FINISHED');
  assert.equal(await owed(), 115 + 480);
});

test('more than was ordered needs a reason, and nothing is taken in without it', async () => {
  const { para, order, deliver, stock, owed, pharmacist } = await newShop();
  const made = await order([{ medicineId: para.id, quantity: 10, unitCost: 2 }]);
  const line = batch({ purchaseLineId: made.lines[0].id, quantity: 12 });
  assert.equal((await deliver({ orderId: made.id, lines: [line] })).code, 'MORE_THAN_ORDERED');
  assert.deepEqual([await stock(para), await owed()], [0, 0]);
  assert.equal((await deliver({ orderId: made.id, lines: [line], overReason: 'Full carton' })).delivery.overReason, 'Full carton');
  assert.equal(await stock(para), 12);
  assert.equal((await pharmacist.get(`${AT}/orders/${made.id}`)).order.status, 'RECEIVED');
});

test('sent twice, or by two people at once: taken in once', async () => {
  const { para, supplier, order, deliver, stock, owed } = await newShop();
  const body = { supplierId: supplier.id, requestKey: key(), lines: [batch({ medicineId: para.id })] };
  const same = await Promise.all([deliver(body), deliver(body)]);
  assert.equal(same[0].delivery.id, same[1].delivery.id);
  assert.deepEqual([await stock(para), await owed()], [10, 20]);

  const made = await order([{ medicineId: para.id, quantity: 10, unitCost: 2 }]);
  const line = batch({ purchaseLineId: made.lines[0].id });
  const race = await Promise.all([deliver({ orderId: made.id, lines: [line] }), deliver({ orderId: made.id, lines: [line] })]);
  assert.deepEqual(race.map((answer) => answer.status).sort(), [201, 409]);
  assert.equal(await stock(para), 20);
});

test('closing: cancelled if nothing came, closed if part did', async () => {
  const { para, order, deliver, pharmacist } = await newShop();
  const [one, two] = [await order([{ medicineId: para.id, quantity: 10, unitCost: 2 }]), await order([{ medicineId: para.id, quantity: 10, unitCost: 2 }])];
  const close = (id, reason = 'Out of stock there') => pharmacist.post(`${AT}/orders/${id}/close`, { reason });
  assert.equal((await close(one.id, '')).status, 400);
  assert.equal((await close(one.id)).order.status, 'CANCELLED');
  assert.equal((await close(one.id)).code, 'ORDER_FINISHED');
  await deliver({ orderId: two.id, lines: [batch({ purchaseLineId: two.lines[0].id, quantity: 1 })] });
  assert.equal((await close(two.id)).order.status, 'CLOSED');
  const { counts, rows } = await pharmacist.get(`${AT}/orders?status=OPEN`);
  assert.deepEqual([rows.length, counts], [0, { CANCELLED: 1, CLOSED: 1 }]);
});

test('paying: by the accountant, once, and a mistake is cancelled but kept', async () => {
  const { para, supplier, deliver, owed, pharmacist, accountant } = await newShop();
  await deliver({ supplierId: supplier.id, lines: [batch({ medicineId: para.id, quantity: 100 })] });
  const at = `${AT}/suppliers/${supplier.id}/payments`;
  const body = { amount: 150, method: 'BANK_TRANSFER', reference: 'Cheque 12', requestKey: key() };
  assert.equal((await pharmacist.post(at, body)).status, 403);
  await Promise.all([accountant.post(at, body), accountant.post(at, body)]);
  assert.equal(await owed(), 50);
  assert.equal((await accountant.post(at, { kind: 'CREDIT', amount: 20, requestKey: key() })).status, 400); // what for?
  assert.equal((await accountant.post(at, { amount: 5, method: 'DEPOSIT', requestKey: key() })).status, 400);
  const { supplier: now } = await accountant.post(at, { kind: 'CREDIT', amount: 20, note: 'Broken bottles', requestKey: key() });
  assert.equal(now.owed, 30);
  const cancel = () => accountant.post(`${at}/${now.payments[0].id}/cancel`, { reason: 'Wrong supplier' });
  assert.deepEqual((await Promise.all([cancel(), cancel()])).map((answer) => answer.status).sort(), [200, 404]);
  assert.equal(await owed(), 50);
  await assert.rejects(prisma.supplierPayment.updateMany({ where: { supplierId: supplier.id }, data: { amount: 1 } }), /cannot be changed/);
  await assert.rejects(prisma.delivery.deleteMany({ where: { supplierId: supplier.id } }), /cannot be changed/);
});

test('a price for one finer than a paisa: owed is what the invoice says', async () => {
  const { para, amox, order, deliver, owed, admin, supplier } = await newShop();
  const made = await order([{ medicineId: para.id, quantity: 500, unitCost: 1.2345 }, { medicineId: amox.id, quantity: 30, unitCost: 3.3333 }]); // boxes of 100 for 123.45 and of 30 for 100
  assert.deepEqual([made.total, made.lines.map((line) => line.unitCost)], [717.25, [1.2345, 3.3333]]);
  const lines = [batch({ purchaseLineId: made.lines[0].id, quantity: 500, unitCost: 1.2345 }), batch({ purchaseLineId: made.lines[1].id, quantity: 30, unitCost: '3.3333' })];
  const { delivery } = await deliver({ orderId: made.id, discount: 17.25, lines });
  assert.deepEqual([delivery.total, delivery.lines.map((line) => [line.unitCost, line.amount])], [700, [[1.2345, 617.25], [3.3333, 100]]]);
  assert.equal(await owed(), 700);
  // Half a paisa goes up, here and in the database.
  assert.equal((await deliver({ supplierId: supplier.id, lines: [batch({ medicineId: para.id, batchNo: 'B9', quantity: 3, unitCost: 0.015 })] })).delivery.total, 0.05);
  const { report } = await admin.get('/hospital/accounts/trial-balance');
  assert.deepEqual(report.rows.map((row) => [row.role, row.debit || -row.credit]), [['STOCK', 700.05], ['SUPPLIERS', -700.05]]);
});

test('what makes no sense is refused', async () => {
  const { admin, para, supplier, order, deliver, pharmacist } = await newShop();
  const to = { supplierId: supplier.id };
  assert.equal((await deliver({ ...to, lines: [] })).status, 400);
  assert.equal((await deliver({ ...to, lines: [null] })).status, 400);
  assert.equal((await deliver({ ...to, lines: [batch({ medicineId: para.id, quantity: 0 })] })).status, 400);
  assert.equal((await deliver({ ...to, lines: [batch({ medicineId: para.id, expiresOn: '2020-01-01' })] })).status, 400);
  assert.equal((await deliver({ ...to, discount: 50, lines: [batch({ medicineId: para.id })] })).status, 400);
  assert.equal((await deliver({ ...to, lines: [batch({ medicineId: para.id, quantity: 1_000_000, unitCost: 10_000_000 })] })).status, 400); // more than the database can hold
  const made = await order([{ medicineId: para.id, quantity: 1, unitCost: 2 }]);
  assert.equal((await deliver({ orderId: made.id, lines: [batch({ purchaseLineId: 999999 })] })).status, 400);
  assert.equal((await pharmacist.post(`${AT}/orders`, { ...to, requestKey: key(), lines: [1, 2].map(() => ({ medicineId: para.id, quantity: 1, unitCost: 1 })) })).status, 400);
  assert.equal((await pharmacist.post(`${AT}/suppliers`, { name: 'himal pharma' })).status, 409);
  await pharmacist.patch(`${AT}/suppliers/${supplier.id}`, { isActive: false });
  assert.equal((await pharmacist.post(`${AT}/orders`, { ...to, requestKey: key(), lines: [{ medicineId: para.id, quantity: 1, unitCost: 1 }] })).status, 400);
  const { me: nurse } = await newStaff(admin, 'NURSE');
  assert.equal((await nurse.get(`${AT}/suppliers`)).status, 403);
});
