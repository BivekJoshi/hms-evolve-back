import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toPaisa, toRupees } from '../../utils/billMath.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { countDays, leaveDaysWithin, workOutPay } from '../../utils/payMath.js';
import { readMethod } from '../../utils/paymentMethod.js';
import { readDay, readId, readText } from '../../utils/readBody.js';
import { workedDuring } from './attendance.service.js';
import { freeShares, settleShares, shareDue } from './doctorShare.service.js';
import { readPayLines } from './employment.service.js';
import { assertBooksOpen, closedThrough } from './ledger.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { notify } from './notice.service.js';

/**
 * Everyone's pay for a month. A run is worked out again from the salaries, leave and
 * attendance as long as it is a draft; once finished its payslips don't change, and a
 * mistake is put right with a line on the next one.
 */

/** A month, whichever calendar: Nepali months have 29 to 32 days. */
const [SHORTEST, LONGEST] = [28, 32];

const name = { select: { name: true } };
const MONEY = ['rate', 'gross', 'deductions', 'net', 'employer'];
const slipSelect = {
  id: true, userId: true, jobTitle: true, basis: true, rate: true, periodDays: true, employedDays: true, unpaidDays: true, daysWorked: true, hoursWorked: true, openEntries: true,
  lines: true, extras: true, gross: true, deductions: true, net: true, employer: true,
  user: { select: { name: true, isActive: true, employment: { select: { staffNo: true, panNo: true, bankName: true, bankAccount: true, department: name } } } },
  payments: { where: { cancelledAt: null }, select: { id: true, method: true, reference: true, paidOn: true, createdBy: name } },
};
const runSelect = {
  id: true, runNo: true, fromDay: true, toDay: true, status: true, createdAt: true, finishedAt: true, cancelledAt: true, cancelReason: true,
  createdBy: name, finishedBy: name, cancelledBy: name,
};

function toSlip({ user, payments: [payment], ...slip }) {
  const { department, ...job } = user.employment ?? {};
  return {
    ...slip,
    ...Object.fromEntries([...MONEY, 'unpaidDays', 'hoursWorked'].map((field) => [field, Number(slip[field])])),
    person: { name: user.name, isActive: user.isActive, ...job, department: department?.name ?? null },
    payment: payment ? { ...payment, paidOn: fromDateColumn(payment.paidOn), createdBy: payment.createdBy.name } : null,
  };
}

const toRun = ({ createdBy, finishedBy, cancelledBy, ...run }) => ({
  ...run, fromDay: fromDateColumn(run.fromDay), toDay: fromDateColumn(run.toDay), createdBy: createdBy.name, finishedBy: finishedBy?.name ?? null, cancelledBy: cancelledBy?.name ?? null,
});

const sumOf = (slips, field) => toRupees(slips.reduce((sum, slip) => sum + toPaisa(slip[field]), 0));
const totalsOf = (slips) => ({ people: slips.length, net: sumOf(slips, 'net'), gross: sumOf(slips, 'gross'), deductions: sumOf(slips, 'deductions'), employer: sumOf(slips, 'employer'), unpaid: sumOf(slips.filter((slip) => !slip.payments.length), 'net') });

export async function listPayrolls(hospitalId, query) {
  const where = { hospitalId };
  const page = await paginate(query, {
    count: () => prisma.payrollRun.count({ where }),
    find: (range) => prisma.payrollRun.findMany({ where, ...range, select: { ...runSelect, payslips: { select: { net: true, gross: true, deductions: true, employer: true, payments: { where: { cancelledAt: null }, select: { id: true } } } } }, orderBy: { runNo: 'desc' } }),
  });
  return { ...page, rows: page.rows.map(({ payslips, ...run }) => ({ ...toRun(run), totals: totalsOf(payslips) })) };
}

// -----------------------------------------------------------------------------
// Working it out
// -----------------------------------------------------------------------------

/** People employed in the period, with the salary they had at its end (or on their last day). And those in `alsoIds`: who has left may still get a share of fees that were paid later. */
async function employedDuring(db, hospitalId, from, to, alsoIds = []) {
  const people = await db.employment.findMany({
    where: { hospitalId, OR: [{ joinedOn: { lte: toDateColumn(to) }, OR: [{ leftOn: null }, { leftOn: { gte: toDateColumn(from) } }] }, { userId: { in: alsoIds } }] },
    select: { userId: true, jobTitle: true, joinedOn: true, leftOn: true, user: name, salaries: { select: { effectiveFrom: true, basis: true, amount: true, lines: true }, orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }] } },
    orderBy: { userId: 'asc' },
  });
  return people.map(({ salaries, user, ...person }) => {
    const [joinedOn, leftOn] = [fromDateColumn(person.joinedOn), fromDateColumn(person.leftOn)];
    const lastDay = leftOn && leftOn < to ? leftOn : to;
    const salary = salaries.find((item) => fromDateColumn(item.effectiveFrom) <= lastDay);
    return { userId: person.userId, name: user.name, jobTitle: person.jobTitle, firstDay: joinedOn > from ? joinedOn : from, lastDay, salary: salary && { ...salary, amount: Number(salary.amount) } };
  });
}

