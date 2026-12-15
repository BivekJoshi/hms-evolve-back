import { createBill, getBill, listBills, refundBill } from '../../services/hospital/bill.service.js';
import { readDepositOf } from '../../services/hospital/deposit.service.js';
import { insuranceDiscounts } from '../../services/hospital/patientInsurance.service.js';
import { listServices } from '../../services/hospital/priceList.service.js';
import { listTaxRules } from '../../services/hospital/taxRule.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /billing-options?patientId= — what the payment form needs: services on offer, taxes in force, and what the patient has paid in advance or gets off for their insurance. */
export const getBillingOptions = asyncHandler(async (req, res) => {
  const patientId = Number(req.query.patientId);
  const [services, taxRules, deposit, insurances] = await Promise.all([
    listServices(req.hospital.id, { activeOnly: true }),
    listTaxRules(req.hospital.id, { activeOnly: true }),
    readDepositOf(req.hospital.id, patientId),
    insuranceDiscounts(req.hospital.id, patientId),
  ]);
  res.status(200).json({ success: true, services, taxRules, deposit, insurances });
});

/** GET /bills?day=&search=&page= */
export const getBills = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listBills(req.user, req.query)) });
});

export const getOneBill = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, bill: await getBill(req.user, Number(req.params.billId)) });
});

export const addBill = asyncHandler(async (req, res) => {
  const bill = await createBill(req.user, req.body || {});
  res.status(201).json({ success: true, message: `Bill ${bill.billNo} paid`, bill });
});

export const refund = asyncHandler(async (req, res) => {
  const bill = await refundBill(req.user, Number(req.params.billId), req.body || {});
  res.status(200).json({ success: true, message: `Bill ${bill.billNo} refunded`, bill });
});
