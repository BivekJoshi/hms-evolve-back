import { isFollowed } from '../../config/accounts.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { readChoice, readDay, readId, readPrice, readText } from '../../utils/readBody.js';
import { assertBooksOpen, readAccounts } from './ledger.service.js';

/**
 * What no other page knows about: rent, electricity, cash taken to the bank, a loan,
 * and what was there before the hospital began using the app. Each form turns into
 * lines that balance; the database refuses any that don't.
 */

const KINDS = ['EXPENSE', 'INCOME', 'TRANSFER', 'OPENING', 'GENERAL'];
const MAX_LINES = 60;
const MAX_AMOUNT = 1_000_000_000;

const name = { select: { name: true } };
const entrySelect = {
  id: true, entryNo: true, kind: true, day: true, memo: true, party: true, reference: true, createdAt: true, cancelledAt: true, cancelReason: true,
  createdBy: name, cancelledBy: name,
  lines: { select: { amount: true, account: { select: { id: true, code: true, name: true } } }, orderBy: { id: 'asc' } },
};

const toEntry = ({ createdBy, cancelledBy, lines, ...entry }) => ({
  ...entry,
  day: fromDateColumn(entry.day),
  createdBy: createdBy.name,
  cancelledBy: cancelledBy?.name ?? null,
  lines: lines.map((line) => ({ ...line, amount: Number(line.amount) })),
});

export async function getEntry(hospitalId, id) {
  const entry = await prisma.journalEntry.findFirst({ where: { id, hospitalId }, select: entrySelect });
  if (!entry) throw ApiError.notFound('Entry not found');
  return toEntry(entry);
}

function readAmount(value, label = 'Amount') {
  const amount = toPaisa(readPrice(value, label, MAX_AMOUNT));
  if (!amount) throw ApiError.badRequest('Enter the amount');
  return amount;
}

/** Picks accounts this hospital can write in by hand. */
function accountPicker(accounts) {
  return (value, missing, { isMoney = false } = {}) => {
    const id = readId(value, missing);
    const account = accounts.find((item) => item.id === id);
    if (!account) throw ApiError.notFound('Account not found');
    if (!account.isActive) throw ApiError.badRequest(`${account.name} is switched off`);
    if (isMoney && !account.isMoney) throw ApiError.badRequest(`${account.name} holds no money. ${missing}`);
    if (isFollowed(account)) throw ApiError.badRequest(`${account.name} follows its own page in the app, so it can't be changed by hand.`);
    return account;
  };
}

/** Each kind of entry as lines, in paisa: into an account (+), out of it (-). */
const LINES = {
  EXPENSE(body, pick) {
    const amount = readAmount(body.amount);
    const what = pick(body.accountId, 'Choose what it was for');
    if (what.isMoney) throw ApiError.badRequest('Use "Move money" for money that stays in the hospital');
    return [{ account: what, amount }, { account: pick(body.moneyAccountId, 'Choose what it was paid from', { isMoney: true }), amount: -amount }];
  },
  INCOME(body, pick) {
    const [money, out] = LINES.EXPENSE(body, pick).toReversed();
    return [{ ...money, amount: -money.amount }, { ...out, amount: -out.amount }];
  },
  TRANSFER(body, pick, byRole) {
    const amount = readAmount(body.amount);
    const charge = toPaisa(readPrice(body.charge || 0, 'The charge', MAX_AMOUNT));
    const from = pick(body.fromAccountId, 'Choose where the money was', { isMoney: true });
    const to = pick(body.toAccountId, 'Choose where it went', { isMoney: true });
    if (from.id === to.id) throw ApiError.badRequest('Choose two different accounts');
    if (charge >= amount) throw ApiError.badRequest('The charge is more than the money that was moved');
    return [{ account: to, amount: amount - charge }, ...(charge ? [{ account: byRole('CHARGES'), amount: charge }] : []), { account: from, amount: -amount }];
  },
  /** Each account with what it held: what the hospital has is +, what it owes -. The rest is the owners'. */
  OPENING(body, pick, byRole) {
    const lines = readList(body.lines).map((line) => {
      const account = pick(line?.accountId, 'Choose an account on every line');
      if (['INCOME', 'EXPENSE'].includes(account.type) || account.role === 'OPENING') throw ApiError.badRequest(`${account.name} starts at nothing`);
      return { account, amount: readAmount(line.amount) * (account.type === 'ASSET' ? 1 : -1) };
    });
    const rest = -sumOf(lines);
    return rest ? [...lines, { account: byRole('OPENING'), amount: rest }] : lines;
  },
  GENERAL(body, pick) {
    const lines = readList(body.lines).map((line) => {
      const [debit, credit] = [readPrice(line?.debit || 0, 'Debit', MAX_AMOUNT), readPrice(line?.credit || 0, 'Credit', MAX_AMOUNT)].map(toPaisa);
      if (Boolean(debit) === Boolean(credit)) throw ApiError.badRequest('Every line needs either a debit or a credit');
      return { account: pick(line.accountId, 'Choose an account on every line'), amount: debit - credit };
    });
    const differ = sumOf(lines);
    if (differ) throw ApiError.badRequest(`The two sides differ by NPR ${toRupees(Math.abs(differ))}`);
    return lines;
  },
};

const sumOf = (lines) => lines.reduce((sum, line) => sum + line.amount, 0);

function readList(lines) {
  if (!Array.isArray(lines) || !lines.length) throw ApiError.badRequest('Add the accounts');
  if (lines.length > MAX_LINES) throw ApiError.badRequest(`Use at most ${MAX_LINES} lines`);
  return lines;
}

/** Write an entry. The same one sent twice (the same `requestKey`) is written once. */
export async function addEntry(user, body) {
  const { hospitalId } = user;
  const kind = readChoice(body.kind, KINDS, 'Choose what kind of entry this is');
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const day = readDay(body.day ?? localDay(), 'The date');
  if (day > localDay()) throw ApiError.badRequest("The date can't be in the future");
  const accounts = await readAccounts(hospitalId);
  const lines = LINES[kind](body, accountPicker(accounts), (role) => accounts.find((account) => account.role === role));
  const data = {
    hospitalId, kind, requestKey, day: toDateColumn(day), createdById: user.id,
    memo: readText(body, 'memo', 'What it was for', { maxLength: 255, required: true }),
    party: readText(body, 'party', 'Name', { maxLength: 160 }),
    reference: readText(body, 'reference', 'Reference', { maxLength: 100 }),
    lines: { create: lines.map(({ account, amount }) => ({ accountId: account.id, amount: toRupees(amount) })) },
  };

  const id = await prisma.$transaction(async (tx) => {
    const { lastJournalNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastJournalNo: { increment: 1 } }, select: { lastJournalNo: true } });
    const same = await tx.journalEntry.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { id: true } });
    if (same) {
      await tx.hospital.update({ where: { id: hospitalId }, data: { lastJournalNo: { decrement: 1 } } });
      return same.id;
    }
    await assertBooksOpen(tx, hospitalId, day);
    return (await tx.journalEntry.create({ data: { ...data, entryNo: lastJournalNo }, select: { id: true } })).id;
  });
  return getEntry(hospitalId, id);
}

/** A wrong entry: it is taken back today, and stays to be seen. */
export async function cancelEntry(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const { count } = await prisma.journalEntry.updateMany({
    where: { id, hospitalId: user.hospitalId, cancelledAt: null },
    data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason },
  });
  if (!count) {
    await getEntry(user.hospitalId, id);
    throw ApiError.conflict('This entry was already cancelled.', { code: 'WRONG_STATUS' });
  }
  return getEntry(user.hospitalId, id);
}
