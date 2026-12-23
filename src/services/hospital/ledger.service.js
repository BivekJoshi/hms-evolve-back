import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { betweenDays, fromDateColumn, OFFSET_MINUTES, sayDay, toDateColumn } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';

/**
 * The books, as lines that balance: what goes into one account comes out of another.
 *
 * They are worked out from the records themselves. A bill, a delivery or a payslip
 * can't change once written, and something cancelled is taken back on the day it was
 * cancelled, so a month that is over stays as it was. Nothing can be forgotten or
 * counted twice, as it could be if the same facts were copied into a second place.
 *
 * Each line has an account, by `role` (config/accounts.js) or by `account_id`, and an
 * `amount`: into an account, a debit, is +; out of it, a credit, is -. No line says
 * anything about a patient.
 */

const BEGINNING = '2000-01-01';

/** A moment, kept in UTC, as the hospital's day. */
const dayOf = (column) => Prisma.sql`(${Prisma.raw(column)} + make_interval(mins => ${OFFSET_MINUTES}::int))::date`;

/** The account money is in, by how it was paid. */
const moneyIn = (column) => Prisma.sql`CASE ${Prisma.raw(column)}::text WHEN 'BANK_TRANSFER' THEN 'BANK' ELSE ${Prisma.raw(column)}::text END`;

