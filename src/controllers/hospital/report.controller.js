import { bedReport, compared, depositReport, incomeReport, medicineReport, theatreReport } from '../../services/hospital/report.service.js';
import { emergencyReport } from '../../services/hospital/emergencyReport.service.js';
import { waitingReport } from '../../services/hospital/waitingReport.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** GET /reports/…?from=2026-12-01&to=2026-12-31 — this month so far when no days are given. */
const report = (read) =>
  asyncHandler(async (req, res) => {
    res.status(200).json({ success: true, ...(await read(req.hospital.id, req.query)) });
  });

const totalsOnly = ({ totals }) => ({ totals });

export const getIncome = report(compared(incomeReport, totalsOnly));
export const getDepositReport = report(depositReport);
export const getBedReport = report(compared(bedReport, ({ totals, admitted, discharged, averageDays }) => ({ totals, admitted, discharged, averageDays })));
export const getTheatreReport = report(compared(theatreReport, totalsOnly));
export const getWaitingReport = report(compared(waitingReport, totalsOnly));
export const getEmergencyReport = report(compared(emergencyReport, totalsOnly));
/** Also `&page=`. */
export const getMedicineReport = report(medicineReport);
