import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { ACCOUNTS } from '../src/config/accounts.js';
import { billsFile, journalFile } from '../src/services/hospital/account.service.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp, writeOff } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `books-test-${++keys}`;
const BOOKS = '/hospital/accounts';
const today = localDay();
const cash = (more) => ({ method: 'CASH', requestKey: key(), ...more });

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}

/** What each account holds, by role or name: `{ CASH: 100 }`. Debts, capital and income are positive too. */
async function balances(person) {
  const { accounts } = await must(person.get(`${BOOKS}/chart`));
  const { report } = await must(person.get(`${BOOKS}/trial-balance`));
  assert.equal(report.totals.debit, report.totals.credit, 'the two sides are equal');
  const { report: sheet } = await must(person.get(`${BOOKS}/balance-sheet`));
  assert.equal(sheet.assets.total, Math.round((sheet.liabilities.total + sheet.equity.total) * 100) / 100, 'what there is = what is owed + what is left');
  return Object.fromEntries(accounts.filter((account) => account.balance).map((account) => [account.role ?? account.name, account.balance]));
}

const accountsOf = async (person) => {
  const { accounts } = await must(person.get(`${BOOKS}/chart`));
  return (nameOrRole) => accounts.find((account) => account.role === nameOrRole || account.name === nameOrRole).id;
};

