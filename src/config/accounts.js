/**
 * The accounts every hospital starts with. Those with a `role` are used by the app
 * itself (ledger.service.js) and can be renamed but not switched off; the rest are
 * there to start from. `isFollowed` ones only move with their own pages (stock,
 * suppliers, deposits, payroll), so an entry by hand can't make the two differ.
 *
 * A role added here needs a migration that gives it to the hospitals there are.
 */
export const ACCOUNTS = [
  { code: '1010', name: 'Cash in hand', type: 'ASSET', role: 'CASH', isMoney: true },
  { code: '1020', name: 'Bank account', type: 'ASSET', role: 'BANK', isMoney: true },
  { code: '1030', name: 'Card payments on the way to the bank', type: 'ASSET', role: 'CARD', isMoney: true },
  { code: '1040', name: 'Online payments on the way to the bank', type: 'ASSET', role: 'ONLINE', isMoney: true },
  { code: '1200', name: 'Medicines in stock', type: 'ASSET', role: 'STOCK' },
  { code: '1210', name: 'General store', type: 'ASSET', role: 'STORE' },
  { code: '1500', name: 'Equipment and furniture', type: 'ASSET' },
  { code: '2010', name: 'Owed to suppliers', type: 'LIABILITY', role: 'SUPPLIERS' },
  { code: '2020', name: "Patients' deposits", type: 'LIABILITY', role: 'DEPOSITS' },
  { code: '2030', name: 'Tax collected on bills', type: 'LIABILITY', role: 'TAX' },
  { code: '2040', name: 'Salaries still to pay', type: 'LIABILITY', role: 'SALARIES_OWED' },
  { code: '2050', name: 'Taken from salaries, to pay on', type: 'LIABILITY', role: 'DEDUCTIONS' },
  { code: '2100', name: 'Loans', type: 'LIABILITY' },
  { code: '3010', name: 'Opening balances', type: 'EQUITY', role: 'OPENING' },
  { code: '3020', name: "Owner's money put in or taken out", type: 'EQUITY' },
  { code: '4010', name: 'Consultations', type: 'INCOME', role: 'CONSULTATION' },
  { code: '4020', name: 'Services', type: 'INCOME', role: 'SERVICE' },
  { code: '4030', name: 'Medicines', type: 'INCOME', role: 'MEDICINE' },
  { code: '4040', name: 'Lab tests', type: 'INCOME', role: 'LAB' },
  { code: '4050', name: 'X-rays and scans', type: 'INCOME', role: 'IMAGING' },
  { code: '4060', name: 'Beds', type: 'INCOME', role: 'BED' },
  { code: '4110', name: 'Discounts given', type: 'INCOME', role: 'DISCOUNT' },
  { code: '4120', name: 'Refunds given', type: 'INCOME', role: 'REFUND' },
  { code: '4200', name: 'Credits from suppliers', type: 'INCOME', role: 'SUPPLIER_CREDIT' },
  { code: '4900', name: 'Other income', type: 'INCOME' },
  { code: '5010', name: 'Cost of medicines given out', type: 'EXPENSE', role: 'MEDICINE_COST' },
  { code: '5020', name: 'Medicines expired, lost or corrected', type: 'EXPENSE', role: 'STOCK_LOSS' },
  { code: '5030', name: 'Store goods used', type: 'EXPENSE', role: 'STORE_USED' },
  { code: '5040', name: 'Store goods lost, thrown away or corrected', type: 'EXPENSE', role: 'STORE_LOSS' },
  { code: '5100', name: 'Salaries', type: 'EXPENSE', role: 'SALARIES' },
  { code: '5200', name: 'Rent', type: 'EXPENSE' },
  { code: '5210', name: 'Electricity and water', type: 'EXPENSE' },
  { code: '5220', name: 'Repairs and maintenance', type: 'EXPENSE' },
  { code: '5230', name: 'Cleaning and laundry', type: 'EXPENSE' },
  { code: '5240', name: 'Office supplies', type: 'EXPENSE' },
  { code: '5250', name: 'Medical supplies', type: 'EXPENSE' },
  { code: '5260', name: 'Phone and internet', type: 'EXPENSE' },
  { code: '5270', name: 'Bank and card charges', type: 'EXPENSE', role: 'CHARGES' },
  { code: '5280', name: 'Cash missing or too much', type: 'EXPENSE', role: 'CASH_DIFFERENCE' },
  { code: '5900', name: 'Other expenses', type: 'EXPENSE' },
];

const FOLLOWED = ['STOCK', 'STORE', 'SUPPLIERS', 'DEPOSITS', 'SALARIES_OWED'];
export const isFollowed = ({ role }) => FOLLOWED.includes(role);
