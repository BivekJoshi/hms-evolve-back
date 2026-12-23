import { sendPrivateFile } from '../../lib/documentFile.js';
import * as attendance from '../../services/hospital/attendance.service.js';
import * as people from '../../services/hospital/employment.service.js';
import * as shares from '../../services/hospital/doctorShare.service.js';
import * as leave from '../../services/hospital/leave.service.js';
import { getMyWork } from '../../services/hospital/myWork.service.js';
import * as notes from '../../services/hospital/personalNote.service.js';
import * as payroll from '../../services/hospital/payroll.service.js';
import * as roster from '../../services/hospital/roster.service.js';
import * as papers from '../../services/hospital/staffPaper.service.js';
import * as workDays from '../../services/hospital/workDay.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { readId } from '../../utils/readBody.js';

/** The people who work here. */

const ok = (res, data, status = 200) => res.status(status).json({ success: true, ...data });
const idOf = (req, param) => Number(req.params[param]);

// Their job and pay

export const getPerson = asyncHandler(async (req, res) => ok(res, { person: await people.getPerson(req.hospital.id, idOf(req, 'staffId')) }));
export const saveJob = asyncHandler(async (req, res) => ok(res, { message: 'Job saved', person: await people.saveEmployment(req.hospital.id, idOf(req, 'staffId'), req.body || {}) }));
export const addSalary = asyncHandler(async (req, res) => ok(res, { message: 'Salary saved', person: await people.setSalary(req.user, idOf(req, 'staffId'), req.body || {}) }, 201));
export const addShareTerms = asyncHandler(async (req, res) => ok(res, { message: 'Share of the fees saved', person: await people.setShareTerms(req.user, idOf(req, 'staffId'), req.body || {}) }, 201));
export const getRunningOut = asyncHandler(async (req, res) => ok(res, { papers: await people.papersRunningOut(req.hospital.id) }));

// Their papers

const withPerson = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const { id } = await people.findPerson(req.hospital.id, idOf(req, 'staffId'));
    await change(req, id);
    ok(res, { message, person: await people.getPerson(req.hospital.id, id) }, status);
  });
export const postPaper = withPerson(201, 'Paper added', (req, id) => papers.addStaffPaper(req.user, id, req.body || {}, req.file));
export const deletePaper = withPerson(200, 'Paper taken off', (req, id) => papers.removeStaffPaper(req.user, id, idOf(req, 'staffPaperId')));
export const getPaper = asyncHandler(async (req, res) => {
  const { path, ...details } = await papers.readStaffPaper(req.hospital.id, idOf(req, 'staffId'), idOf(req, 'staffPaperId'));
  sendPrivateFile(res, path, details);
});

export const putAllowance = asyncHandler(async (req, res) => {
  await leave.setAllowance(req.hospital.id, idOf(req, 'staffId'), req.body || {});
  ok(res, { message: 'Leave days saved', person: await people.getPerson(req.hospital.id, idOf(req, 'staffId')) });
});

// Leave

export const getLeaveTypes = asyncHandler(async (req, res) => ok(res, { leaveTypes: await leave.listLeaveTypes(req.hospital.id) }));
export const addLeaveType = asyncHandler(async (req, res) => ok(res, { message: 'Kind of leave added', leaveType: await leave.createLeaveType(req.hospital.id, req.body || {}) }, 201));
export const editLeaveType = asyncHandler(async (req, res) => ok(res, { message: 'Kind of leave saved', leaveType: await leave.updateLeaveType(req.hospital.id, idOf(req, 'leaveTypeId'), req.body || {}) }));
export const getLeave = asyncHandler(async (req, res) => ok(res, await leave.listLeave(req.hospital.id, req.query)));

/** Says what is already planned in those days, so that it isn't forgotten. */
function sayPlanned(message, planned) {
  const count = (number, one, many) => number > 0 && `${number} ${number === 1 ? one : many}`;
  const still = planned && [count(planned.appointments, 'appointment', 'appointments'), count(planned.shifts, 'shift', 'shifts')].filter(Boolean).join(' and ');
  return still ? `${message}. Still planned in that time: ${still}.` : message;
}

