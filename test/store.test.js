import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { newHospital, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `store-test-${++keys}`;
const AT = '/hospital/store';
const today = localDay();

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}

/** What each account holds, by role. The two sides are equal, or this fails. */
async function balances(admin) {
  const { accounts } = await must(admin.get('/hospital/accounts/chart'));
  const { report } = await must(admin.get('/hospital/accounts/trial-balance'));
  assert.equal(report.totals.debit, report.totals.credit);
  return Object.fromEntries(accounts.filter((account) => account.balance).map((account) => [account.role ?? account.name, account.balance]));
}

/** A hospital with a storekeeper, a nurse, a supplier, a ward, and gloves to keep 5 boxes of. */
async function newStore() {
  const { admin, hospitalId } = await newHospital();
  const people = {};
  for (const [name, role] of Object.entries({ keeper: 'PHARMACIST', nurse: 'NURSE', other: 'NURSE', accountant: 'ACCOUNTANT', staff: 'STAFF' })) people[name] = (await newStaff(admin, role)).me;
  const { keeper, nurse } = people;
  const { supplier } = await must(keeper.post('/hospital/purchasing/suppliers', { name: 'Surgi House' }));
  const { wards: [ward] } = await must(admin.post('/hospital/wards', { name: 'General', dailyPrice: 10, bedCount: 2 }));
  const { item: gloves } = await must(keeper.post(`${AT}/items`, { name: 'Gloves', unit: 'box', category: 'MEDICAL', lowAt: 5, place: 'Shelf A' }));
  const deliver = (lines, more) => keeper.post(`${AT}/deliveries`, { supplierId: supplier.id, lines, requestKey: key(), ...more });
  const ask = async (quantity, itemId = gloves.id, more = {}) => (await must(nurse.post(`${AT}/requests`, { wardId: ward.id, lines: [{ itemId, quantity }], requestKey: key(), ...more }))).request;
  const give = (request, quantity, more) => keeper.post(`${AT}/requests/${request.id}/give`, { lines: [{ lineId: request.lines[0].id, quantity }], requestKey: key(), ...more });
  const item = async (id = gloves.id) => (await must(keeper.get(`${AT}/items/${id}`))).item;
  return { admin, hospitalId, ...people, supplier, ward, gloves, deliver, ask, give, item };
}

test('items: a name once, in a category, and not turned off while there is some', async () => {
  const { keeper, nurse, accountant, admin, gloves } = await newStore();
  assert.equal((await keeper.post(`${AT}/items`, { name: 'gloves', unit: 'box', category: 'MEDICAL' })).status, 409);
  for (const bad of [{ name: '' }, { unit: '' }, { category: 'FOOD' }, { lowAt: -1 }, { lowAt: 1.5 }]) {
    assert.equal((await keeper.post(`${AT}/items`, { name: 'Soap', unit: 'piece', category: 'CLEANING', ...bad })).status, 400, JSON.stringify(bad));
  }
  await must(keeper.post(`${AT}/items/${gloves.id}/stock`, { quantity: 1, requestKey: key() }));
  assert.equal((await keeper.put(`${AT}/items/${gloves.id}`, { isActive: false })).code, 'STILL_IN_STOCK');
  // The accountant and the admin look; only the store changes; a nurse asks and sees no prices.
  assert.equal((await accountant.get(`${AT}/items`)).total, 1);
  assert.equal((await accountant.post(`${AT}/items`, { name: 'Soap', unit: 'piece', category: 'CLEANING' })).status, 403);
  assert.equal((await must(admin.get(`${AT}/items?search=shelf`))).rows.length, 1);
  for (const path of ['items', `items/${gloves.id}`, 'alerts', 'shelf']) assert.equal((await nurse.get(`${AT}/${path}`)).status, 403, path);
  assert.deepEqual((await must(nurse.get(`${AT}/choices`))).items, [{ id: gloves.id, name: 'Gloves', unit: 'box', category: 'MEDICAL' }]);
});