/** Every line of a hospital's books from one day to another, both included. */
function linesBetween(hospitalId, from, to) {
  const { gte, lt } = betweenDays(from, to);
  const during = (column) => Prisma.sql`${Prisma.raw(column)} >= ${gte} AND ${Prisma.raw(column)} < ${lt}`;
  const onDays = (column) => Prisma.sql`${Prisma.raw(column)} BETWEEN ${from}::date AND ${to}::date`;

  /** Something that counts on `day`, and is taken back on the day it was cancelled. */
  const withCancelled = (source, table, day, columns, join = Prisma.empty) => Prisma.sql`
    SELECT ${source} AS source, x.id AS source_id, ${columns}, x.created_at AS at, ${Prisma.raw(`x.${day}`)} AS day, 1 AS sign
    FROM ${Prisma.raw(table)} x ${join} WHERE x.hospital_id = ${hospitalId} AND ${onDays(`x.${day}`)}
    UNION ALL
    SELECT ${`${source}_CANCELLED`}, x.id, ${columns}, x.cancelled_at, ${dayOf('x.cancelled_at')}, -1
    FROM ${Prisma.raw(table)} x ${join} WHERE x.hospital_id = ${hospitalId} AND ${Prisma.raw(`x.${day}`)} IS NOT NULL AND ${during('x.cancelled_at')}`;

  return Prisma.sql`
    SELECT * FROM (
      -- Bills: money in, less what came from the deposit; a refund turns the bill round
      SELECT b.source, b.source_id, b.no, NULL::text AS about, b.at, ${dayOf('b.at')} AS day, line.role, NULL::int AS account_id, line.amount
      FROM (
        SELECT 'BILL' AS source, id AS source_id, bill_no AS no, created_at AS at, 1 AS sign, method, subtotal, discount, tax_total, total, from_deposit AS deposit
        FROM bills WHERE hospital_id = ${hospitalId} AND ${during('created_at')}
        UNION ALL
        SELECT 'REFUND', r.id, b.bill_no, r.created_at, -1, r.method, b.subtotal, b.discount, b.tax_total, b.total, r.to_deposit
        FROM refunds r JOIN bills b ON b.id = r.bill_id WHERE r.hospital_id = ${hospitalId} AND ${during('r.created_at')}
      ) b CROSS JOIN LATERAL (VALUES
        (${moneyIn('b.method')}, b.sign * (b.total - b.deposit)),
        ('DEPOSITS', b.sign * b.deposit),
        ('TAX', -b.sign * b.tax_total),
        ('DISCOUNT', CASE WHEN b.sign = 1 THEN b.discount ELSE 0 END),
        ('REFUND', CASE WHEN b.sign = 1 THEN 0 ELSE b.subtotal - b.discount END)
      ) AS line(role, amount)
      UNION ALL
      SELECT 'BILL', b.id, b.bill_no, NULL, b.created_at, ${dayOf('b.created_at')}, l.kind::text, NULL, -l.amount
      FROM bills b JOIN bill_lines l ON l.bill_id = b.id WHERE b.hospital_id = ${hospitalId} AND ${during('b.created_at')}

      -- Deposits paid in and out. What a bill used of one is part of the bill.
      UNION ALL
      SELECT 'DEPOSIT', d.receipt_no, d.receipt_no, NULL, d.created_at, ${dayOf('d.created_at')}, line.role, NULL, line.amount
      FROM deposit_entries d CROSS JOIN LATERAL (VALUES (${moneyIn('d.method')}, d.amount), ('DEPOSITS', -d.amount)) AS line(role, amount)
      WHERE d.hospital_id = ${hospitalId} AND d.change IN ('PAID_IN', 'PAID_OUT') AND ${during('d.created_at')}

      -- Medicines, at what they cost: one entry a day for each reason
      UNION ALL
      SELECT s.source, to_char(s.day, 'YYYYMMDD')::int, NULL, NULL, s.day::timestamp, s.day, line.role, NULL, line.amount
      FROM (
        SELECT CASE WHEN change IN ('GIVEN_OUT', 'RETURNED') THEN 'STOCK_GIVEN' WHEN change = 'RECEIVED' THEN 'STOCK_ADDED' ELSE 'STOCK_LOST' END AS source,
               ${dayOf('created_at')} AS day, value
        FROM stock_movements WHERE hospital_id = ${hospitalId} AND delivery_id IS NULL AND ${during('created_at')}
      ) s CROSS JOIN LATERAL (VALUES
        ('STOCK', s.value),
        (CASE s.source WHEN 'STOCK_GIVEN' THEN 'MEDICINE_COST' WHEN 'STOCK_ADDED' THEN 'OPENING' ELSE 'STOCK_LOSS' END, -s.value)
      ) AS line(role, amount)

      -- The general store, the same way
      UNION ALL
      SELECT s.source, to_char(s.day, 'YYYYMMDD')::int, NULL, NULL, s.day::timestamp, s.day, line.role, NULL, line.amount
      FROM (
        SELECT CASE WHEN change IN ('ISSUED', 'RETURNED') THEN 'STORE_GIVEN' WHEN change = 'RECEIVED' THEN 'STORE_ADDED' ELSE 'STORE_LOST' END AS source,
               ${dayOf('created_at')} AS day, value
        FROM store_movements WHERE hospital_id = ${hospitalId} AND delivery_id IS NULL AND ${during('created_at')}
      ) s CROSS JOIN LATERAL (VALUES
        ('STORE', s.value),
        (CASE s.source WHEN 'STORE_GIVEN' THEN 'STORE_USED' WHEN 'STORE_ADDED' THEN 'OPENING' ELSE 'STORE_LOSS' END, -s.value)
      ) AS line(role, amount)

      -- Suppliers: owed when the goods come, paid or credited later
      UNION ALL
      SELECT 'DELIVERY', d.id, d.delivery_no, p.name, d.created_at, ${dayOf('d.created_at')}, line.role, NULL, line.amount
      FROM deliveries d JOIN suppliers p ON p.id = d.supplier_id CROSS JOIN LATERAL (VALUES (CASE WHEN d.is_store THEN 'STORE' ELSE 'STOCK' END, d.total), ('SUPPLIERS', -d.total)) AS line(role, amount)
      WHERE d.hospital_id = ${hospitalId} AND ${during('d.created_at')}
      UNION ALL
      SELECT x.source, x.source_id, NULL, x.about, x.at, x.day, line.role, NULL, x.sign * line.amount
      FROM (${withCancelled('SUPPLIER_PAYMENT', 'supplier_payments', 'paid_on', Prisma.sql`x.amount, x.method, p.name AS about`, Prisma.sql`JOIN suppliers p ON p.id = x.supplier_id`)}) x
      CROSS JOIN LATERAL (VALUES ('SUPPLIERS', x.amount), (COALESCE(${moneyIn('x.method')}, 'SUPPLIER_CREDIT'), -x.amount)) AS line(role, amount)

      -- Salaries: owed when the payroll is finished, then paid
      UNION ALL
      SELECT x.source, x.source_id, x.run_no, NULL, x.at, x.day, line.role, NULL, x.sign * line.amount
      FROM (${withCancelled(
        'PAYROLL',
        'payroll_runs',
        'booked_on',
        Prisma.sql`x.run_no, slips.gross, slips.net, slips.deductions, slips.employer`,
        Prisma.sql`CROSS JOIN LATERAL (SELECT SUM(gross) AS gross, SUM(net) AS net, SUM(deductions) AS deductions, SUM(employer) AS employer FROM payslips WHERE run_id = x.id) slips`,
      )}) x
      CROSS JOIN LATERAL (VALUES ('SALARIES', x.gross + x.employer), ('SALARIES_OWED', -x.net), ('DEDUCTIONS', -x.deductions - x.employer)) AS line(role, amount)
      UNION ALL
      SELECT x.source, x.source_id, x.run_no, NULL, x.at, x.day, line.role, NULL, x.sign * line.amount
      FROM (${withCancelled('SALARY', 'salary_payments', 'paid_on', Prisma.sql`x.amount, x.method, r.run_no`, Prisma.sql`JOIN payslips s ON s.id = x.payslip_id JOIN payroll_runs r ON r.id = s.run_id`)}) x
      CROSS JOIN LATERAL (VALUES ('SALARIES_OWED', x.amount), (${moneyIn('x.method')}, -x.amount)) AS line(role, amount)

      -- Cash that was counted and didn't match
      UNION ALL
      SELECT 'CASH_COUNT', c.id, NULL, NULL, c.created_at, ${dayOf('c.created_at')}, line.role, NULL, line.amount
      FROM cash_counts c CROSS JOIN LATERAL (VALUES ('CASH', c.counted - c.expected), ('CASH_DIFFERENCE', c.expected - c.counted)) AS line(role, amount)
      WHERE c.hospital_id = ${hospitalId} AND ${during('c.created_at')}

      -- Written by hand
      UNION ALL
      SELECT x.source, x.source_id, x.entry_no, x.about, x.at, x.day, NULL, l.account_id, x.sign * l.amount
      FROM (${withCancelled('ENTRY', 'journal_entries', 'day', Prisma.sql`x.entry_no, x.memo AS about`)}) x JOIN journal_lines l ON l.entry_id = x.source_id
    ) every_line WHERE amount <> 0`;
}