test('everything that moves money or stock is in the books, and they balance', async () => {
  const { admin, hospitalId } = await newHospital();
  const { accounts } = await must(admin.get(`${BOOKS}/chart`));
  assert.deepEqual(accounts.map((account) => account.code), ACCOUNTS.map((account) => account.code));
  assert.deepEqual(await balances(admin), {});

  const pharmacist = (await newStaff(admin, 'PHARMACIST', 'Pharma')).me;
  const desk = (await newStaff(admin, 'RECEPTIONIST', 'Desk')).me;
  const tomorrow = moveDay(today, 1);
  await must(admin.post('/hospital/tax-rules', { name: 'Health tax', ratePercent: 5, appliesTo: 'SERVICE' }));
  const { service } = await must(admin.post('/hospital/services', { name: 'Dressing', price: 200, category: 'OTHER' }));
  const { medicine } = await must(pharmacist.post('/hospital/pharmacy/medicines', { name: 'Cetamol', form: 'TABLET', price: 10, saleRule: 'ANYONE' }));

  // Three for 10, less 1, plus 0.5 tax: 9.50 for three, which no price for one adds up to.
  const { supplier } = await must(pharmacist.post('/hospital/purchasing/suppliers', { name: 'Pharma House' }));
  await must(pharmacist.post('/hospital/purchasing/deliveries', { supplierId: supplier.id, discount: 1, tax: 0.5, lines: [{ medicineId: medicine.id, batchNo: 'A', expiresOn: tomorrow, quantity: 2, freeQuantity: 1, unitCost: 5 }], requestKey: key() }));
  assert.deepEqual(await balances(admin), { STOCK: 9.5, SUPPLIERS: 9.5 });
  const { supplier: paid } = await must(admin.post(`/hospital/purchasing/suppliers/${supplier.id}/payments`, { amount: 4, method: 'BANK_TRANSFER', requestKey: key() }));
  assert.deepEqual(await balances(admin), { STOCK: 9.5, SUPPLIERS: 5.5, BANK: -4 });
  await must(admin.post(`/hospital/purchasing/suppliers/${supplier.id}/payments/${paid.payments[0].id}/cancel`, { reason: 'Wrong one' }));
  await must(admin.post(`/hospital/purchasing/suppliers/${supplier.id}/payments`, { kind: 'CREDIT', amount: 1.5, note: 'Broken box', requestKey: key() }));
  assert.deepEqual(await balances(admin), { STOCK: 9.5, SUPPLIERS: 8, SUPPLIER_CREDIT: 1.5 });

  // Sold one, then the other two: all 9.50 goes out with them, and comes back with what is returned.
  const sale = (quantity) => pharmacist.post('/hospital/pharmacy/dispense', { customerName: 'Walk-in', allergiesAsked: true, lines: [{ medicineId: medicine.id, quantity }], payment: cash({ expectedTotal: 10 * quantity }) });
  await must(sale(1));
  let held = await balances(admin);
  assert.deepEqual([held.STOCK, held.MEDICINE_COST, held.MEDICINE, held.CASH], [6.33, 3.17, 10, 10]);
  const { bill } = await must(sale(2));
  held = await balances(admin);
  assert.deepEqual([held.STOCK, held.MEDICINE_COST, held.MEDICINE, held.CASH], [undefined, 9.5, 30, 30]);
  await must(pharmacist.post(`/hospital/pharmacy/bills/${bill.id}/return`, { ...cash(), backToStock: true, reason: 'Not opened' }));
  held = await balances(admin);
  assert.deepEqual([held.STOCK, held.MEDICINE_COST, held.MEDICINE, held.REFUND, held.CASH], [6.33, 3.17, 30, -20, 10]);
  const batch = await prisma.stockBatch.findFirst({ where: { hospitalId } });
  await must(writeOff(pharmacist, admin, batch.id, { quantity: 2 }));
  held = await balances(admin);
  assert.deepEqual([held.STOCK, held.STOCK_LOSS], [undefined, 6.33]);
  await must(pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: medicine.id, batchNo: 'B', expiresOn: tomorrow, quantity: 10, unitCost: 2, requestKey: key() }));
  held = await balances(admin);
  assert.deepEqual([held.STOCK, held.OPENING], [20, 20]);

  // A deposit, a bill paid partly from it with tax and a discount, its refund, and the rest given back
  const patient = await newPatient(desk);
  await must(desk.post(`/hospital/deposits/${patient.id}`, cash({ method: 'ONLINE', treatment: 100 })));
  assert.deepEqual([(await balances(admin)).DEPOSITS, (await balances(admin)).ONLINE], [100, 100]);
  const { bill: second } = await must(admin.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity: 1 }], discount: 20, discountReason: 'Staff', fromDeposit: 60, ...cash({ method: 'CARD', expectedTotal: 189 }) }));
  held = await balances(admin);
  assert.deepEqual([held.SERVICE, held.DISCOUNT, held.TAX, held.DEPOSITS, held.CARD], [200, -20, 9, 40, 129]);
  await must(admin.post(`/hospital/bills/${second.id}/refund`, { ...cash(), reason: 'Not done' }));
  held = await balances(admin);
  assert.deepEqual([held.SERVICE, held.REFUND, held.TAX, held.DEPOSITS, held.CARD, held.CASH], [200, -200, undefined, 100, 129, -119]);

  // The journal names everything, and nobody
  const journal = await must(admin.get(`${BOOKS}/journal?pageSize=100`));
  const sources = new Set(journal.rows.map((row) => row.source));
  assert.deepEqual([...sources].sort(), ['BILL', 'DELIVERY', 'DEPOSIT', 'REFUND', 'STOCK_ADDED', 'STOCK_GIVEN', 'STOCK_LOST', 'SUPPLIER_PAYMENT', 'SUPPLIER_PAYMENT_CANCELLED']);
  assert.equal(journal.total, journal.rows.length);
  for (const row of journal.rows) assert.equal(Math.round(row.lines.reduce((sum, line) => sum + line.amount * 100, 0)), 0, row.source);
  assert.ok(!JSON.stringify(journal).includes(patient.name));
  assert.deepEqual([...new Set((await must(admin.get(`${BOOKS}/journal?group=BILLS`))).rows.map((row) => row.source))].sort(), ['BILL', 'REFUND']);
  assert.equal((await must(admin.get(`${BOOKS}/journal?group=constructor`))).total, (await must(admin.get(`${BOOKS}/journal`))).total); // no group of ours: everything

  // One account's page ends where its balance is
  const idOf = await accountsOf(admin);
  const ledger = await must(admin.get(`${BOOKS}/chart/${idOf('CASH')}/ledger?pageSize=2`));
  assert.deepEqual([ledger.opening, ledger.closing, ledger.total, ledger.rows.length], [0, -119, 4, 2]);
  const rest = await must(admin.get(`${BOOKS}/chart/${idOf('CASH')}/ledger?pageSize=2&page=2`));
  assert.equal(rest.rows.at(-1).balance, -119);

  const { report } = await must(admin.get(`${BOOKS}/income-statement`));
  assert.deepEqual([report.income.total, report.expenses.total, report.profit.total], [11.5, 9.5, 2]);
  const { overview } = await must(admin.get(`${BOOKS}/overview`));
  assert.deepEqual([overview.stock.amount, overview.month.profit, overview.hasOpening], [20, 2, false]);

  for (const person of [pharmacist, desk]) assert.equal((await person.get(`${BOOKS}/chart`)).status, 403);
});

