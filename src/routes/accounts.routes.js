import { Router } from 'express';
import * as books from '../controllers/hospital/accounts.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';

/** The books of a verified hospital. Mounted at /api/hospital/accounts, behind its guards. */
const router = Router();
for (const name of ['bookAccountId', 'journalId', 'closingId']) router.param(name, idParam);
router.use(requirePermission('accounts:manage'));

router.get('/overview', books.getOverview);
router.get('/chart', books.getAccounts);
router.post('/chart', books.addAccount);
router.patch('/chart/:bookAccountId', books.editAccount);
router.get('/chart/:bookAccountId/ledger', books.getLedger);

router.get('/journal', books.getJournal);
router.get('/journal/file', books.getJournalFile);
router.get('/bills/file', books.getBillsFile);
router.get('/trial-balance', books.getTrialBalance);
router.get('/income-statement', books.getIncomeStatement);
router.get('/balance-sheet', books.getBalanceSheet);

router.post('/entries', books.addEntry);
router.get('/entries/:journalId', books.getEntry);
router.post('/entries/:journalId/cancel', books.cancelEntry);

router.get('/cash-counts', books.getCashCounts);
router.post('/cash-counts', books.addCashCount);

router.get('/closings', books.getClosings);
router.post('/closings', books.closeBooks);
router.post('/closings/:closingId/reopen', requirePermission('accounts:reopen'), books.reopenBooks);

export default router;