test('a delivery for the store is owed and in the books like one of medicines, and apart from them', async () => {
  const { admin, keeper, nurse, supplier, gloves, deliver, ask, give, item } = await newStore();
  // Three for 10, less 1, plus 0.5 tax: 9.50 for three
  const requestKey = key();
  const lines = [{ itemId: gloves.id, quantity: 2, freeQuantity: 1, unitCost: 5 }];
  const { delivery } = await must(deliver(lines, { invoiceNo: 'S-1', discount: 1, tax: 0.5, requestKey }));
  assert.deepEqual([delivery.isStore, delivery.total, delivery.lines.length, delivery.lines[0].item.name], [true, 9.5, 1, 'Gloves']);
  assert.equal((await must(deliver(lines, { invoiceNo: 'S-1', discount: 1, tax: 0.5, requestKey }))).delivery.id, delivery.id); // sent twice
  assert.equal((await deliver(lines, { invoiceNo: 'S-1' })).code, 'INVOICE_EXISTS');
  assert.equal((await item()).usable, 3);
  assert.deepEqual(await balances(admin), { STORE: 9.5, SUPPLIERS: 9.5 });
  assert.equal((await must(keeper.get(`/hospital/purchasing/suppliers/${supplier.id}`))).supplier.owed, 9.5);
  assert.equal((await must(keeper.get('/hospital/purchasing/deliveries'))).rows[0].isStore, true);

  // Medicines from the same supplier stay in their own account, and the numbers go on.
  const { medicine } = await must(keeper.post('/hospital/pharmacy/medicines', { name: 'Cetamol', form: 'TABLET', price: 1, saleRule: 'ANYONE' }));
  const { delivery: second } = await must(keeper.post('/hospital/purchasing/deliveries', { supplierId: supplier.id, invoiceNo: 'M-1', lines: [{ medicineId: medicine.id, batchNo: 'A', expiresOn: '2035-01-01', quantity: 10, unitCost: 2 }], requestKey: key() }));
  assert.deepEqual([second.isStore, second.deliveryNo], [false, 2]);
  assert.deepEqual(await balances(admin), { STORE: 9.5, STOCK: 20, SUPPLIERS: 29.5 });
  await must(admin.post(`/hospital/purchasing/suppliers/${supplier.id}/payments`, { amount: 9.5, method: 'CASH', requestKey: key() }));
  assert.equal((await balances(admin)).SUPPLIERS, 20);

  // Given out it is used; back it isn't; thrown away it is lost; put in by hand it was there before.
  const request = await ask(3);
  await must(give(request, 3));
  let held = await balances(admin);
  assert.deepEqual([held.STORE, held.STORE_USED], [undefined, 9.5]);
  const issued = (await item()).movements[0];
  assert.deepEqual([issued.change, issued.quantity, issued.canReturn, issued.request.place], ['ISSUED', -3, 3, 'General']);
  await must(keeper.post(`${AT}/movements/${issued.id}/return`, { quantity: 1, requestKey: key() }));
  await must(keeper.post(`${AT}/movements/${issued.id}/return`, { quantity: 2, requestKey: key() }));
  assert.equal((await keeper.post(`${AT}/movements/${issued.id}/return`, { quantity: 1, requestKey: key() })).code, 'TOO_MANY_BACK');
  held = await balances(admin);
  assert.deepEqual([held.STORE, held.STORE_USED], [9.5, undefined]); // to the paisa
  const { batches: [batch] } = await item();
  await must(keeper.post(`${AT}/batches/${batch.id}/throw-away`, { quantity: 3, reason: 'Torn', requestKey: key() }));
  await must(keeper.post(`${AT}/items/${gloves.id}/stock`, { quantity: 4, unitCost: 2.5, requestKey: key() }));
  held = await balances(admin);
  assert.deepEqual([held.STORE, held.STORE_LOSS, held.OPENING], [10, 9.5, 10]);

  const { rows } = await must(admin.get('/hospital/accounts/journal?group=STORE'));
  assert.deepEqual([...new Set(rows.map((row) => row.source))].sort(), ['STORE_ADDED', 'STORE_GIVEN', 'STORE_LOST']);
  assert.equal((await must(admin.get('/hospital/accounts/overview'))).overview.store.amount, 10);
  assert.equal((await nurse.post(`${AT}/deliveries`, { supplierId: supplier.id, lines, requestKey: key() })).status, 403);
});

