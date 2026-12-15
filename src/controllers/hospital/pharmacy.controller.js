import { dispense, listPrescriptions, openPrescription, returnMedicines } from '../../services/hospital/pharmacy.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /pharmacy/prescriptions?day=&status=WAITING|PART|DONE&search=&page= */
export const getPrescriptions = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listPrescriptions(req.user, req.query)) });
});

export const getPrescription = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, prescription: await openPrescription(req.user, Number(req.params.consultationId)) });
});

/** POST /pharmacy/dispense — give out medicines and take the payment, together. Answers with the receipt. */
export const giveOut = asyncHandler(async (req, res) => {
  const bill = await dispense(req.user, req.body || {});
  res.status(201).json({ success: true, message: `Bill ${bill.billNo} paid`, bill });
});

export const takeBack = asyncHandler(async (req, res) => {
  const bill = await returnMedicines(req.user, Number(req.params.billId), req.body || {});
  res.status(200).json({ success: true, message: `Bill ${bill.billNo} refunded`, bill });
});