export const writeLeave = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const { id } = await people.findPerson(req.hospital.id, readId(Number(body.staffId), 'Choose who it is for'));
  const result = await leave.askLeave(req.hospital.id, id, body, { approvedBy: req.user.id });
  ok(res, { message: sayPlanned('Leave written down', result.planned), ...result }, 201);
});

export const decide = asyncHandler(async (req, res) => {
  const result = await leave.decideLeave(req.user, idOf(req, 'leaveId'), req.body || {});
  ok(res, { message: sayPlanned(result.leave.status === 'APPROVED' ? 'Leave approved' : 'Leave refused', result.planned), ...result });
});

export const cancelAnyLeave = asyncHandler(async (req, res) => ok(res, { message: 'Leave cancelled', leave: await leave.cancelLeave(req.user, idOf(req, 'leaveId'), { isOwn: false }) }));

// Roster

export const getRoster = asyncHandler(async (req, res) => ok(res, { roster: await roster.getRoster(req.hospital.id, req.query) }));

export const addShifts = asyncHandler(async (req, res) => {
  const count = await roster.addShifts(req.user, req.body || {});
  ok(res, { message: count === 1 ? 'Shift added' : `${count} shifts added`, count }, 201);
});

export const removeShift = asyncHandler(async (req, res) => {
  await roster.removeShift(req.hospital.id, idOf(req, 'shiftId'));
  ok(res, { message: 'Shift removed' });
});

export const copyWeek = asyncHandler(async (req, res) => {
  const { copied, skipped } = await roster.copyWeek(req.user, req.body || {});
  ok(res, { message: `${copied} ${copied === 1 ? 'shift' : 'shifts'} copied${skipped ? `. Left out because they are away or busy: ${skipped}.` : ''}`, copied, skipped }, 201);
});

// Attendance

export const getAttendance = asyncHandler(async (req, res) => ok(res, { attendance: await attendance.getDay(req.hospital.id, req.query) }));

/** GET /hr/attendance/sheet?from=2026-12-01&to=2026-12-31 */
export const getAttendanceSheet = asyncHandler(async (req, res) => ok(res, { sheet: await attendance.getSheet(req.hospital.id, req.query) }));

export const addAttendance = asyncHandler(async (req, res) => {
  const day = await attendance.addAttendance(req.user, req.body || {});
  ok(res, { message: 'Entry added', attendance: await attendance.getDay(req.hospital.id, { day }) }, 201);
});

export const correctAttendance = asyncHandler(async (req, res) => {
  const day = await attendance.correctAttendance(req.user, idOf(req, 'attendanceId'), req.body || {});
  ok(res, { message: 'Entry corrected', attendance: await attendance.getDay(req.hospital.id, { day }) });
});

// Work day reports

export const getReports = asyncHandler(async (req, res) => ok(res, { reports: await workDays.getReports(req.hospital.id, req.query) }));

export const getPersonReports = asyncHandler(async (req, res) => {
  const { id } = await people.findPerson(req.hospital.id, idOf(req, 'staffId'));
  ok(res, { reports: await workDays.getMonth(id, req.query) });
});

// Payroll

const answerRun = (res, message, run, status = 200) => ok(res, { message, payroll: run }, status);
const runId = (req) => idOf(req, 'payrollId');