test('a delivery has to make sense', async () => {
  const { gloves, deliver, item } = await newStore();
  const line = { itemId: gloves.id, quantity: 1, unitCost: 5 };
  for (const bad of [[], [{ ...line, itemId: 999999 }], [{ ...line, quantity: 0 }], [{ ...line, unitCost: -1 }], [{ ...line, expiresOn: moveDay(today, -1) }], [{ ...line, expiresOn: 'soon' }]]) {
    assert.equal((await deliver(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await deliver([line], { discount: 6 })).status, 400);
  assert.equal((await deliver([line], { supplierId: 999999 })).status, 404);
  assert.equal((await item()).usable, 0);
});

test('a request: approved in part, given in parts, and somebody else says that it came', async () => {
  const { admin, keeper, nurse, other, accountant, deliver, gloves, ask, give, item } = await newStore();
  await must(deliver([{ itemId: gloves.id, quantity: 20, unitCost: 1 }]));
  const request = await ask(10, gloves.id, { isUrgent: true, note: 'For the night' });
  assert.deepEqual([request.status, request.place, request.requestNo, request.canCancel, request.canGive, 'inStore' in request.lines[0]], ['ASKED', 'General', 1, true, false, false]);
  const { rows: notices } = await must(keeper.get('/hospital/notifications'));
  assert.deepEqual([notices[0].page, notices[0].targetId, notices[0].isUrgent], ['STORE_REQUEST', request.id, true]);
  assert.equal((await must(keeper.get(`${AT}/requests/${request.id}`))).request.lines[0].inStore, 20);

  const approve = (quantity) => keeper.post(`${AT}/requests/${request.id}/approve`, { lines: [{ lineId: request.lines[0].id, quantity }] });
  assert.equal((await nurse.post(`${AT}/requests/${request.id}/approve`, { lines: [{ lineId: request.lines[0].id, quantity: 1 }] })).status, 403);
  assert.equal((await approve(11)).status, 400);
  assert.equal((await approve(0)).status, 400);
  assert.equal((await must(approve(8))).request.status, 'APPROVED');
  assert.equal((await give(request, 9)).status, 400);
  const requestKey = key();
  await must(give(request, 5, { requestKey }));
  const { request: part } = await must(give(request, 5, { requestKey })); // sent twice
  assert.deepEqual([part.status, part.lines[0].given, part.handovers.length], ['APPROVED', 5, 1]);
  assert.equal((await approve(4)).status, 400); // less than was given
  assert.equal((await nurse.post(`${AT}/requests/${request.id}/cancel`)).code, 'ALREADY_GIVEN');
  const { request: all } = await must(give(request, 3));
  assert.deepEqual([all.status, all.handovers.length], ['GIVEN', 2]);
  assert.equal((await give(request, 1)).code, 'REQUEST_CLOSED');
  assert.deepEqual([(await item()).usable, (await must(nurse.get('/hospital/notifications'))).rows.length], [12, 3]);

  // Not the one who gave it; any colleague may; once
  assert.equal((await must(nurse.get(`${AT}/requests?list=COMING`))).counts.COMING, 1);
  const [first, second] = all.handovers.map((handover) => handover.id);
  assert.equal((await keeper.post(`${AT}/handovers/${first}/receive`)).code, 'OWN_HANDOVER');
  assert.equal((await accountant.post(`${AT}/handovers/${first}/receive`)).status, 403);
  await must(other.post(`${AT}/handovers/${first}/receive`, { note: 'One box was open' }));
  assert.equal((await nurse.post(`${AT}/handovers/${first}/receive`)).code, 'ALREADY_RECEIVED');
  assert.match((await must(keeper.get('/hospital/notifications'))).rows[0].text, /One box was open/);
  const { request: done } = await must(nurse.post(`${AT}/handovers/${second}/receive`));
  assert.ok(done.handovers.every((handover) => handover.receivedBy));
  assert.equal((await must(admin.get(`${AT}/requests?list=CLOSED`))).rows[0].id, request.id);
});

test('a request: refused, cancelled, or the rest not coming', async () => {
  const { keeper, nurse, other, deliver, gloves, ask, give } = await newStore();
  await must(deliver([{ itemId: gloves.id, quantity: 4, unitCost: 1 }]));
  const first = await ask(5);
  assert.equal((await keeper.post(`${AT}/requests/${first.id}/refuse`, {})).status, 400);
  assert.equal((await must(keeper.post(`${AT}/requests/${first.id}/refuse`, { reason: 'Too many' }))).request.status, 'REFUSED');
  const second = await ask(5);
  assert.equal((await other.post(`${AT}/requests/${second.id}/cancel`)).status, 403);
  assert.equal((await must(nurse.post(`${AT}/requests/${second.id}/cancel`))).request.status, 'CANCELLED');
  const third = await ask(5);
  assert.equal((await give(third, 5)).code, 'OUT_OF_STOCK');
  const { request } = await must(give(third, 4, { isLast: true, answer: 'No more came' }));
  assert.deepEqual([request.status, request.lines[0].given, request.lines[0].approved, request.answer], ['GIVEN', 4, 4, 'No more came']);
  await must(deliver([{ itemId: gloves.id, quantity: 4, unitCost: 1 }]));
  const fourth = await ask(5);
  await must(give(fourth, 1));
  const { request: ended } = await must(keeper.post(`${AT}/requests/${fourth.id}/refuse`, { reason: 'The rest later' }));
  assert.deepEqual([ended.status, ended.lines[0].approved], ['GIVEN', 1]);
  for (const bad of [{ lines: [] }, { wardId: null }, { wardId: 999999 }, { lines: [{ itemId: gloves.id, quantity: 0 }] }, { lines: [{ itemId: gloves.id, quantity: 1 }, { itemId: gloves.id, quantity: 1 }] }]) {
    assert.equal((await nurse.post(`${AT}/requests`, { wardId: first.wardId, lines: [{ itemId: gloves.id, quantity: 1 }], requestKey: key(), ...bad })).status, 400, JSON.stringify(bad));
  }
});

test('two people giving out at once never bring it below zero', async () => {
  const { admin, hospitalId, keeper, deliver, gloves, ask, item } = await newStore();
  await must(deliver([{ itemId: gloves.id, quantity: 10, unitCost: 1 }]));
  const requests = [];
  for (let i = 0; i < 6; i += 1) requests.push(await ask(4));
  const answers = await Promise.all(requests.map((request, i) => (i % 2 ? admin : keeper).post(`${AT}/requests/${request.id}/give`, { lines: [{ lineId: request.lines[0].id, quantity: 4 }], requestKey: key() })));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, 201, 409, 409, 409, 409]);
  assert.equal((await item()).usable, 2);
  // The same request given twice at once: once
  const last = await ask(2);
  const twice = await Promise.all([keeper, admin].map((person) => person.post(`${AT}/requests/${last.id}/give`, { lines: [{ lineId: last.lines[0].id, quantity: 2 }], requestKey: key() })));
  assert.deepEqual(twice.map((answer) => answer.status).sort(), [201, 409]);
  assert.equal((await item()).usable, 0);
  assert.equal((await balances(admin)).STORE, undefined);
  // The database itself refuses stock without a movement, and a changed movement
  const batch = await prisma.storeBatch.findFirst({ where: { hospitalId } });
  await assert.rejects(prisma.storeBatch.update({ where: { id: batch.id }, data: { quantity: 5 } }));
  await assert.rejects(prisma.storeBatch.update({ where: { id: batch.id }, data: { quantity: -1 } }));
  await assert.rejects(prisma.storeMovement.updateMany({ where: { batchId: batch.id }, data: { quantity: 1 } }));
  await assert.rejects(prisma.storeMovement.deleteMany({ where: { batchId: batch.id } }));
});

