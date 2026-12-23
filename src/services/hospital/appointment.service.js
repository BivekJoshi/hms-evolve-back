import { AppointmentStatus } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { appointmentSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill } from '../../utils/billMath.js';
import { newBookingCode } from '../../utils/bookingCode.js';
import { betweenDays, fromDateColumn, isDay, localDay, onDay, sayDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { moveDay } from '../../utils/payMath.js';
import { isId, readId, readMoment, readText, saidAnyway } from '../../utils/readBody.js';
import { findDoctor } from './doctor.service.js';
import { feeAfter, findFollowed, priceVisit } from './followUp.service.js';
import { notify } from './notice.service.js';
import { getPatient, searchPatients } from './patient.service.js';
import { assertAlive, assertNotBooked, settleBooking, settleMove } from './patientBooking.service.js';
import { freeSlots, markAway } from './slot.service.js';

/**
 * Appointments: booking, moving, and how each one ends. Arriving at the hospital
 * is checkIn.service.js.
 *
 * Every function takes the signed-in user and every query goes through
 * visibleTo(), which keeps hospitals apart and shows a doctor only their own.
 */

/** Where a visit's tests stand, in the lab or in radiology, without saying which: something to pay, being done, or all ready. */
function testProgress(orders) {
  const has = (...statuses) => orders.some((order) => statuses.includes(order.status));
  if (has('UNPAID')) return 'TO_PAY';
  if (has('WAITING', 'SAMPLED', 'TAKEN')) return 'IN_LAB';
  return has('DONE') ? 'READY' : null;
}

/** Whether the patient can still be checked in: booked, or late on the day somebody marked them as not having come. */
export const canStillCome = ({ status, startsAt }) => status === 'BOOKED' || (status === 'NO_SHOW' && localDay(startsAt) === localDay());

/** Neither paid nor checked in yet: whether it is a follow-up is worked out afresh each time. */
const isOpen = (appointment) => canStillCome(appointment) && !appointment.paidBill && !appointment.emergencyVisit;

/** What this visit costs, or did, and which one it follows: `earlier` while it is open, and then what was written down. */
function feeOf(row, earlier) {
  const { doctor, paidBill, emergencyVisit, follows } = row;
  const profile = doctor.doctorProfile ?? { consultationFee: 0 };
  const fullFee = Number(profile.consultationFee);
  if (emergencyVisit) return { consultationFee: Number(emergencyVisit.fee ?? fullFee), followUp: null };
  if (isOpen(row)) return feeAfter(profile, earlier);
  const followUp = follows && { ...follows, fullFee: null };
  if (paidBill) return { consultationFee: Number(paidBill.lines[0]?.unitPrice ?? fullFee), followUp };
  return { consultationFee: followUp ? 0 : fullFee, followUp };
}

/**
 * Everything the ticket shows, so no screen needs a second request for it. `earlier` is the
 * visit that an open one would follow; see show().
 */
export function toAppointment(row, earlier = null) {
  const { patient, doctor, paidBill, hospital, consultation, labOrders, imagingOrders, emergencyVisit, follows: _follows, ...appointment } = row;
  const { consultationFee, followUp } = feeOf(row, earlier);
  // Patients pay before they are seen: until then there is no check-in.
  // Only in an emergency do they pay afterwards.
  const canPay = canStillCome(appointment) || (Boolean(emergencyVisit) && ['CHECKED_IN', 'COMPLETED'].includes(appointment.status));
  const paymentDue = canPay && !paidBill && consultationFee > 0;
  return {
    ...appointment,
    consultationFee,
    followUp,
    paidBill: paidBill && { id: paidBill.id, billNo: paidBill.billNo, total: Number(paidBill.total) },
    paymentDue,
    amountDue: paymentDue
      ? calculateBill([{ kind: 'CONSULTATION', quantity: 1, unitPrice: consultationFee }], hospital.taxRules).total
      : 0,
    emergencyId: emergencyVisit?.id ?? null,
    visitStarted: Boolean(consultation),
    lab: testProgress(labOrders),
    imaging: testProgress(imagingOrders),
    followUpOn: consultation?.finishedAt ? fromDateColumn(consultation.followUpOn) : null,
    patient: { ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) },
    doctor: { id: doctor.id, name: doctor.name, specialty: doctor.doctorProfile?.specialty ?? null, room: doctor.doctorProfile?.room ?? null },
  };
}