/** People who already have a payslip for some of these days, so that nobody is paid twice. */
async function paidElsewhere(db, hospitalId, run) {
  const slips = await db.payslip.findMany({
    where: { run: { hospitalId, status: { not: 'CANCELLED' }, fromDay: { lte: toDateColumn(run.to) }, toDay: { gte: toDateColumn(run.from) }, ...(run.id ? { id: { not: run.id } } : {}) } },
    select: { userId: true },
  });
  return new Set(slips.map((slip) => slip.userId));
}

/** Write a draft's payslips as everything stands now, keeping what was added by hand: `{ slips, shares }`, with the lines behind the shares. Call it with the hospital locked. */
async function workOut(tx, hospitalId, run) {
  const due = await shareDue(tx, hospitalId, run.to);
  const withShare = [...due.keys()].filter((userId) => due.get(userId).total > 0);
  const [people, elsewhere, earlier] = await Promise.all([
    employedDuring(tx, hospitalId, run.from, run.to, withShare),
    paidElsewhere(tx, hospitalId, run),
    tx.payslip.findMany({ where: { runId: run.id }, select: { userId: true, extras: true } }),
  ]);
  const payable = people.filter((person) => (person.salary || withShare.includes(person.userId)) && !elsewhere.has(person.userId));
  const userIds = payable.map((person) => person.userId);
  const [worked, unpaid] = await Promise.all([
    workedDuring(tx, userIds, run.from, run.to),
    tx.leave.findMany({
      where: { userId: { in: userIds }, status: 'APPROVED', leaveType: { isPaid: false }, fromDay: { lte: toDateColumn(run.to) }, toDay: { gte: toDateColumn(run.from) } },
      select: { userId: true, fromDay: true, toDay: true, isHalfDay: true },
    }),
  ]);
  const periodDays = countDays(run.from, run.to);

  const data = payable.map(({ userId, jobTitle, salary, firstDay, lastDay }) => {
    const facts = {
      periodDays,
      employedDays: countDays(firstDay, lastDay),
      unpaidDays: unpaid
        .filter((leave) => leave.userId === userId)
        .reduce((sum, leave) => sum + leaveDaysWithin({ ...leave, fromDay: fromDateColumn(leave.fromDay), toDay: fromDateColumn(leave.toDay) }, firstDay, lastDay), 0),
      ...worked.get(userId),
    };
    const extras = earlier.find((slip) => slip.userId === userId)?.extras ?? [];
    const feeShare = Math.max(0, due.get(userId)?.total ?? 0);
    return { runId: run.id, userId, jobTitle, basis: salary?.basis ?? 'MONTHLY', rate: salary?.amount ?? 0, ...facts, extras, ...workOutPay({ salary, ...facts, extras, feeShare }) };
  });
  // A payslip keeps its id: someone may have the page open.
  await tx.payslip.deleteMany({ where: { runId: run.id, userId: { notIn: userIds } } });
  for (const slip of data) await tx.payslip.upsert({ where: { runId_userId: { runId: run.id, userId: slip.userId } }, update: slip, create: slip });
  return { slips: data, shares: userIds.filter((userId) => withShare.includes(userId)).flatMap((userId) => due.get(userId).lines) };
}

const lockHospital = (tx, hospitalId) => tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;

/** Locks the hospital's payroll and reads the run as it is now. */
async function lockRun(tx, hospitalId, id) {
  await lockHospital(tx, hospitalId);
  const run = await tx.payrollRun.findFirst({ where: { id, hospitalId }, select: { id: true, status: true, fromDay: true, toDay: true } });
  if (!run) throw ApiError.notFound('Payroll not found');
  return { id: run.id, status: run.status, from: fromDateColumn(run.fromDay), to: fromDateColumn(run.toDay) };
}

function assertDraft({ status }) {
  if (status !== 'DRAFT') throw ApiError.conflict(status === 'FINAL' ? 'This payroll is finished. Put a mistake right with a line on the next one.' : 'This payroll was cancelled.', { code: 'WRONG_STATUS' });
}