test('what expires first goes first, what has expired never, and both are on the list', async () => {
  const { keeper, hospitalId, deliver, gloves, ask, give, item } = await newStore();
  const [soon, late] = [moveDay(today, 10), moveDay(today, 400)];
  await must(deliver([
    { itemId: gloves.id, batchNo: 'NONE', quantity: 5, unitCost: 1 },
    { itemId: gloves.id, batchNo: 'LATE', expiresOn: late, quantity: 5, unitCost: 1 },
    { itemId: gloves.id, batchNo: 'SOON', expiresOn: soon, quantity: 5, unitCost: 1 },
  ]));
  const { request } = await must(give(await ask(7), 7));
  assert.deepEqual(request.handovers[0].things.map((thing) => [thing.batchNo, thing.quantity]), [['SOON', 5], ['LATE', 2]]);
  await must(deliver([{ itemId: gloves.id, batchNo: 'SOON', expiresOn: soon, quantity: 3, unitCost: 1 }]));
  assert.deepEqual((await item()).batches.map((batch) => [batch.batchNo, batch.quantity]), [['SOON', 3], ['LATE', 3], ['NONE', 5]]);
  await prisma.storeBatch.updateMany({ where: { hospitalId, batchNo: 'SOON' }, data: { expiresOn: new Date(moveDay(today, -1)) } });
  const after = await item();
  assert.deepEqual([after.usable, after.expired, after.isLow, after.isExpiring], [8, 3, false, true]);
  assert.equal((await give(await ask(9), 9)).code, 'OUT_OF_STOCK');
  await must(give(await ask(3), 3));
  const list = await must(keeper.get(`${AT}/items?list=LOW`));
  assert.deepEqual([list.counts, list.rows[0].usable], [{ ALL: 1, LOW: 1, EXPIRING: 1, OFF: 0 }, 5]);
  const alerts = await must(keeper.get(`${AT}/alerts`));
  assert.deepEqual([alerts.low.length, alerts.expiring.length, alerts.expiring[0].isExpired], [1, 1, true]);
});

