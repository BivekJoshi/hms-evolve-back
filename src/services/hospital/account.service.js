import { isFollowed } from '../../config/accounts.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { toCsv } from '../../utils/csvFile.js';
import { betweenDays, localDay, OFFSET_MINUTES } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { moveDay } from '../../utils/payMath.js';
import { readChoice, readDay, readFlag, readText } from '../../utils/readBody.js';
import { balancesAt, closedThrough, movedBetween, readAccountLines, readAccounts, readEveryLine, readJournal } from './ledger.service.js';
import { readPeriod } from './report.service.js';

/** The accounts of a hospital's books, and what they say. The lines themselves come from ledger.service.js. */

const TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'];
const MAX_FILE_LINES = 200_000;

/** Debts, owner's money and income grow on the credit side: turned round, so that more of it is a bigger number. */
const GROWS_ON_CREDIT = ['LIABILITY', 'EQUITY', 'INCOME'];
const asShown = ({ type }, paisa) => toRupees(GROWS_ON_CREDIT.includes(type) ? -paisa || 0 : paisa);

const toAccount = (account) => ({ ...account, isFollowed: isFollowed(account) });

const readUntil = (query) => (query.day ? readDay(query.day, 'The day') : localDay());

// -----------------------------------------------------------------------------
// The accounts
// -----------------------------------------------------------------------------

export async function listAccounts(hospitalId) {
  const accounts = await readAccounts(hospitalId);
  const held = await balancesAt(hospitalId, accounts, localDay());
  return accounts.map((account) => ({ ...toAccount(account), balance: asShown(account, held.get(account.id) ?? 0) }));
}

async function findAccount(hospitalId, id) {
  const account = (await readAccounts(hospitalId)).find((item) => item.id === id);
  if (!account) throw ApiError.notFound('Account not found');
  return account;
}

async function readAccount(hospitalId, body, exceptId) {
  const data = { code: readText(body, 'code', 'Number', { maxLength: 20, required: true }), name: readText(body, 'name', 'Name', { maxLength: 120, required: true }) };
  const taken = await prisma.account.findFirst({ where: { hospitalId, code: data.code, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true } });
  if (taken) throw ApiError.conflict(`Number ${data.code} is already used for ${taken.name}`);
  return data;
}

export async function addAccount(hospitalId, body) {
  const type = readChoice(body.type, TYPES, 'Choose what kind of account it is');
  const isMoney = type === 'ASSET' && body.isMoney === true;
  const data = { ...(await readAccount(hospitalId, body)), type, isMoney, hospitalId };
  return toAccount(await prisma.account.create({ data, omit: { hospitalId: true } }));
}

/** Rename an account, or switch one off. What kind it is never changes: that would rewrite old reports. */
export async function editAccount(hospitalId, id, body) {
  const account = await findAccount(hospitalId, id);
  if (body.isActive !== undefined && account.role) throw ApiError.conflict('The app uses this account itself, so it stays on. You can rename it.');
  const data = body.name === undefined ? { isActive: readFlag(body.isActive, 'isActive') } : await readAccount(hospitalId, body, id);
  return toAccount(await prisma.account.update({ where: { id }, data, omit: { hospitalId: true } }));
}

// -----------------------------------------------------------------------------
// What was written
// -----------------------------------------------------------------------------

/** Every entry of a period, newest first, with what it did to each account. */
export async function journal(hospitalId, query) {
  const { from, to } = readPeriod(query);
  return { from, to, ...(await paginate(query, { find: (range) => readJournal(hospitalId, { from, to, group: query.group, ...range }) })) };
}

/** One account in a period: what it held before, every entry with what it held after, and at the end. */
export async function accountLedger(hospitalId, id, query) {
  const { from, to } = readPeriod(query);
  const account = await findAccount(hospitalId, id);
  const held = await balancesAt(hospitalId, [account], moveDay(from, -1));
  const opening = held.get(id) ?? 0;
  const moved = (await movedBetween(hospitalId, [account], from, to)).get(id) ?? 0;
  const page = await paginate(query, { find: (range) => readAccountLines(hospitalId, account, { from, to, opening, ...range }) });
  const turn = (rupees) => asShown(account, toPaisa(rupees));
  return {
    from, to, account: toAccount(account), opening: asShown(account, opening), closing: asShown(account, opening + moved),
    ...page, rows: page.rows.map((row) => ({ ...row, amount: turn(row.amount), balance: turn(row.balance) })),
  };
}

