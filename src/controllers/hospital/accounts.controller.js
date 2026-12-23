import * as accounts from '../../services/hospital/account.service.js';
import * as books from '../../services/hospital/bookkeeping.service.js';
import * as entries from '../../services/hospital/journalEntry.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

export const getOverview = asyncHandler(async (req, res) => {
  res.json({ success: true, overview: await accounts.booksOverview(req.hospital.id) });
});

export const getAccounts = asyncHandler(async (req, res) => {
  res.json({ success: true, accounts: await accounts.listAccounts(req.hospital.id) });
});

export const addAccount = asyncHandler(async (req, res) => {
  const account = await accounts.addAccount(req.hospital.id, req.body);
  res.status(201).json({ success: true, message: 'Account added', account });
});

export const editAccount = asyncHandler(async (req, res) => {
  const account = await accounts.editAccount(req.hospital.id, Number(req.params.bookAccountId), req.body);
  res.json({ success: true, message: 'Account saved', account });
});

export const getLedger = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await accounts.accountLedger(req.hospital.id, Number(req.params.bookAccountId), req.query)) });
});

export const getJournal = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await accounts.journal(req.hospital.id, req.query)) });
});

const csvFile = (read) =>
  asyncHandler(async (req, res) => {
    const { name, text } = await read(req.hospital.id, req.query);
    res.attachment(name).type('text/csv').send(text);
  });
export const getJournalFile = csvFile(accounts.journalFile);
export const getBillsFile = csvFile(accounts.billsFile);

export const getTrialBalance = asyncHandler(async (req, res) => {
  res.json({ success: true, report: await accounts.trialBalance(req.hospital.id, req.query) });
});

export const getIncomeStatement = asyncHandler(async (req, res) => {
  res.json({ success: true, report: await accounts.incomeStatement(req.hospital.id, req.query) });
});

export const getBalanceSheet = asyncHandler(async (req, res) => {
  res.json({ success: true, report: await accounts.balanceSheet(req.hospital.id, req.query) });
});

export const getEntry = asyncHandler(async (req, res) => {
  res.json({ success: true, entry: await entries.getEntry(req.hospital.id, Number(req.params.journalId)) });
});

export const addEntry = asyncHandler(async (req, res) => {
  const entry = await entries.addEntry(req.user, req.body);
  res.status(201).json({ success: true, message: `Entry ${entry.entryNo} written`, entry });
});

export const cancelEntry = asyncHandler(async (req, res) => {
  const entry = await entries.cancelEntry(req.user, Number(req.params.journalId), req.body);
  res.json({ success: true, message: `Entry ${entry.entryNo} cancelled`, entry });
});

export const getCashCounts = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await books.listCashCounts(req.hospital.id, req.query)) });
});

export const addCashCount = asyncHandler(async (req, res) => {
  const count = await books.countCash(req.user, req.body);
  res.status(201).json({ success: true, message: count.difference ? 'Count saved, with the difference' : 'Count saved. The cash is right.', count });
});

export const getClosings = asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await books.listClosings(req.hospital.id)) });
});

export const closeBooks = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Books closed', ...(await books.closeBooks(req.user, req.body)) });
});

export const reopenBooks = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Books opened again', ...(await books.reopenBooks(req.user, Number(req.params.closingId), req.body)) });
});