/** Appointments as the pages show them: also what an open one costs now, and whether the doctor is away then. */
async function show(user, rows) {
  const earlier = await findFollowed(
    user.hospitalId,
    rows.map((row) => (isOpen(row) && row.doctor.doctorProfile ? { patientId: row.patient.id, doctorId: row.doctor.id, doctor: row.doctor.doctorProfile, startsAt: row.startsAt } : null)),
  );
  return markAway(rows.map((row, index) => toAppointment(row, earlier[index])));
}

/** The appointments this user may see or act on. */
export const visibleTo = (user) => ({ hospitalId: user.hospitalId, ...(user.role === 'DOCTOR' ? { doctorId: user.id } : {}) });

const STATUS_WORDS = {
  BOOKED: 'booked',
  CHECKED_IN: 'checked in',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  NO_SHOW: 'marked as a no-show',
};

/** Refused because of where the appointment already stands. */
export const wrongStatus = (appointment) =>
  ApiError.conflict(`This appointment is already ${STATUS_WORDS[appointment.status]}.`, { code: 'WRONG_STATUS' });

/** One appointment this user may see, by `{ id }` or `{ bookingCode }`. */
export async function findAppointment(user, by, message = 'Appointment not found') {
  const appointment = await prisma.appointment.findFirst({ where: { ...visibleTo(user), ...by }, select: appointmentSelect });
  if (!appointment) throw ApiError.notFound(message);
  const [shown] = await show(user, [appointment]);
  return shown;
}

/** How many visits of the last month are still open although their day is over: nobody said how they ended. */
const countLeftOpen = async (filter, today) => {
  const groups = await prisma.appointment.groupBy({ by: ['status'], where: { AND: [filter, { status: { in: ['BOOKED', 'CHECKED_IN'] }, startsAt: betweenDays(moveDay(today, -30), moveDay(today, -1)) }] }, _count: { _all: true } });
  return Object.fromEntries(groups.map((group) => [group.status, group._count._all]));
};

/**
 * Appointments by day (or from `day` to `toDay`), doctor, patient and status, with how many
 * there are in each status. People waiting on one day come in token order; a patient's history is
 * newest first. With today's, `leftOpen` counts those of earlier days that nobody has ended.
 */
export async function listAppointments(user, query) {
  const doctorId = Number(query.doctorId);
  const patientId = Number(query.patientId);
  const status = Object.hasOwn(AppointmentStatus, query.status ?? '') ? query.status : null;
  const mine = { AND: [visibleTo(user), isId(doctorId) ? { doctorId } : {}], patient: searchPatients(query), ...(isId(patientId) ? { patientId } : {}) };
  const isSpan = isDay(query.day) && isDay(query.toDay);
  const filter = { ...mine, ...(isDay(query.day) ? { startsAt: isSpan ? betweenDays(query.day, query.toDay) : onDay(query.day) } : {}) };
  const where = { ...filter, ...(status ? { status } : {}) };

  let order = [{ startsAt: 'asc' }];
  if (status === 'CHECKED_IN' && !isSpan) order = [{ tokenNo: 'asc' }, { checkedInAt: 'asc' }];
  else if (isId(patientId)) order = [{ startsAt: 'desc' }];

  const [page, groups, leftOpen] = await Promise.all([
    paginate(query, {
      count: () => prisma.appointment.count({ where }),
      find: (range) => prisma.appointment.findMany({ where, ...range, select: appointmentSelect, orderBy: [...order, { id: 'asc' }] }),
    }),
    prisma.appointment.groupBy({ by: ['status'], where: filter, _count: { _all: true } }),
    query.day === localDay() ? countLeftOpen(mine, query.day) : {},
  ]);
  return {
    ...page,
    rows: await show(user, page.rows),
    counts: Object.fromEntries(groups.map((group) => [group.status, group._count._all])),
    leftOpen,
  };
}

/** The time must be one the doctor offers. Says so if someone else has just taken it. */
async function readFreeSlot(doctor, body, options) {
  const startsAt = readMoment(body.startsAt, 'The appointment time');
  const slots = await freeSlots(doctor, localDay(startsAt), options);
  const slot = slots.find((free) => free.startsAt.getTime() === startsAt.getTime());
  if (!slot) throw slotTaken();
  return slot;
}

