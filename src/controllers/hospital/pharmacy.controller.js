import { openAdmission } from '../../services/hospital/admissionView.service.js';
import { dispense, listPrescriptions, openPrescription, returnFromStay, returnMedicines } from '../../services/hospital/pharmacy.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /pharmacy/prescriptions?day=&status=WAITING|PART|DONE&search=&page= */
export const getPrescriptions = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listPrescriptions(req.user, req.query)) });
});

export const getPrescription = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, prescription: await openPrescription(req.user, Number(req.params.consultationId)) });
});

/**
 * POST /pharmacy/dispense — give out medicines and take the payment, together; or
 * with `onStay: true` put them on a hospital stay. Answers with the receipt, or the stay.
 */
export const giveOut = asyncHandler(async (req, res) => {
  const { bill, stay } = await dispense(req.user, req.body || {});
  res.status(201).json({ success: true, message: bill ? `Bill ${bill.billNo} paid` : 'Added to the hospital stay', bill, stay });
});

export const takeBack = asyncHandler(async (req, res) => {
  const bill = await returnMedicines(req.user, Number(req.params.billId), req.body || {});
  res.status(200).json({ success: true, message: `Bill ${bill.billNo} refunded`, bill });
});

/** POST /pharmacy/dispenses/:id/return — from a patient on the ward. Answers with the stay. */
export const takeBackFromStay = asyncHandler(async (req, res) => {
  const admissionId = await returnFromStay(req.user, Number(req.params.dispenseId), req.body || {});
  res.status(200).json({ success: true, message: 'Medicines taken back', admission: await openAdmission(req.user, admissionId) });
});
