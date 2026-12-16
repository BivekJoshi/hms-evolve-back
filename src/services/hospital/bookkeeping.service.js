import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { fromDateColumn, localDay, sayDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { readDay, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { balancesAt, closedThrough, readAccounts } from './ledger.service.js';

/** Keeping the books right: counting the cash, and closing the months that are done. */

const name = { select: { name: true } };
const lockHospital = (tx, hospitalId) => tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;

// -----------------------------------------------------------------------------
// Cash
// -----------------------------------------------------------------------------

/** Nepal's notes and coins. */
const NOTES = [1000, 500, 100, 50, 20, 10, 5, 2, 1];
const countSelect = { id: true, expected: true, counted: true, notes: true, note: true, createdAt: true, createdBy: name };
const toCount = ({ createdBy, ...count }) => ({
  ...count,
  expected: Number(count.expected),
  counted: Number(count.counted),
  difference: toRupees(toPaisa(count.counted) - toPaisa(count.expected)),
  createdBy: createdBy.name,
});

/** The cash there should be, in paisa. */
async function expectedCash(hospitalId, db = prisma) {
  const cash = (await readAccounts(hospitalId, db)).filter((account) => account.role === 'CASH');
  return (await balancesAt(hospitalId, cash, localDay(), db)).get(cash[0].id) ?? 0;
}

export async function listCashCounts(hospitalId, query) {
  const where = { hospitalId };
  const page = await paginate(query, {
    count: () => prisma.cashCount.count({ where }),
    find: (range) => prisma.cashCount.findMany({ where, ...range, select: countSelect, orderBy: { id: 'desc' } }),
  });
  return { ...page, rows: page.rows.map(toCount), expected: toRupees(await expectedCash(hospitalId)) };
}

/** `{ "1000": 12 }` → the notes and what they come to, in paisa. */
function readNotes(notes) {
  const counted = NOTES.map((worth) => [worth, readWholeNumber(notes[worth] || 0, `How many of ${worth}`, { min: 0, max: 1_000_000 })]).filter(([, many]) => many);
  return { notes: Object.fromEntries(counted), paisa: counted.reduce((sum, [worth, many]) => sum + worth * many * 100, 0) };
}

/**
 * Write down a count. What is missing or too much goes into the books with it.
 * `expected` is the figure on the screen: if money came in or went out while it was
 * being counted, the count is out of date and has to be done again.
 */
export async function countCash(user, body) {
  const { hospitalId } = user;
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const seen = toPaisa(body.expected);
  const { notes, paisa } = body.notes && typeof body.notes === 'object' ? readNotes(body.notes) : { notes: {}, paisa: toPaisa(readPrice(body.counted, 'The cash counted', 1_000_000_000)) };
  const note = readText(body, 'note', 'Note', { maxLength: 255 });
  return prisma.$transaction(async (tx) => {
    await lockHospital(tx, hospitalId);
    const same = await tx.cashCount.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: countSelect });
    if (same) return toCount(same);
    const expected = await expectedCash(hospitalId, tx);
    if (seen !== expected) throw ApiError.conflict(`Money came in or went out while you were counting: there should now be NPR ${toRupees(expected)}. Count again.`, { code: 'CASH_CHANGED' });
    if (expected !== paisa && !note) throw ApiError.badRequest('Say why the cash is different, or that you don’t know');
    return toCount(await tx.cashCount.create({ data: { hospitalId, expected: toRupees(expected), counted: toRupees(paisa), notes, note, requestKey, createdById: user.id }, select: countSelect }));
  });
}

// -----------------------------------------------------------------------------
// Closing
// -----------------------------------------------------------------------------

const closingSelect = { id: true, throughDay: true, note: true, closedAt: true, reopenedAt: true, reopenReason: true, closedBy: name, reopenedBy: name };
const toClosing = ({ closedBy, reopenedBy, ...closing }) => ({ ...closing, throughDay: fromDateColumn(closing.throughDay), closedBy: closedBy.name, reopenedBy: reopenedBy?.name ?? null });

/** Which days are closed, every closing so far, and what may still belong before the next one. */
export async function listClosings(hospitalId) {
  const [closings, drafts] = await Promise.all([
    prisma.bookClosing.findMany({ where: { hospitalId }, select: closingSelect, orderBy: { id: 'desc' }, take: 100 }),
    prisma.payrollRun.findMany({ where: { hospitalId, status: 'DRAFT' }, select: { id: true, runNo: true, fromDay: true, toDay: true }, orderBy: { id: 'asc' } }),
  ]);
  return {
    closedThrough: await closedThrough(prisma, hospitalId),
    closings: closings.map(toClosing),
    draftPayrolls: drafts.map((run) => ({ ...run, fromDay: fromDateColumn(run.fromDay), toDay: fromDateColumn(run.toDay) })),
  };
}

/** Close the books up to a day that is over. Nothing can be dated on or before it any more. */
export async function closeBooks(user, body) {
  const { hospitalId } = user;
  const day = readDay(body.throughDay, 'The last day to close');
  const note = readText(body, 'note', 'Note', { maxLength: 255 });
  if (day >= localDay()) throw ApiError.badRequest('Only days that are over can be closed');
  await prisma.$transaction(async (tx) => {
    await lockHospital(tx, hospitalId);
    const closed = await closedThrough(tx, hospitalId);
    if (closed && day <= closed) throw ApiError.conflict(`The books are already closed up to ${sayDay(toDateColumn(closed))}.`, { code: 'BOOKS_CLOSED' });
    const balances = await balancesAt(hospitalId, await readAccounts(hospitalId, tx), day, tx);
    await tx.bookClosing.create({
      data: { hospitalId, throughDay: toDateColumn(day), balances: Object.fromEntries([...balances].filter(([, paisa]) => paisa).map(([id, paisa]) => [id, toRupees(paisa)])), note, closedById: user.id },
    });
  }, { timeout: 30_000 });
  return listClosings(hospitalId);
}

/** Open the last closing again, with a reason that stays to be seen. */
export async function reopenBooks(user, id, body) {
  const { hospitalId } = user;
  const reopenReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await prisma.$transaction(async (tx) => {
    await lockHospital(tx, hospitalId);
    const closing = await tx.bookClosing.findFirst({ where: { id, hospitalId }, select: { throughDay: true, reopenedAt: true } });
    if (!closing) throw ApiError.notFound('Closing not found');
    if (closing.reopenedAt) throw ApiError.conflict('This was already opened again.', { code: 'WRONG_STATUS' });
    if (fromDateColumn(closing.throughDay) !== (await closedThrough(tx, hospitalId))) throw ApiError.conflict('Later days are closed too. Open the last closing first.', { code: 'WRONG_STATUS' });
    await tx.bookClosing.update({ where: { id }, data: { reopenedAt: new Date(), reopenedById: user.id, reopenReason } });
  });
  return listClosings(hospitalId);
}