const SAYS = {
  BILL: 'Bill', REFUND: 'Refund of bill', DEPOSIT: 'Deposit receipt', STOCK_GIVEN: 'Medicines given out', STOCK_ADDED: 'Stock put in by hand', STOCK_LOST: 'Stock lost or corrected',
  STORE_GIVEN: 'Store goods given out', STORE_ADDED: 'Store goods put in by hand', STORE_LOST: 'Store goods lost or corrected',
  DELIVERY: 'Delivery', SUPPLIER_PAYMENT: 'Supplier paid or credited', SUPPLIER_PAYMENT_CANCELLED: 'Supplier payment cancelled', PAYROLL: 'Payroll', PAYROLL_CANCELLED: 'Payroll cancelled',
  SALARY: 'Salary paid, payroll', SALARY_CANCELLED: 'Salary payment cancelled, payroll', CASH_COUNT: 'Cash counted', ENTRY: 'Entry', ENTRY_CANCELLED: 'Cancelled entry',
};

/** Rows of cells as a file for a spreadsheet. */
export const toFile = (name, { from, to }, rows) => ({ name: `${name}-${from}-to-${to}.csv`, text: toCsv(rows) });

const fitsAFile = (lines) => {
  if (lines.length > MAX_FILE_LINES) throw ApiError.badRequest('That is too much for one file. Choose a shorter period.');
  return lines;
};

/** The period's journal as a CSV file, for the auditor or another accounting program. */
export async function journalFile(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const lines = fitsAFile(await readEveryLine(hospitalId, { from, to, limit: MAX_FILE_LINES + 1 }));
  return toFile('journal', { from, to }, [
    ['Date', 'What', 'Number', 'Details', 'Account number', 'Account', 'Debit', 'Credit'],
    ...lines.map(({ day, source, no, about, account, amount }) => [day, SAYS[source], no, about, account.code, account.name, amount > 0 ? amount.toFixed(2) : '', amount < 0 ? (-amount).toFixed(2) : '']),
  ]);
}

const PAID_BY = { CASH: 'Cash', CARD: 'Card', ONLINE: 'Online', BANK_TRANSFER: 'Bank transfer', DEPOSIT: 'Deposit' };
const nameOfTax = ({ name, ratePercent }) => `${name} ${ratePercent}%`;

/**
 * Every bill of a period as a CSV file, with a column for each tax. A refund is a line
 * with a minus on the day it was given, as in the income report: the columns add up to it.
 */
export async function billsFile(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const { gte, lt } = betweenDays(from, to);
  const lines = fitsAFile(await prisma.$queryRaw`
    SELECT to_char(moved.at + make_interval(mins => ${OFFSET_MINUTES}::int), 'YYYY-MM-DD HH24:MI') AS at, moved.sign, moved.method::text AS method, moved.deposit::float AS deposit,
           b.bill_no AS "billNo", b.subtotal::float AS subtotal, b.discount::float AS discount, b.taxes, b.total::float AS total,
           p.patient_no AS "patientNo", COALESCE(p.name, b.customer_name) AS name, u.name AS "by"
    FROM (
      SELECT id AS bill_id, 1 AS sign, created_at AS at, method, from_deposit AS deposit, created_by_id
      FROM bills WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt}
      UNION ALL
      SELECT bill_id, -1, created_at, method, to_deposit, created_by_id
      FROM refunds WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt}
    ) moved
    JOIN bills b ON b.id = moved.bill_id
    LEFT JOIN patients p ON p.id = b.patient_id
    JOIN users u ON u.id = moved.created_by_id
    ORDER BY moved.at, b.bill_no, moved.sign DESC
    LIMIT ${MAX_FILE_LINES + 1}`);
  const taxes = [...new Set(lines.flatMap((line) => line.taxes.map(nameOfTax)))].sort();
  return toFile('bills', { from, to }, [
    ['Date', 'Time', 'What', 'Bill number', 'Patient number', 'Name', 'Subtotal', 'Discount', ...taxes, 'Total', 'From deposit', 'Paid by', 'By'],
    ...lines.map((line) => [
      ...line.at.split(' '), line.sign > 0 ? 'Bill' : 'Refund', line.billNo, line.patientNo, line.name, line.sign * line.subtotal, line.sign * line.discount,
      ...taxes.map((tax) => line.sign * total(line.taxes.filter((item) => nameOfTax(item) === tax))),
      line.sign * line.total, line.sign * line.deposit, PAID_BY[line.method], line.by,
    ]),
  ]);
}

// -----------------------------------------------------------------------------
// Statements
// -----------------------------------------------------------------------------