const slotTaken = () => ApiError.conflict('That time is no longer free. Choose another.', { code: 'SLOT_TAKEN' });

/**
 * Write to a doctor's timetable. The database has the last word when two people
 * take the same time at once (appointments_no_double_booking). Locking the
 * doctor first makes them queue: without it, they could each wait on the other
 * until PostgreSQL gave up on one with an error that explains nothing.
 */
async function writeToTimetable(doctorId, write) {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT user_id FROM doctor_profiles WHERE user_id = ${doctorId} FOR UPDATE`;
      return write(tx);
    });
  } catch (error) {
    if (error.message?.includes('appointments_no_double_booking')) throw slotTaken();
    throw error;
  }
}

/** Who and which doctor, checked to be in this hospital, as a new appointment's columns. */
export async function readBooking(user, body) {
  const patientId = readId(body.patientId, 'Choose a patient');
  const doctorId = readId(body.doctorId, 'Choose a doctor');
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const [doctor] = await Promise.all([findDoctor(user.hospitalId, doctorId), getPatient(user.hospitalId, patientId)]);

  return {
    doctor,
    columns: {
      hospitalId: user.hospitalId,
      patientId,
      doctorId,
      departmentId: doctor.department?.id ?? null,
      reason,
      bookingCode: newBookingCode(),
      bookedById: user.id,
    },
  };
}

export async function bookAppointment(user, body) {
  const { doctor, columns } = await readBooking(user, body);
  const slot = await readFreeSlot(doctor, body);
  const appointment = await writeToTimetable(doctor.id, async (tx) => {
    await assertNotBooked(tx, { ...columns, ...slot }, saidAnyway(body, 'ALREADY_BOOKED'));
    const created = await tx.appointment.create({ data: { ...columns, ...slot }, select: appointmentSelect });
    await settleBooking(tx, { id: created.id, ...columns });
    return created;
  });
  const [shown] = await show(user, [appointment]);
  return shown;
}

/**
 * Change an appointment only if it still has one of the `from` statuses, in one
 * statement, so two people acting at once can't both succeed.
 */
async function change(user, id, { from, data, still = {}, write = (update) => update(prisma) }) {
  const where = { id, ...visibleTo(user), status: { in: from }, ...still };
  const { count } = await write((db) => db.appointment.updateMany({ where, data }));
  const appointment = await findAppointment(user, { id });
  if (!count) throw from.includes(appointment.status) ? justChanged() : wrongStatus(appointment);
  return appointment;
}

/** Somebody else moved, paid or refunded it since it was read. */
export const justChanged = () => ApiError.conflict('This booking has just changed. Try again.', { code: 'CHANGED' });

/**
 * A visit that is paid, or checked in with nothing to pay, goes to another doctor only if
 * it costs the same there: a follow-up with one doctor is a first visit to the next.
 * Returns the visit it follows there, for `followsId`. Somebody who paid the full fee and
 * would pay less there is asked about first.
 */
export async function assertSameFee(user, { patient, paidBill, consultationFee }, doctor, { startsAt, body }) {
  const there = await priceVisit(user.hospitalId, { patientId: patient.id, doctor, startsAt });
  const paid = paidBill ? consultationFee : 0;
  if (paid === there.consultationFee) return there.followUp?.id ?? null;
  if (!paidBill) {
    throw ApiError.conflict(`${doctor.name} has a fee, and nothing was paid for this visit. Cancel it and give the patient a new token.`, { code: 'FEE_DIFFERS' });
  }
  if (paid !== there.followUp?.fullFee) {
    throw ApiError.conflict(`${doctor.name} has a different fee from the one paid. An accountant or admin has to give the payment back first, then the appointment can be moved.`, {
      code: 'FEE_DIFFERS',
    });
  }
  if (saidAnyway(body, 'FULL_FEE_PAID')) return null;
  const less = there.consultationFee > 0 ? `costs NPR ${there.consultationFee}` : 'is free';
  throw ApiError.conflict(`${patient.name} saw ${doctor.name} on ${sayDay(there.followUp.startsAt)}, so this visit ${less} there as a follow-up. They have paid NPR ${paid}, the full fee there.`, { code: 'FULL_FEE_PAID' });
}

const MOVABLE = ['BOOKED', 'NO_SHOW'];

/**
 * Move a booking to another free time, with the same doctor or another. The ticket's code
 * stays. One who didn't come can get another time too, and keeps what they have paid.
 */
export async function rescheduleAppointment(user, id, body) {
  const current = await findAppointment(user, { id });
  if (!MOVABLE.includes(current.status)) throw wrongStatus(current);

  const doctor = await findDoctor(user.hospitalId, body.doctorId ? readId(body.doctorId, 'Choose a doctor') : current.doctor.id);
  const slot = await readFreeSlot(doctor, body, { exceptId: id });
  const data = {
    ...slot,
    status: 'BOOKED',
    doctorId: doctor.id,
    ...(doctor.id === current.doctor.id ? {} : { departmentId: doctor.department?.id ?? null }),
    ...(current.paidBill && doctor.id !== current.doctor.id && { followsId: await assertSameFee(user, current, doctor, { startsAt: slot.startsAt, body }) }),
  };
  const write = (update) =>
    writeToTimetable(doctor.id, async (tx) => {
      const moved = await update(tx);
      if (doctor.id === current.doctor.id) await assertAlive(tx, current.patient.id);
      else if (moved.count) await settleMove(tx, { id, patientId: current.patient.id, doctorId: doctor.id });
      return moved;
    });
  // What it costs depends on the doctor and the day: not while somebody pays for it as it was.
  return change(user, id, { from: MOVABLE, data, still: { paidBillId: current.paidBill?.id ?? null }, write });
}

/** Refuse once the doctor has begun writing. Locking the appointment makes a doctor saving at this moment, and this, take turns. */
export async function assertNotStarted(tx, id) {
  await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${id} FOR UPDATE`;
  if (await tx.consultation.count({ where: { appointmentId: id, finishedAt: null } })) {
    throw ApiError.conflict('The doctor has started this visit and will finish it.', { code: 'VISIT_STARTED' });
  }
}

