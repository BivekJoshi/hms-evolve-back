import { Router } from 'express';
import * as hr from '../controllers/hospital/hr.controller.js';
import { requirePermission } from '../middleware/auth.js';
import { idParam } from '../middleware/idParam.js';
import { receiveDocument } from '../middleware/upload.js';

/** The people who work in a verified hospital. Mounted at /api/hospital/hr, behind its guards. */
const router = Router();
for (const name of ['staffId', 'leaveTypeId', 'leaveId', 'shiftId', 'attendanceId', 'payrollId', 'salaryPaymentId', 'staffPaperId', 'noteId']) router.param(name, idParam);

// A person's own work, whatever their role
router.get('/me', hr.getMine);
router.get('/me/share', hr.getMyShare);
router.get('/me/clock', hr.getClock);
router.post('/me/clock', hr.pressClock);
router.post('/me/break', hr.pressBreak);
router.get('/me/reports', hr.getMyReports);
router.put('/me/report', hr.putReport);
router.post('/me/leave', hr.askLeave);
router.post('/me/leave/:leaveId/cancel', hr.cancelMyLeave);
router.post('/me/notes', hr.postNote);
router.put('/me/notes/:noteId', hr.putNote);
router.delete('/me/notes/:noteId', hr.dropNote);
router.get('/leave-types', hr.getLeaveTypes);

// Jobs and salaries
const manage = requirePermission('hr:manage');
router.get('/running-out', manage, hr.getRunningOut);
router.get('/people/:staffId', manage, hr.getPerson);
router.put('/people/:staffId/job', manage, hr.saveJob);
router.post('/people/:staffId/salaries', manage, hr.addSalary);
router.post('/people/:staffId/share-terms', manage, hr.addShareTerms);
router.put('/people/:staffId/allowance', manage, hr.putAllowance);
router.post('/people/:staffId/papers', manage, receiveDocument, hr.postPaper);
router.get('/people/:staffId/papers/:staffPaperId', manage, hr.getPaper);
router.delete('/people/:staffId/papers/:staffPaperId', manage, hr.deletePaper);

// Leave
router.post('/leave-types', manage, hr.addLeaveType);
router.patch('/leave-types/:leaveTypeId', manage, hr.editLeaveType);
router.get('/leave', manage, hr.getLeave);
router.post('/leave', manage, hr.writeLeave);
router.post('/leave/:leaveId/decide', manage, hr.decide);
router.post('/leave/:leaveId/cancel', manage, hr.cancelAnyLeave);

// Roster and attendance
router.get('/roster', manage, hr.getRoster);
router.post('/roster', manage, hr.addShifts);
router.post('/roster/copy', manage, hr.copyWeek);
router.delete('/roster/:shiftId', manage, hr.removeShift);
router.get('/attendance', manage, hr.getAttendance);
router.get('/attendance/sheet', manage, hr.getAttendanceSheet);
router.post('/attendance', manage, hr.addAttendance);
router.post('/attendance/:attendanceId/correct', manage, hr.correctAttendance);

// What people wrote about their days
router.get('/reports', manage, hr.getReports);
router.get('/people/:staffId/reports', manage, hr.getPersonReports);

// Payroll
const pay = requirePermission('payroll:manage');
router.get('/payroll', pay, hr.getPayrolls);
router.post('/payroll', pay, hr.startPayroll);
router.get('/payroll/:payrollId', pay, hr.getPayroll);
router.post('/payroll/:payrollId/refresh', pay, hr.refreshPayroll);
router.put('/payroll/:payrollId/people/:staffId', pay, hr.putExtras);
router.post('/payroll/:payrollId/finish', pay, hr.finishPayroll);
router.post('/payroll/:payrollId/cancel', pay, hr.cancelPayroll);
router.post('/payroll/:payrollId/payments', pay, hr.paySalaries);
router.post('/payroll/:payrollId/payments/:salaryPaymentId/cancel', pay, hr.cancelPayment);

// The doctors' share of the fees, paid with the payroll
router.get('/shares', pay, hr.getShares);
router.get('/shares/file', pay, hr.getSharesFile);
router.get('/people/:staffId/share', pay, hr.getShareOf);

export default router;