export const getPayrolls = asyncHandler(async (req, res) => ok(res, await payroll.listPayrolls(req.hospital.id, req.query)));
export const getPayroll = asyncHandler(async (req, res) => ok(res, { payroll: await payroll.getPayroll(req.hospital.id, runId(req)) }));
export const startPayroll = asyncHandler(async (req, res) => answerRun(res, 'Payroll worked out', await payroll.createPayroll(req.user, req.body || {}), 201));
export const refreshPayroll = asyncHandler(async (req, res) => answerRun(res, 'Worked out again', await payroll.refreshPayroll(req.hospital.id, runId(req))));
export const putExtras = asyncHandler(async (req, res) => answerRun(res, 'Payslip changed', await payroll.setExtras(req.hospital.id, runId(req), idOf(req, 'staffId'), req.body || {})));
export const finishPayroll = asyncHandler(async (req, res) => answerRun(res, 'Payroll finished', await payroll.finishPayroll(req.user, runId(req))));
export const cancelPayroll = asyncHandler(async (req, res) => answerRun(res, 'Payroll cancelled', await payroll.cancelPayroll(req.user, runId(req), req.body || {})));
export const paySalaries = asyncHandler(async (req, res) => answerRun(res, 'Payments saved', await payroll.paySalaries(req.user, runId(req), req.body || {}), 201));
export const cancelPayment = asyncHandler(async (req, res) => answerRun(res, 'Payment cancelled', await payroll.cancelSalaryPayment(req.user, runId(req), idOf(req, 'salaryPaymentId'), req.body || {})));

// The doctors' share of the fees

export const getShares = asyncHandler(async (req, res) => ok(res, { shares: await shares.listShares(req.user, req.query) }));
export const getShareOf = asyncHandler(async (req, res) => ok(res, { statement: await shares.getShareOf(req.user, idOf(req, 'staffId'), req.query) }));
export const getMyShare = asyncHandler(async (req, res) => ok(res, { statement: await shares.getOwnShare(req.user, req.query) }));
export const getSharesFile = asyncHandler(async (req, res) => {
  const { name, text } = await shares.sharesFile(req.user, req.query);
  res.attachment(name).type('text/csv').send(text);
});

// A person's own work

export const getMine = asyncHandler(async (req, res) => ok(res, { work: await getMyWork(req.user) }));

/** Only the clock: the top of every page shows it. */
export const getClock = asyncHandler(async (req, res) => ok(res, { clock: await workDays.getClock(req.user) }));

export const pressClock = asyncHandler(async (req, res) => {
  await attendance.pressClock(req.user, req.body || {});
  const work = await getMyWork(req.user);
  ok(res, { message: work.clock.hereSince ? 'Welcome. Your time has started.' : 'Goodbye. Your time is saved.', work });
});

export const pressBreak = asyncHandler(async (req, res) => {
  await attendance.pressBreak(req.user, req.body || {});
  const work = await getMyWork(req.user);
  ok(res, { message: work.clock.breakSince ? 'Your break has started.' : 'Your break is over.', work });
});

export const putReport = asyncHandler(async (req, res) => {
  await workDays.saveReport(req.user, req.body || {});
  ok(res, { message: 'Report saved', work: await getMyWork(req.user) });
});

export const getMyReports = asyncHandler(async (req, res) => ok(res, { reports: await workDays.getMonth(req.user.id, req.query) }));

export const askLeave = asyncHandler(async (req, res) => {
  await leave.askLeave(req.hospital.id, req.user.id, req.body || {});
  ok(res, { message: 'Leave asked for. An admin answers it.', work: await getMyWork(req.user) }, 201);
});

export const cancelMyLeave = asyncHandler(async (req, res) => {
  await leave.cancelLeave(req.user, idOf(req, 'leaveId'), { isOwn: true });
  ok(res, { message: 'Leave cancelled', work: await getMyWork(req.user) });
});

export const postNote = asyncHandler(async (req, res) => {
  await notes.addNote(req.user, req.body || {});
  ok(res, { message: 'Note saved', work: await getMyWork(req.user) }, 201);
});
export const putNote = asyncHandler(async (req, res) => {
  await notes.updateNote(req.user, idOf(req, 'noteId'), req.body || {});
  ok(res, { message: 'Note saved', work: await getMyWork(req.user) });
});
export const dropNote = asyncHandler(async (req, res) => {
  await notes.deleteNote(req.user, idOf(req, 'noteId'));
  ok(res, { message: 'Note deleted', work: await getMyWork(req.user) });
});
