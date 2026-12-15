import { bedReport, depositReport, incomeReport, medicineReport } from '../../services/hospital/report.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /reports/…?from=2026-12-01&to=2026-12-31 — this month so far when no days are given. */
const report = (read) =>
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, ...(await read(req.hospital.id, req.query)) });
  });

export const getIncome = report(incomeReport);
export const getDepositReport = report(depositReport);
export const getBedReport = report(bedReport);
/** Also `&page=`. */
export const getMedicineReport = report(medicineReport);