export async function getPayroll(hospitalId, id) {
  const run = await prisma.payrollRun.findFirst({ where: { id, hospitalId }, select: { ...runSelect, payslips: { select: slipSelect, orderBy: [{ user: { name: 'asc' } }, { id: 'asc' }] }, hospital: { select: letterheadSelect } } });
  if (!run) throw ApiError.notFound('Payroll not found');
  const { payslips, hospital, ...rest } = run;
  const shown = toRun(rest);
  let [leftOut, shareWaits] = [[], []];
  if (run.status === 'DRAFT') {
    const period = { id, from: shown.fromDay, to: shown.toDay };
    const due = await shareDue(prisma, hospitalId, period.to);
    const [people, elsewhere] = await Promise.all([employedDuring(prisma, hospitalId, period.from, period.to, [...due.keys()]), paidElsewhere(prisma, hospitalId, period)]);
    const isIn = new Set(payslips.map((slip) => slip.userId));
    // Somebody who left before these days is only here for their share.
    const wereHere = people.filter((person) => person.firstDay <= person.lastDay);
    leftOut = wereHere.filter((person) => !isIn.has(person.userId) && (!person.salary || elsewhere.has(person.userId))).map(({ userId, name: personName }) => ({ id: userId, name: personName, why: elsewhere.has(userId) ? 'PAID_ELSEWHERE' : 'NO_SALARY' }));
    // Below zero after refunds, or for the next payroll they are in.
    shareWaits = people.filter(({ userId }) => due.get(userId)?.total < 0 || (due.get(userId)?.total > 0 && elsewhere.has(userId))).map(({ userId, name: personName }) => ({ id: userId, name: personName, amount: due.get(userId).total }));
  }
  return { ...shown, hospital: toLetterhead(hospital), totals: totalsOf(payslips), payslips: payslips.map(toSlip), leftOut, shareWaits };
}

export async function createPayroll(user, body) {
  const { hospitalId } = user;
  const from = readDay(body.fromDay, 'The first day');
  const to = readDay(body.toDay, 'The last day');
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const days = to < from ? 0 : countDays(from, to);
  if (days < SHORTEST || days > LONGEST) throw ApiError.badRequest(`A payroll is for one month: ${SHORTEST} to ${LONGEST} days`);
  if (from > localDay()) throw ApiError.badRequest('This month has not begun yet');

  const id = await prisma.$transaction(async (tx) => {
    await lockHospital(tx, hospitalId);
    const same = await tx.payrollRun.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { id: true } });
    if (same) return same.id;
    const { lastPayrollNo } = await tx.hospital.update({ where: { id: hospitalId }, data: { lastPayrollNo: { increment: 1 } }, select: { lastPayrollNo: true } });
    const run = await tx.payrollRun.create({ data: { hospitalId, runNo: lastPayrollNo, fromDay: toDateColumn(from), toDay: toDateColumn(to), requestKey, createdById: user.id }, select: { id: true } });
    const { slips } = await workOut(tx, hospitalId, { id: run.id, from, to });
    if (!slips.length) throw ApiError.conflict('Nobody is left to pay for these days. Set salaries or shares of the fees on the staff pages first, or look at the payrolls you already have.', { code: 'NOBODY_TO_PAY' });
    return run.id;
  }, { timeout: 20_000 });
  return getPayroll(hospitalId, id);
}

/** Work a draft out again, after a salary, leave, attendance or a share of the fees was put right. */
export async function refreshPayroll(hospitalId, id) {
  await prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, hospitalId, id);
    assertDraft(run);
    await workOut(tx, hospitalId, run);
  }, { timeout: 20_000 });
  return getPayroll(hospitalId, id);
}

/** Lines for this month only: a bonus, an advance to take back, tax worked out by hand. */
export async function setExtras(hospitalId, id, staffId, body) {
  const extras = readPayLines(body.extras, { allowPercent: false });
  await prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, hospitalId, id);
    assertDraft(run);
    const { count } = await tx.payslip.updateMany({ where: { runId: id, userId: staffId }, data: { extras } });
    if (!count) throw ApiError.notFound('This person has no payslip here');
    await workOut(tx, hospitalId, run);
  }, { timeout: 20_000 });
  return getPayroll(hospitalId, id);
}

/** Settle the payslips. If anything behind them changed since they were last seen, they are shown again first. */
export async function finishPayroll(user, id) {
  const { hospitalId } = user;
  const summary = (slips) => JSON.stringify(slips.map((slip) => [slip.userId, Number(slip.gross), Number(slip.deductions), Number(slip.employer)]).sort((a, b) => a[0] - b[0]));
  const hasChanged = await prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, hospitalId, id);
    if (run.status === 'FINAL') return false; // pressed twice
    assertDraft(run);
    const seen = summary(await tx.payslip.findMany({ where: { runId: id }, select: { userId: true, gross: true, deductions: true, employer: true } }));
    const { slips, shares } = await workOut(tx, hospitalId, run);
    if (summary(slips) !== seen) return true; // and keep the new figures
    const negative = slips.find((slip) => slip.net < 0);
    if (negative) {
      const person = await tx.user.findUnique({ where: { id: negative.userId }, select: { name: true } });
      throw ApiError.conflict(`${person.name} would be paid less than nothing. Lower the deductions, or take the rest next month.`, { code: 'BELOW_ZERO' });
    }
    await settleShares(tx, hospitalId, id, shares);
    // It counts in the books for the month it pays, unless that is closed or not over yet.
    const today = localDay();
    const closed = await closedThrough(tx, hospitalId);
    const bookedOn = run.to > today || (closed && run.to <= closed) ? today : run.to;
    await tx.payrollRun.update({ where: { id }, data: { status: 'FINAL', finishedAt: new Date(), finishedById: user.id, bookedOn: toDateColumn(bookedOn) } });
    return false;
  }, { timeout: 20_000 });
  if (hasChanged) throw ApiError.conflict('A salary, leave, attendance or a share of the fees changed in the meantime. Look at the new figures, then finish.', { code: 'TOTAL_CHANGED' });
  return getPayroll(hospitalId, id);
}