test('entries by hand: expenses, moving money, opening balances, and cancelling', async () => {
  const { admin, hospitalId } = await newHospital();
  const accountant = (await newStaff(admin, 'ACCOUNTANT', 'Books')).me;
  const idOf = await accountsOf(accountant);
  const write = (body) => accountant.post(`${BOOKS}/entries`, { requestKey: key(), memo: 'Test', ...body });

  const opening = { kind: 'OPENING', day: moveDay(today, -40), lines: [{ accountId: idOf('CASH'), amount: 5000 }, { accountId: idOf('BANK'), amount: 20000 }, { accountId: idOf('Loans'), amount: 8000 }] };
  await must(write(opening));
  assert.deepEqual(await balances(accountant), { CASH: 5000, BANK: 20000, Loans: 8000, OPENING: 17000 });

  const rent = { kind: 'EXPENSE', day: moveDay(today, -35), accountId: idOf('Rent'), moneyAccountId: idOf('CASH'), amount: 1200.5, memo: 'Rent', party: 'Landlord', requestKey: 'rent' };
  const { entry } = await must(write(rent));
  assert.equal((await must(write(rent))).entry.id, entry.id, 'sent twice, written once');
  await must(write({ kind: 'INCOME', accountId: idOf('Other income'), moneyAccountId: idOf('BANK'), amount: 300 }));
  const { entry: moved } = await must(write({ kind: 'TRANSFER', fromAccountId: idOf('CASH'), toAccountId: idOf('BANK'), amount: 1000, charge: 10 }));
  assert.equal(moved.entryNo, entry.entryNo + 2, 'numbers without gaps');
  await must(write({ kind: 'GENERAL', lines: [{ accountId: idOf('Equipment and furniture'), debit: 700 }, { accountId: idOf('Loans'), credit: 700 }] }));
  assert.deepEqual(await balances(accountant), { CASH: 2799.5, BANK: 21290, 'Equipment and furniture': 700, Loans: 8700, OPENING: 17000, 'Other income': 300, Rent: 1200.5, CHARGES: 10 });

  for (const [body, says] of [
    [{ kind: 'GENERAL', lines: [{ accountId: idOf('Rent'), debit: 5 }, { accountId: idOf('CASH'), credit: 4 }] }, /differ by NPR 1/],
    [{ kind: 'GENERAL', lines: [{ accountId: idOf('SUPPLIERS'), debit: 5 }, { accountId: idOf('CASH'), credit: 5 }] }, /follows its own page/],
    [{ kind: 'EXPENSE', accountId: idOf('Rent'), moneyAccountId: idOf('Loans'), amount: 5 }, /holds no money/],
    [{ kind: 'EXPENSE', accountId: idOf('Rent'), moneyAccountId: idOf('CASH'), amount: 0 }, /Enter the amount/],
    [{ kind: 'EXPENSE', day: moveDay(today, 1), accountId: idOf('Rent'), moneyAccountId: idOf('CASH'), amount: 5 }, /future/],
    [{ kind: 'OPENING', lines: [{ accountId: idOf('Rent'), amount: 5 }] }, /starts at nothing/],
  ]) {
    const answer = await write(body);
    assert.equal(answer.status, 400);
    assert.match(answer.message, says);
  }

  // Cancelled today: the month it was in stays as it was
  const then = `from=${moveDay(today, -36)}&to=${moveDay(today, -34)}`;
  await must(accountant.post(`${BOOKS}/entries/${entry.id}/cancel`, { reason: 'Paid by the owner' }));
  assert.equal((await accountant.post(`${BOOKS}/entries/${entry.id}/cancel`, { reason: 'Again' })).status, 409);
  assert.equal((await must(accountant.get(`${BOOKS}/income-statement?${then}`))).report.expenses.total, 1200.5);
  const held = await balances(accountant);
  assert.deepEqual([held.CASH, held.Rent], [4000, undefined]);

  // The database has the last word
  await assert.rejects(prisma.journalLine.updateMany({ where: { entryId: entry.id }, data: { amount: 1 } }));
  await assert.rejects(prisma.journalLine.create({ data: { entryId: entry.id, accountId: idOf('CASH'), amount: 1 } }), /two sides/);

  // Own accounts
  const { account } = await must(accountant.post(`${BOOKS}/chart`, { code: '1021', name: 'Second bank', type: 'ASSET', isMoney: true }));
  assert.equal((await accountant.post(`${BOOKS}/chart`, { code: '1021', name: 'Third bank', type: 'ASSET' })).status, 409);
  await must(write({ kind: 'TRANSFER', fromAccountId: idOf('BANK'), toAccountId: account.id, amount: 50 }));
  await must(accountant.patch(`${BOOKS}/chart/${account.id}`, { isActive: false }));
  assert.match((await write({ kind: 'TRANSFER', fromAccountId: idOf('BANK'), toAccountId: account.id, amount: 50 })).message, /switched off/);
  assert.equal((await accountant.patch(`${BOOKS}/chart/${idOf('CASH')}`, { isActive: false })).status, 409);
  await must(accountant.patch(`${BOOKS}/chart/${idOf('CASH')}`, { code: '1000', name: 'Till' }));

  // The file: a formula typed as a note stays text
  await must(write({ kind: 'EXPENSE', accountId: idOf('Rent'), moneyAccountId: idOf('CASH'), amount: 5, memo: '=1+1, "now"' }));
  const { text } = await journalFile(hospitalId, {});
  assert.ok(text.startsWith('\uFEFF'), 'so that a spreadsheet reads Nepali names');
  const lines = text.trim().split('\r\n');
  assert.equal(lines[0], 'Date,What,Number,Details,Account number,Account,Debit,Credit');
  assert.equal(lines.at(-2), `${today},Entry,7,"'=1+1, ""now""",5200,Rent,5.00,`);
  assert.equal(lines.at(-1), `${today},Entry,7,"'=1+1, ""now""",1000,Till,,5.00`);
});

