import prisma from '../../lib/prisma.js';
import { appointmentSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { newBoardCode } from '../../utils/bookingCode.js';
import { localDay, toDateColumn } from '../../utils/localTime.js';
import { readId } from '../../utils/readBody.js';
import { findAppointment, toAppointment, visibleTo, wrongStatus } from './appointment.service.js';
import { findDoctor } from './doctor.service.js';

/**
 * The queue at each doctor's door: calling a token, and the waiting-room screen.
 * The screen is open to anyone with its address, so getBoard() sends token numbers
 * and where to go, and nothing about who holds a token.
 */

const NEXT_SHOWN = 5;

/** Call a patient who is waiting, or call them again. */
export async function callPatient(user, id) {
  const { count } = await prisma.appointment.updateMany({
    where: { id, ...visibleTo(user), status: 'CHECKED_IN', tokenDay: toDateColumn(localDay()) },
    data: { calledAt: new Date() },
  });
  const appointment = await findAppointment(user, { id });
  if (count) return appointment;
  if (appointment.status !== 'CHECKED_IN') throw wrongStatus(appointment);
  throw ApiError.conflict('This patient checked in on another day.', { code: 'OTHER_DAY' });
}

/** Call the next token nobody has called yet today, to one doctor. A doctor calls their own. */
export async function callNext(user, body) {
  const doctorId = user.role === 'DOCTOR' ? user.id : readId(body.doctorId, 'Choose a doctor');
  const doctor = await findDoctor(user.hospitalId, doctorId);
  const appointment = await prisma.$transaction(async (tx) => {
    // The doctor and the desk may both press it: the second one calls the token after.
    await tx.$queryRaw`SELECT user_id FROM doctor_profiles WHERE user_id = ${doctorId} FOR UPDATE`;
    const next = await tx.appointment.findFirst({
      where: { hospitalId: user.hospitalId, doctorId, status: 'CHECKED_IN', tokenDay: toDateColumn(localDay()), calledAt: null, patient: { diedAt: null } },
      select: { id: true },
      orderBy: { tokenNo: 'asc' },
    });
    return next && tx.appointment.update({ where: { id: next.id }, data: { calledAt: new Date() }, select: appointmentSelect });
  });
  if (!appointment) throw ApiError.conflict(`Nobody else is waiting for ${doctor.name}.`, { code: 'QUEUE_EMPTY' });
  return toAppointment(appointment);
}

/** The screen's code, and the room each doctor calls patients to. */
export async function getWaitingRoom(user) {
  const [{ boardCode }, doctors] = await Promise.all([
    prisma.hospital.findUnique({ where: { id: user.hospitalId }, select: { boardCode: true } }),
    prisma.user.findMany({
      where: { hospitalId: user.hospitalId, role: 'DOCTOR', isActive: true },
      select: { id: true, name: true, doctorProfile: { select: { room: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
  ]);
  return { code: boardCode, doctors: doctors.map(({ doctorProfile, ...doctor }) => ({ ...doctor, room: doctorProfile?.room ?? null })) };
}

/** Turn the screen on, or give it a new address: the old one stops working. Off when `isOn` is false. */
export async function setBoard(user, isOn) {
  await prisma.hospital.update({ where: { id: user.hospitalId }, data: { boardCode: isOn ? newBoardCode() : null } });
  return getWaitingRoom(user);
}

/**
 * What the waiting-room screen shows: for each doctor with someone waiting, the
 * token called last and the ones after it. Never a name, a reason or a department.
 */
export async function getBoard(code) {
  const hospital = await prisma.hospital.findFirst({ where: { boardCode: String(code), status: 'ACTIVE' }, select: { id: true, name: true } });
  if (!hospital) throw ApiError.notFound('This screen has been turned off, or its address has changed.');
  const waiting = await prisma.appointment.findMany({
    where: { hospitalId: hospital.id, status: 'CHECKED_IN', tokenDay: toDateColumn(localDay()), patient: { diedAt: null } },
    select: { tokenNo: true, calledAt: true, doctorId: true, doctor: { select: { name: true, doctorProfile: { select: { room: true } } } } },
    orderBy: { tokenNo: 'asc' },
  });

  const rooms = new Map();
  for (const { tokenNo, calledAt, doctorId, doctor } of waiting) {
    // Without a room, the doctor's name says where to go: it is on every ticket.
    const room = rooms.get(doctorId) ?? { id: doctorId, room: doctor.doctorProfile?.room ?? doctor.name, token: null, calledAt: null, next: [] };
    if (!calledAt) room.next.push(tokenNo);
    else if (!room.calledAt || calledAt > room.calledAt) Object.assign(room, { token: tokenNo, calledAt });
    rooms.set(doctorId, room);
  }
  return {
    hospital: hospital.name,
    rooms: [...rooms.values()]
      .map((room) => ({ ...room, next: room.next.slice(0, NEXT_SHOWN), more: Math.max(0, room.next.length - NEXT_SHOWN) }))
      .sort((a, b) => a.room.localeCompare(b.room, 'en', { numeric: true }) || a.id - b.id),
  };
}