/** End an appointment from outside the visit. Once the doctor has begun writing, it ends when they finish it. */
async function endWithoutVisit(user, id, { from, data }) {
  const write = (update) =>
    prisma.$transaction(async (tx) => {
      await assertNotStarted(tx, id);
      return update(tx);
    });
  const { emergencyId } = await findAppointment(user, { id });
  if (emergencyId && (data.status === 'CANCELLED' || user.role !== 'DOCTOR')) {
    throw ApiError.conflict('This is an emergency visit. Say on its own page how it ended.', { code: 'EMERGENCY_VISIT', emergencyId });
  }
  return change(user, id, { from, data, write });
}

/** Tell those who can give the fee back that a paid visit won't happen. */
export const tellOfRefund = (user, patientName, { id, billNo }) =>
  notify(user, { roles: ['ACCOUNTANT', 'ADMIN'], text: `The visit of ${patientName} was cancelled. Bill ${billNo} was paid, so the fee may have to be given back.`, page: 'BILL', targetId: id });

/** The same for tests and scans that were paid for and won't be done. `what` is "laboratory tests" or "examinations". */
export const tellOfUndone = (user, patientName, { id, billNo }, what) =>
  notify(user, { roles: ['ACCOUNTANT', 'ADMIN'], text: `The ${what} of ${patientName} were cancelled. Bill ${billNo} was paid, so the money may have to be given back.`, page: 'BILL', targetId: id });

export async function cancelAppointment(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const cancelled = await endWithoutVisit(user, id, { from: ['BOOKED', 'CHECKED_IN'], data: { status: 'CANCELLED', cancelReason } });
  if (cancelled.paidBill) await tellOfRefund(user, cancelled.patient.name, cancelled.paidBill);
  return cancelled;
}

/** Seen, for a visit whose notes are not kept here. A doctor who writes them finishes the consultation instead. */
export const completeAppointment = (user, id) =>
  endWithoutVisit(user, id, { from: ['CHECKED_IN'], data: { status: 'COMPLETED' } });

/** The patient didn't come. Only once their time has started. */
export async function markNoShow(user, id) {
  const appointment = await findAppointment(user, { id });
  if (appointment.status === 'BOOKED' && appointment.startsAt > new Date()) {
    throw ApiError.conflict("This appointment hasn't started yet.", { code: 'TOO_EARLY' });
  }
  return change(user, id, { from: ['BOOKED'], data: { status: 'NO_SHOW' } });
}