test('the bills of a period as a file add up to the income report', async () => {
  const { admin, hospitalId } = await newHospital();
  const { service } = await must(admin.post('/hospital/services', { name: 'Dressing', price: 99.99, category: 'OTHER' }));
  const patient = await newPatient(admin, { name: '=1+1, नमस्ते' });
  const sell = (quantity, expectedTotal, more) => must(admin.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity }], ...cash({ expectedTotal, ...more }) }));
  await sell(3, 299.97);
  await must(admin.post('/hospital/tax-rules', { name: 'VAT', ratePercent: 13, appliesTo: 'ALL' }));
  await must(admin.post('/hospital/tax-rules', { name: 'Health tax', ratePercent: 5, appliesTo: 'SERVICE' }));
  await must(admin.post(`/hospital/deposits/${patient.id}`, cash({ treatment: 100 })));
  const { bill } = await sell(3, 341.57, { discount: 10.5, discountReason: 'Staff', fromDeposit: 100, method: 'CARD' });
  await sell(1, 117.99, { method: 'ONLINE' });
  await must(admin.post(`/hospital/bills/${bill.id}/refund`, cash({ reason: 'Not done' })));

  const { name, text } = await billsFile(hospitalId, { from: today, to: today });
  assert.equal(name, `bills-${today}-to-${today}.csv`);
  const lines = text.trim().split('\r\n').map((line) => line.replace(/,\d\d:\d\d,/, ',time,'));
  const who = `1,"'=1+1, नमस्ते"`; // a formula typed as a name stays text
  assert.deepEqual(lines, [
    'Date,Time,What,Bill number,Patient number,Name,Subtotal,Discount,Health tax 5%,VAT 13%,Total,From deposit,Paid by,By',
    `${today},time,Bill,1,${who},299.97,0,0,0,299.97,0,Cash,${bill.createdBy}`,
    `${today},time,Bill,2,${who},299.97,10.5,14.47,37.63,341.57,100,Card,${bill.createdBy}`,
    `${today},time,Bill,3,${who},99.99,0,5,13,117.99,0,Online,${bill.createdBy}`,
    `${today},time,Refund,2,${who},-299.97,-10.5,-14.47,-37.63,-341.57,-100,Cash,${bill.createdBy}`,
  ]);
  const { totals } = await must(admin.get(`/hospital/reports/income?from=${today}&to=${today}`));
  const sum = (...columns) => Math.round(lines.slice(1).reduce((all, line) => all + columns.reduce((one, at) => one + Number(line.split(',').at(at)), 0), 0) * 100) / 100;
  assert.deepEqual([sum(-4), sum(-6, -5), sum(-7)], [totals.earned, totals.tax, totals.discount]);

  // Nobody else's, only for those who keep the books, and the audit log says who took it
  await admin.get(`${BOOKS}/bills/file`).catch(() => {}); // a file, not JSON
  const other = await newHospital();
  assert.equal((await billsFile(other.hospitalId, {})).text.trim().split('\r\n').length, 1);
  const desk = (await newStaff(admin, 'RECEPTIONIST', 'Desk')).me;
  assert.equal((await desk.get(`${BOOKS}/bills/file`)).status, 403);
  assert.deepEqual((await must(admin.get('/hospital/audit?kind=OPENED'))).rows.map((row) => row.text), ['Downloaded the bills']);
});

