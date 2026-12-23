import { createBill, getBill, listBills, refundBill } from '../../services/hospital/bill.service.js';
import { readDepositOf } from '../../services/hospital/deposit.service.js';
import { insuranceDiscounts } from '../../services/hospital/patientInsurance.service.js';
import { listServices } from '../../services/hospital/priceList.service.js';
import { listTaxRules } from '../../services/hospital/taxRule.service.js';
import { listWorkDoctors, nameLineDoctor } from '../../services/hospital/workDoctor.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /billing-options?patientId= — what the payment form needs: services on offer and the doctors who carry them out, taxes in force, and what the patient has paid in advance or gets off for their insurance. */
export const getBillingOptions = asyncHandler(async (req, res) => {
  const patientId = Number(req.query.patientId);
  const [services, taxRules, deposit, insurances, doctors] = await Promise.all([
    listServices(req.hospital.id, { activeOnly: true }),
    listTaxRules(req.hospital.id, { activeOnly: true }),
    readDepositOf(req.hospital.id, patientId),
    insuranceDiscounts(req.hospital.id, patientId),
    listWorkDoctors(req.hospital.id),
  ]);
  res.status(200).json({ success: true, services, taxRules, deposit, insurances, doctors });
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

/** PUT /bills/:id/lines/:lineId/doctor: `{ doctorId, reason }`, who carried a service out. */
export const putLineDoctor = asyncHandler(async (req, res) => {
  const billId = Number(req.params.billId);
  await nameLineDoctor(req.user, billId, Number(req.params.billLineId), req.body || {});
  res.status(200).json({ success: true, message: 'Who carried it out was saved', bill: await getBill(req.user, billId) });
});

export const refund = asyncHandler(async (req, res) => {
  const bill = await refundBill(req.user, Number(req.params.billId), req.body || {});
  res.status(200).json({ success: true, message: `Bill ${bill.billNo} refunded`, bill });
});
