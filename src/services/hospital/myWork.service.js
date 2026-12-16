import { atMinute, localDay } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import prisma from '../../lib/prisma.js';
import { workedDuring } from './attendance.service.js';
import { leaveBalances, listLeave } from './leave.service.js';
import { ownPayslips } from './payroll.service.js';
import { listNotes } from './personalNote.service.js';
import { readShifts } from './roster.service.js';
import { getClock } from './workDay.service.js';

const SHIFT_DAYS = 14;

/** What everyone can see about their own work, whatever their role. */
export async function getMyWork(user) {
  const today = localDay();
  const [clock, shifts, worked, balances, leave, payslips, notes] = await Promise.all([
    getClock(user),
    readShifts({ userId: user.id, endsAt: { gt: new Date() }, startsAt: { lt: atMinute(moveDay(today, SHIFT_DAYS), 0) } }),
    workedDuring(prisma, [user.id], `${today.slice(0, 7)}-01`, today),
    leaveBalances(user.hospitalId, user.id),
    listLeave(user.hospitalId, { pageSize: 20 }, user.id),
    ownPayslips(user.id),
    listNotes(user),
  ]);
  return { clock, month: worked.get(user.id), shifts, balances, leave: leave.rows, payslips, notes };
}