test('counting the cash, closing a month and opening it again', async () => {
  const { admin, hospitalId } = await newHospital();
  const accountant = (await newStaff(admin, 'ACCOUNTANT', 'Books')).me;
  const idOf = await accountsOf(accountant);
  const lastMonth = moveDay(today, -20);
  const expense = (day, amount = 10) => accountant.post(`${BOOKS}/entries`, { kind: 'EXPENSE', day, accountId: idOf('Rent'), moneyAccountId: idOf('CASH'), amount, memo: 'Rent', requestKey: key() });
  await must(accountant.post(`${BOOKS}/entries`, { kind: 'OPENING', day: lastMonth, lines: [{ accountId: idOf('CASH'), amount: 1620 }], memo: 'Start', requestKey: key() }));

  const count = (body) => accountant.post(`${BOOKS}/cash-counts`, { requestKey: key(), expected: 1620, ...body });
  assert.equal((await must(accountant.get(`${BOOKS}/cash-counts`))).expected, 1620);
  assert.equal((await count({ expected: 1500, counted: 1500 })).code, 'CASH_CHANGED');
  assert.match((await count({ notes: { 1000: 1, 500: 1 } })).message, /Say why/);
  const { count: counted } = await must(count({ notes: { 1000: 1, 500: 1, 50: 2 }, note: 'Not known' }));
  assert.deepEqual([counted.counted, counted.difference, counted.notes], [1600, -20, { 1000: 1, 500: 1, 50: 2 }]);
  assert.deepEqual(await balances(accountant), { CASH: 1600, CASH_DIFFERENCE: 20, OPENING: 1620 });

  // Closed: nothing can be dated there, and reports say the same as before
  const before = (await must(accountant.get(`${BOOKS}/trial-balance?day=${moveDay(today, -5)}`))).report;
  const close = (throughDay) => accountant.post(`${BOOKS}/closings`, { throughDay });
  assert.equal((await close(today)).status, 400);
  const { closings } = await must(close(moveDay(today, -10)));
  assert.equal((await close(moveDay(today, -12))).code, 'BOOKS_CLOSED');
  assert.equal((await expense(moveDay(today, -10))).code, 'BOOKS_CLOSED');
  const { supplier } = await must(admin.post('/hospital/purchasing/suppliers', { name: 'Someone' }));
  const pay = (paidOn) => admin.post(`/hospital/purchasing/suppliers/${supplier.id}/payments`, { amount: 1, method: 'CASH', paidOn, requestKey: key() });
  assert.equal((await pay(moveDay(today, -10))).code, 'BOOKS_CLOSED');
  for (const enter of [pay, expense]) assert.equal((await enter('1999-12-31')).message, 'Check the date: the books begin in the year 2000'); // it would never be counted
  assert.equal(await prisma.supplierPayment.count({ where: { supplierId: supplier.id } }), 0);
  assert.deepEqual((await must(accountant.get(`${BOOKS}/trial-balance?day=${moveDay(today, -5)}`))).report, before);
  await must(expense(moveDay(today, -9)));
  const { closings: both } = await must(close(moveDay(today, -2)));
  assert.equal((await must(accountant.get(`${BOOKS}/trial-balance`))).report.rows.find((row) => row.role === 'CASH').debit, 1590);

  // Only an admin opens them again, the last one first
  const reopen = (person, id) => person.post(`${BOOKS}/closings/${id}/reopen`, { reason: 'A forgotten invoice' });
  assert.equal((await reopen(accountant, both[0].id)).status, 403);
  assert.equal((await reopen(admin, closings[0].id)).status, 409);
  const opened = await must(reopen(admin, both[0].id));
  assert.equal(opened.closedThrough, moveDay(today, -10));
  await must(expense(moveDay(today, -5)));
  assert.equal((await balances(accountant)).CASH, 1580);
  await assert.rejects(prisma.bookClosing.updateMany({ where: { hospitalId }, data: { balances: {} } }));
});