/** Throw a payroll away. Once someone was paid from it, it stays. */
export async function cancelPayroll(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, user.hospitalId, id);
    if (run.status === 'CANCELLED') throw ApiError.conflict('This payroll was already cancelled.', { code: 'WRONG_STATUS' });
    if (await tx.salaryPayment.count({ where: { payslip: { runId: id }, cancelledAt: null } })) {
      throw ApiError.conflict('Someone was already paid from this payroll. Put a mistake right with a line on the next one.', { code: 'ALREADY_PAID' });
    }
    await tx.payrollRun.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: user.id, cancelReason } });
    await freeShares(tx, id);
  });
  return getPayroll(user.hospitalId, id);
}

// -----------------------------------------------------------------------------
// Paying
// -----------------------------------------------------------------------------

/** Write down that these people were paid, each in full. Those paid already are left alone. */
export async function paySalaries(user, id, body) {
  const { hospitalId } = user;
  if (!Array.isArray(body.payslipIds) || !body.payslipIds.length) throw ApiError.badRequest('Choose who was paid');
  const payslipIds = [...new Set(body.payslipIds)].map((slipId) => readId(slipId, 'Choose who was paid'));
  const paidOn = readDay(body.paidOn ?? localDay(), 'The date');
  if (paidOn > localDay()) throw ApiError.badRequest("The date can't be in the future");
  const payment = { hospitalId, method: readMethod(body.method), reference: readText(body, 'reference', 'Reference', { maxLength: 100 }), paidOn: toDateColumn(paidOn), createdById: user.id };
  const paidTo = await prisma.$transaction(async (tx) => {
    const run = await lockRun(tx, hospitalId, id);
    if (run.status !== 'FINAL') throw ApiError.conflict(run.status === 'DRAFT' ? 'Finish the payroll first.' : 'This payroll was cancelled.', { code: 'WRONG_STATUS' });
    await assertBooksOpen(tx, hospitalId, paidOn);
    if ((await tx.payslip.count({ where: { runId: id, id: { in: payslipIds } } })) !== payslipIds.length) throw ApiError.notFound('A payslip was not found in this payroll');
    const slips = await tx.payslip.findMany({ where: { id: { in: payslipIds }, net: { gt: 0 }, payments: { none: { cancelledAt: null } } }, select: { id: true, net: true, userId: true } });
    await tx.salaryPayment.createMany({ data: slips.map((slip) => ({ ...payment, payslipId: slip.id, amount: slip.net })) });
    return slips.map((slip) => slip.userId);
  });
  if (paidTo.length) await notify(user, { to: paidTo, text: 'Your salary was paid', page: 'MY_WORK' });
  return getPayroll(hospitalId, id);
}

/** Written down by mistake, or the bank sent it back. */
export async function cancelSalaryPayment(user, id, paymentId, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const { count } = await prisma.salaryPayment.updateMany({
    where: { id: paymentId, hospitalId: user.hospitalId, payslip: { runId: id }, cancelledAt: null },
    data: { cancelledAt: new Date(), cancelledById: user.id, cancelReason },
  });
  if (!count) throw ApiError.notFound('This payment was not found, or is already cancelled');
  return getPayroll(user.hospitalId, id);
}

/** A person's own payslips, from finished payrolls, newest first. */
export async function ownPayslips(userId) {
  const slips = await prisma.payslip.findMany({
    where: { userId, run: { status: 'FINAL' } },
    select: { ...slipSelect, run: { select: { id: true, fromDay: true, toDay: true, runNo: true, hospital: { select: letterheadSelect } } } },
    orderBy: { run: { fromDay: 'desc' } },
    take: 24,
  });
  return slips.map(({ run, ...slip }) => ({ ...toSlip(slip), runId: run.id, runNo: run.runNo, fromDay: fromDateColumn(run.fromDay), toDay: fromDateColumn(run.toDay), hospital: toLetterhead(run.hospital) }));
}
