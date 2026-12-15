import { createBill, getBill, listBills, refundBill } from '../../services/hospital/bill.service.js';
import { listServices } from '../../services/hospital/priceList.service.js';
import { listTaxRules } from '../../services/hospital/taxRule.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /billing-options — what the payment form needs: services on offer and taxes in force. */
export const getBillingOptions = asyncHandler(async (req, res) => {
  const [services, taxRules] = await Promise.all([
    listServices(req.hospital.id, { activeOnly: true }),
    listTaxRules(req.hospital.id, { activeOnly: true }),
  ]);
  res.status(200).json({ success: true, services, taxRules });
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