test('a payroll is an expense of its month, owed until it is paid', async () => {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin);
  const person = `/hospital/hr/people/${doctor.id}`;
  await must(admin.put(`${person}/job`, { jobTitle: 'Doctor', kind: 'FULL_TIME', joinedOn: '2020-01-01' }));
  await must(admin.post(`${person}/salaries`, {
    basis: 'MONTHLY', effectiveFrom: '2020-01-01', amount: 1000,
    lines: [{ name: 'Tax', kind: 'DEDUCTION', isPercent: false, amount: 100 }, { name: 'Fund', kind: 'EMPLOYER', isPercent: false, amount: 50 }],
  }));
  const { payroll } = await must(admin.post('/hospital/hr/payroll', { fromDay: '2026-11-01', toDay: '2026-11-30', requestKey: key() }));
  assert.deepEqual(await balances(admin), {}, 'a draft is nothing yet');
  assert.equal((await must(admin.get(`${BOOKS}/closings`))).draftPayrolls.length, 1);
  await must(admin.post(`/hospital/hr/payroll/${payroll.id}/finish`));
  assert.deepEqual(await balances(admin), { SALARIES: 1050, SALARIES_OWED: 900, DEDUCTIONS: 150 });
  const november = await must(admin.get(`${BOOKS}/income-statement?from=2026-11-01&to=2026-11-30`));
  assert.equal(november.report.expenses.total, 1050);

  const payments = `/hospital/hr/payroll/${payroll.id}/payments`;
  const paid = await must(admin.post(payments, { payslipIds: [payroll.payslips[0].id], method: 'BANK_TRANSFER' }));
  assert.deepEqual(await balances(admin), { SALARIES: 1050, DEDUCTIONS: 150, BANK: -900 });
  await must(admin.post(`${payments}/${paid.payroll.payslips[0].payment.id}/cancel`, { reason: 'Came back' }));
  await must(admin.post(`/hospital/hr/payroll/${payroll.id}/cancel`, { reason: 'Wrong month' }));
  assert.deepEqual(await balances(admin), {});
});