test('counting: a difference needs a reason, and a count that is out of date is refused', async () => {
  const { admin, keeper, deliver, gloves, ask, give, item } = await newStore();
  const { item: soap } = await must(keeper.post(`${AT}/items`, { name: 'Soap', unit: 'piece', category: 'CLEANING' }));
  await must(deliver([{ itemId: gloves.id, quantity: 10, unitCost: 3 }, { itemId: soap.id, quantity: 6, unitCost: 1 }]));
  const { batches } = await must(keeper.get(`${AT}/shelf`));
  assert.deepEqual(batches.map((batch) => [batch.item.name, batch.quantity]), [['Gloves', 10], ['Soap', 6]]);
  const count = (gloved, soaped, more = {}) =>
    keeper.post(`${AT}/counts`, { requestKey: key(), lines: [{ batchId: batches[0].id, counted: gloved, expected: 10, ...more }, { batchId: batches[1].id, counted: soaped, expected: 6 }] });
  assert.equal((await count(8, 6)).status, 400);
  const requestKey = key();
  const body = { requestKey, lines: [{ batchId: batches[0].id, counted: 8, expected: 10, reason: 'Used without asking' }, { batchId: batches[1].id, counted: 6, expected: 6 }] };
  assert.equal((await must(keeper.post(`${AT}/counts`, body))).different, 1);
  assert.equal((await must(keeper.post(`${AT}/counts`, body))).different, 1); // sent twice
  const counted = await item();
  assert.deepEqual([counted.usable, counted.value, counted.movements.filter((movement) => movement.change === 'COUNTED').length], [8, 24, 1]);
  assert.deepEqual((await item(soap.id)).movements.map((movement) => [movement.change, movement.quantity]), [['COUNTED', 0], ['RECEIVED', 6]]);
  assert.equal((await balances(admin)).STORE_LOSS, 6);
  assert.equal((await count(10, 6)).code, 'STOCK_CHANGED');
  // Someone gives out while the shelf is counted: nothing of that count is kept
  await must(give(await ask(1, soap.id), 1));
  assert.equal((await keeper.post(`${AT}/counts`, { requestKey: key(), lines: [{ batchId: batches[0].id, counted: 9, expected: 8, reason: 'Found' }, { batchId: batches[1].id, counted: 6, expected: 6 }] })).code, 'STOCK_CHANGED');
  assert.equal((await item()).usable, 8);
});

