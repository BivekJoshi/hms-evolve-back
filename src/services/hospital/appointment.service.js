import { AppointmentStatus } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { appointmentSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill } from '../../utils/billMath.js';
import { newBookingCode } from '../../utils/bookingCode.js';
import { betweenDays, fromDateColumn, isDay, localDay, onDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { moveDay } from '../../utils/payMath.js';
import { isId, readId, readMoment, readText, saidAnyway } from '../../utils/readBody.js';
import { findDoctor } from './doctor.service.js';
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

/** Everything the ticket shows, so no screen needs a second request for it. */
export function toAppointment({ patient, doctor, paidBill, hospital, consultation, labOrders, imagingOrders, ...appointment }) {
  const consultationFee = Number(doctor.doctorProfile?.consultationFee ?? 0);
  // Patients pay before they are seen: until then there is no check-in.
  const paymentDue = canStillCome(appointment) && !paidBill && consultationFee > 0;
  return {
    ...appointment,
    consultationFee,
    paidBill: paidBill && { ...paidBill, total: Number(paidBill.total) },
    paymentDue,
    amountDue: paymentDue
      ? calculateBill([{ kind: 'CONSULTATION', quantity: 1, unitPrice: consultationFee }], hospital.taxRules).total
      : 0,
    visitStarted: Boolean(consultation),
    lab: testProgress(labOrders),
    imaging: testProgress(imagingOrders),
    followUpOn: consultation?.finishedAt ? fromDateColumn(consultation.followUpOn) : null,
    patient: { ...patient, dateOfBirth: fromDateColumn(patient.dateOfBirth) },
    doctor: { id: doctor.id, name: doctor.name, specialty: doctor.doctorProfile?.specialty ?? null, room: doctor.doctorProfile?.room ?? null },
  };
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
  const [shown] = await markAway([toAppointment(appointment)]);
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
    rows: await markAway(page.rows.map(toAppointment)),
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
  return toAppointment(appointment);
}

/**
 * Change an appointment only if it still has one of the `from` statuses, in one
 * statement, so two people acting at once can't both succeed.
 */
async function change(user, id, { from, data, write = (update) => update(prisma) }) {
  const where = { id, ...visibleTo(user), status: { in: from } };
  const { count } = await write((db) => db.appointment.updateMany({ where, data }));
  const appointment = await findAppointment(user, { id });
  if (!count) throw wrongStatus(appointment);
  return appointment;
}

/** A paid visit can move to another doctor only if it costs the same. */
export async function assertSameFee(billId, doctor) {
  const paid = await prisma.billLine.findFirst({ where: { billId, kind: 'CONSULTATION' }, select: { unitPrice: true } });
  if (Number(paid?.unitPrice) !== doctor.consultationFee) {
    throw ApiError.conflict(`${doctor.name} has a different fee from the one paid. An accountant or admin has to give the payment back first, then the appointment can be moved.`, {
      code: 'FEE_DIFFERS',
    });
  }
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
  if (current.paidBill && doctor.id !== current.doctor.id) await assertSameFee(current.paidBill.id, doctor);
  const slot = await readFreeSlot(doctor, body, { exceptId: id });
  const data = {
    ...slot,
    status: 'BOOKED',
    doctorId: doctor.id,
    ...(doctor.id === current.doctor.id ? {} : { departmentId: doctor.department?.id ?? null }),
  };
  const write = (update) =>
    writeToTimetable(doctor.id, async (tx) => {
      const moved = await update(tx);
      if (doctor.id === current.doctor.id) await assertAlive(tx, current.patient.id);
      else if (moved.count) await settleMove(tx, { id, patientId: current.patient.id, doctorId: doctor.id });
      return moved;
    });
  return change(user, id, { from: MOVABLE, data, write });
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
  await findAppointment(user, { id });
  return change(user, id, { from, data, write });
}

/** Tell those who can give the fee back that a paid visit won't happen. */
export const tellOfRefund = (user, patientName, { id, billNo }) =>
  notify(user, { roles: ['ACCOUNTANT', 'ADMIN'], text: `The visit of ${patientName} was cancelled. Bill ${billNo} was paid, so the fee may have to be given back.`, page: 'BILL', targetId: id });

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