// -----------------------------------------------------------------------------
// Closed books
// -----------------------------------------------------------------------------

/** The last day that is closed, as "2026-11-30"; null when none is. */
export async function closedThrough(db, hospitalId) {
  const closing = await db.bookClosing.findFirst({ where: { hospitalId, reopenedAt: null }, select: { throughDay: true }, orderBy: { throughDay: 'desc' } });
  return fromDateColumn(closing?.throughDay);
}

/**
 * Refuse to date something on a day that is closed, or before the books begin, where it would
 * never be counted. Inside the transaction that writes it: the hospital is locked against a
 * closing at the same moment.
 */
export async function assertBooksOpen(tx, hospitalId, day) {
  if (day < BEGINNING) throw ApiError.badRequest('Check the date: the books begin in the year 2000');
  await tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR SHARE`;
  const closed = await closedThrough(tx, hospitalId);
  if (closed && day <= closed) {
    throw ApiError.conflict(`The books are closed up to ${sayDay(toDateColumn(closed))}. Use a later date.`, { code: 'BOOKS_CLOSED' });
  }
}

// -----------------------------------------------------------------------------
// Reading them
// -----------------------------------------------------------------------------

const accountSelect = { id: true, code: true, name: true, type: true, role: true, isMoney: true, isActive: true };

/** The hospital's accounts in the order of their codes. */
export const readAccounts = (hospitalId, db = prisma) => db.account.findMany({ where: { hospitalId }, select: accountSelect, orderBy: [{ code: 'asc' }, { id: 'asc' }] });

const idOf = (accounts) => {
  const byRole = new Map(accounts.map((account) => [account.role, account.id]));
  return (line) => line.account_id ?? byRole.get(line.role);
};

/** What went into (+) or out of (-) each account in a period, in paisa: account id → amount. */
export async function movedBetween(hospitalId, accounts, from, to, db = prisma) {
  const moved = new Map();
  if (from > to) return moved;
  const rows = await db.$queryRaw`SELECT role, account_id, SUM(amount)::text AS amount FROM (${linesBetween(hospitalId, from, to)}) l GROUP BY role, account_id`;
  const accountOf = idOf(accounts);
  for (const row of rows) moved.set(accountOf(row), (moved.get(accountOf(row)) ?? 0) + toPaisa(row.amount));
  return moved;
}

/** What each account held at the end of a day, in paisa. Starts from the last closing before it, so that old years needn't be added up again. */
export async function balancesAt(hospitalId, accounts, day, db = prisma) {
  const closing = await db.bookClosing.findFirst({ where: { hospitalId, reopenedAt: null, throughDay: { lte: toDateColumn(day) } }, select: { throughDay: true, balances: true }, orderBy: { throughDay: 'desc' } });
  const held = new Map(Object.entries(closing?.balances ?? {}).map(([id, rupees]) => [Number(id), toPaisa(rupees)]));
  const moved = await movedBetween(hospitalId, accounts, closing ? moveDay(fromDateColumn(closing.throughDay), 1) : BEGINNING, day, db);
  for (const [id, amount] of moved) held.set(id, (held.get(id) ?? 0) + amount);
  return held;
}

const toLine = (accounts) => {
  const accountOf = idOf(accounts);
  const byId = new Map(accounts.map((account) => [account.id, account]));
  return (line) => {
    const { id, code, name } = byId.get(accountOf(line));
    return { account: { id, code, name }, amount: Number(line.amount) };
  };
};

/** What the journal can be narrowed to, and the sources each stands for. */
const GROUPS = {
  BILLS: ['BILL', 'REFUND'],
  DEPOSITS: ['DEPOSIT'],
  STOCK: ['STOCK_GIVEN', 'STOCK_ADDED', 'STOCK_LOST'],
  STORE: ['STORE_GIVEN', 'STORE_ADDED', 'STORE_LOST'],
  SUPPLIERS: ['DELIVERY', 'SUPPLIER_PAYMENT', 'SUPPLIER_PAYMENT_CANCELLED'],
  SALARIES: ['PAYROLL', 'PAYROLL_CANCELLED', 'SALARY', 'SALARY_CANCELLED'],
  CASH: ['CASH_COUNT'],
  ENTRIES: ['ENTRY', 'ENTRY_CANCELLED'],
};

const only = (group) => (Object.hasOwn(GROUPS, group ?? '') ? Prisma.sql`WHERE source IN (${Prisma.join(GROUPS[group])})` : Prisma.empty);

/** One page of entries, newest first, each with its lines. */
export async function readJournal(hospitalId, { from, to, group, skip, take }) {
  const accounts = await readAccounts(hospitalId);
  const rows = await prisma.$queryRaw`
    WITH lines AS MATERIALIZED (SELECT * FROM (${linesBetween(hospitalId, from, to)}) l ${only(group)}),
    entries AS (SELECT source, source_id, day, MAX(at) AS at, COUNT(*) OVER ()::int AS total FROM lines GROUP BY source, source_id, day),
    page AS (SELECT * FROM entries ORDER BY day DESC, at DESC, source, source_id DESC OFFSET ${skip} LIMIT ${take})
    SELECT p.total, p.source, p.source_id, p.day, p.at, MAX(l.no) AS no, MAX(l.about) AS about, l.role, l.account_id, SUM(l.amount)::text AS amount
    FROM page p JOIN lines l USING (source, source_id, day)
    GROUP BY p.total, p.source, p.source_id, p.day, p.at, l.role, l.account_id
    ORDER BY p.day DESC, p.at DESC, p.source, p.source_id DESC, SUM(l.amount) DESC`;
  const readLine = toLine(accounts);
  const entries = new Map();
  for (const row of rows) {
    const key = `${row.source} ${row.source_id}`;
    if (!entries.has(key)) entries.set(key, { source: row.source, sourceId: row.source_id, no: row.no, about: row.about, day: fromDateColumn(row.day), lines: [] });
    entries.get(key).lines.push(readLine(row));
  }
  return { total: rows[0]?.total ?? 0, rows: [...entries.values()] };
}

/** Every line of a period in the order it happened, for a file. */
export async function readEveryLine(hospitalId, { from, to, limit }) {
  const accounts = await readAccounts(hospitalId);
  const rows = await prisma.$queryRaw`
    SELECT source, source_id, day, MAX(no) AS no, MAX(about) AS about, role, account_id, SUM(amount)::text AS amount
    FROM (${linesBetween(hospitalId, from, to)}) l GROUP BY source, source_id, day, role, account_id
    ORDER BY day, MAX(at), source, source_id, SUM(amount) DESC LIMIT ${limit}`;
  const readLine = toLine(accounts);
  return rows.map((row) => ({ source: row.source, no: row.no, about: row.about, day: fromDateColumn(row.day), ...readLine(row) }));
}

/** One account's lines in a period, oldest first, with what it held after each (starting from `opening`, in paisa). */
export async function readAccountLines(hospitalId, account, { from, to, opening, skip, take }) {
  const rows = await prisma.$queryRaw`
    SELECT *, (SUM(amount) OVER (ORDER BY day, at, source, source_id) + ${toRupees(opening)}::numeric)::text AS balance, COUNT(*) OVER ()::int AS total
    FROM (
      SELECT source, source_id, day, MAX(at) AS at, MAX(no) AS no, MAX(about) AS about, SUM(amount) AS amount
      FROM (${linesBetween(hospitalId, from, to)}) l WHERE account_id = ${account.id} OR role = ${account.role}
      GROUP BY source, source_id, day
    ) entries ORDER BY day, at, source, source_id OFFSET ${skip} LIMIT ${take}`;
  return {
    total: rows[0]?.total ?? 0,
    rows: rows.map((row) => ({ source: row.source, sourceId: row.source_id, no: row.no, about: row.about, day: fromDateColumn(row.day), amount: Number(row.amount), balance: Number(row.balance) })),
  };
}