const total = (rows, field = 'amount') => toRupees(rows.reduce((sum, row) => sum + toPaisa(row[field]), 0));
const brief = ({ id, code, name, role }) => ({ id, code, name, role });

/** Every account with what it holds, on the side it holds it. The two sides are equal, or something is wrong. */
export async function trialBalance(hospitalId, query) {
  const day = readUntil(query);
  const accounts = await readAccounts(hospitalId);
  const held = await balancesAt(hospitalId, accounts, day);
  const rows = accounts.filter((account) => held.get(account.id)).map((account) => {
    const amount = held.get(account.id);
    return { ...brief(account), type: account.type, debit: toRupees(Math.max(amount, 0)), credit: toRupees(Math.max(-amount, 0)) };
  });
  return { day, rows, totals: { debit: total(rows, 'debit'), credit: total(rows, 'credit') } };
}

/** What was earned and spent in a period, beside the same number of days before it. */
export async function incomeStatement(hospitalId, query) {
  const { from, to } = readPeriod(query);
  const length = (Date.parse(to) - Date.parse(from)) / (24 * 60 * 60 * 1000) + 1;
  const before = { from: moveDay(from, -length), to: moveDay(from, -1) };
  const accounts = await readAccounts(hospitalId);
  const now = await movedBetween(hospitalId, accounts, from, to);
  const earlier = await movedBetween(hospitalId, accounts, before.from, before.to);
  const part = (type) => {
    const rows = accounts
      .filter((account) => account.type === type && (now.get(account.id) || earlier.get(account.id)))
      .map((account) => ({ ...brief(account), amount: asShown(account, now.get(account.id) ?? 0), before: asShown(account, earlier.get(account.id) ?? 0) }));
    return { rows, total: total(rows), before: total(rows, 'before') };
  };
  const [income, expenses] = [part('INCOME'), part('EXPENSE')];
  const less = (field) => toRupees(toPaisa(income[field]) - toPaisa(expenses[field]));
  return { from, to, before, income, expenses, profit: { total: less('total'), before: less('before') } };
}

/** What the hospital has, what it owes, and what is left for its owners, at the end of a day. */
export async function balanceSheet(hospitalId, query) {
  const day = readUntil(query);
  const accounts = await readAccounts(hospitalId);
  const held = await balancesAt(hospitalId, accounts, day);
  const part = (type) => {
    const rows = accounts.filter((account) => account.type === type && held.get(account.id)).map((account) => ({ ...brief(account), amount: asShown(account, held.get(account.id)) }));
    return { rows, total: total(rows) };
  };
  const profit = toRupees(-accounts.filter(({ type }) => ['INCOME', 'EXPENSE'].includes(type)).reduce((sum, { id }) => sum + (held.get(id) ?? 0), 0) || 0);
  const [assets, liabilities, equity] = ['ASSET', 'LIABILITY', 'EQUITY'].map(part);
  return { day, assets, liabilities, equity: { ...equity, /** Earned less spent, since the beginning. */ profit, total: toRupees(toPaisa(equity.total) + toPaisa(profit)) } };
}

/** Where the money is, what is owed, and how the month is going. */
export async function booksOverview(hospitalId) {
  const today = localDay();
  const accounts = await readAccounts(hospitalId);
  const held = await balancesAt(hospitalId, accounts, today);
  const { from, income, expenses, profit } = await incomeStatement(hospitalId, {});
  const inRole = (role) => {
    const account = accounts.find((item) => item.role === role);
    return { ...brief(account), amount: asShown(account, held.get(account.id) ?? 0) };
  };
  const [closed, lastCount, hasOpening] = await Promise.all([
    closedThrough(prisma, hospitalId),
    prisma.cashCount.findFirst({ where: { hospitalId }, select: { createdAt: true }, orderBy: { id: 'desc' } }),
    prisma.journalEntry.count({ where: { hospitalId, kind: 'OPENING', cancelledAt: null }, take: 1 }),
  ]);
  return {
    money: accounts.filter((account) => account.isMoney && (account.isActive || held.get(account.id))).map((account) => ({ ...brief(account), amount: asShown(account, held.get(account.id) ?? 0) })),
    stock: inRole('STOCK'),
    store: inRole('STORE'),
    owed: ['SUPPLIERS', 'DEPOSITS', 'SALARIES_OWED', 'DEDUCTIONS', 'TAX'].map(inRole),
    month: { from, to: today, income: income.total, expenses: expenses.total, profit: profit.total },
    closedThrough: closed,
    cashCountedAt: lastCount?.createdAt ?? null,
    hasOpening: hasOpening > 0,
  };
}