test('an invoice typed in small letters is the same invoice', async () => {
  const { gloves, deliver, item } = await newStore();
  const lines = [{ itemId: gloves.id, quantity: 1, unitCost: 5 }];
  await must(deliver(lines, { invoiceNo: 'S_1a' }));
  assert.equal((await deliver(lines, { invoiceNo: 's_1A' })).code, 'INVOICE_EXISTS');
  await must(deliver(lines, { invoiceNo: 'S-1a' })); // another one, though the database takes _ for any letter
  await must(deliver(lines, { invoiceNo: 'B\\1\\' })); // nor is a \ anything special
  for (const invoiceNo of ['B\\1\\', 'b\\1\\']) assert.equal((await deliver(lines, { invoiceNo })).code, 'INVOICE_EXISTS');
  assert.equal((await item()).usable, 3);
});

test('put in by hand, a price for one finer than a paisa is kept', async () => {
  const { admin, keeper, gloves } = await newStore();
  await must(keeper.post(`${AT}/items/${gloves.id}/stock`, { quantity: 1000, unitCost: 1.2345, requestKey: key() }));
  assert.equal((await balances(admin)).STORE, 1234.5);
});

test('nothing comes back to an item that is not used any more', async () => {
  const { keeper, gloves, deliver, ask, give, item } = await newStore();
  await must(deliver([{ itemId: gloves.id, quantity: 2, unitCost: 1 }]));
  await must(give(await ask(2), 2));
  await must(keeper.put(`${AT}/items/${gloves.id}`, { isActive: false }));
  const [issued] = (await item()).movements;
  const back = () => keeper.post(`${AT}/movements/${issued.id}/return`, { quantity: 1, requestKey: key() });
  assert.equal((await back()).status, 400);
  await must(keeper.put(`${AT}/items/${gloves.id}`, { isActive: true }));
  await must(back());
});

test('a whole store of a thousand batches is counted in one go', async () => {
  const { hospitalId, keeper, gloves } = await newStore();
  const { createdById } = await prisma.storeItem.findUnique({ where: { id: gloves.id } });
  await prisma.$transaction([
    prisma.$executeRaw`INSERT INTO store_batches (hospital_id, item_id, batch_no, quantity, value) SELECT ${hospitalId}, ${gloves.id}, n::text, 5, 5 FROM generate_series(1, 1000) n`,
    prisma.$executeRaw`INSERT INTO store_movements (hospital_id, batch_id, change, quantity, balance, value, created_by_id) SELECT ${hospitalId}, id, 'RECEIVED', 5, 5, 5, ${createdById} FROM store_batches WHERE item_id = ${gloves.id}`,
  ]);
  const { batches } = await must(keeper.get(`${AT}/shelf`));
  const { different } = await must(keeper.post(`${AT}/counts`, { requestKey: key(), lines: batches.map((batch, i) => ({ batchId: batch.id, counted: i ? 5 : 4, expected: 5, reason: 'One torn' })) }));
  assert.deepEqual([batches.length, different], [1000, 1]);
  // One by one it took most of the five seconds a transaction has.
  const written = await prisma.storeMovement.groupBy({ by: ['createdAt'], where: { hospitalId, change: 'COUNTED' }, _count: true });
  assert.ok(written.reduce((sum, row) => sum + row._count, 0) === 1000 && written.length <= 2);
});
