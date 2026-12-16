import prisma from '../../lib/prisma.js';
import { doctorSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { toMinutes, toTime } from '../../utils/localTime.js';
import { isId, readId, readMoment, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';

/**
 * Doctors: the active accounts with the DOCTOR role, what patients are told
 * about them, and when they see patients. Role, password and access are staff.service.js.
 */

const MAX_HOURS_PER_WEEK = 28; // four stretches a day

export function toDoctor({ doctorProfile, ...doctor }) {
  const { hours, ...profile } = doctorProfile;
  return {
    ...doctor,
    ...profile,
    consultationFee: Number(profile.consultationFee),
    hours: hours.map((row) => ({ weekday: row.weekday, start: toTime(row.startMinute), end: toTime(row.endMinute) })),
  };
}

const isDoctorOf = (hospitalId) => ({ hospitalId, role: 'DOCTOR', isActive: true });

export async function listDoctors(hospitalId, query) {
  const departmentId = Number(query.departmentId);
  const doctors = await prisma.user.findMany({
    where: { ...isDoctorOf(hospitalId), ...(isId(departmentId) ? { doctorProfile: { departmentId } } : {}) },
    select: doctorSelect,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return doctors.map(toDoctor);
}

export async function findDoctor(hospitalId, doctorId, select = doctorSelect) {
  const doctor = await prisma.user.findFirst({ where: { id: doctorId, ...isDoctorOf(hospitalId) }, select });
  if (!doctor) throw ApiError.notFound('Doctor not found');
  return toDoctor(doctor);
}

/** Which kind of leave it is stays between the person and the admin: the desk sees only that they are away. */
const toTimeOff = ({ leaveId, reason, ...timeOff }) => ({ ...timeOff, isLeave: leaveId !== null, reason: leaveId === null ? reason : null });

/** A doctor's own page: how to reach them too, and the time off that isn't over yet. */
export async function getDoctor(hospitalId, doctorId) {
  const [doctor, timeOff] = await Promise.all([
    findDoctor(hospitalId, doctorId, { ...doctorSelect, phone: true }),
    prisma.doctorTimeOff.findMany({
      where: { doctorId, endsAt: { gt: new Date() } },
      select: { id: true, startsAt: true, endsAt: true, reason: true, leaveId: true },
      orderBy: { startsAt: 'asc' },
    }),
  ]);
  return { ...doctor, timeOff: timeOff.map(toTimeOff) };
}

/** `[{ weekday, start: "09:00", end: "13:00" }]` as rows, refusing stretches that overlap. */
function readHours(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_HOURS_PER_WEEK) throw ApiError.badRequest('Send the weekly hours as a list');
  const hours = raw
    .map((item) => {
      const weekday = readWholeNumber(item?.weekday, 'Weekday', { min: 0, max: 6 });
      const startMinute = toMinutes(item.start);
      const endMinute = toMinutes(item.end);
      if (startMinute === null || endMinute === null) throw ApiError.badRequest('Enter working hours as times, like 09:00');
      if (endMinute <= startMinute) throw ApiError.badRequest('Working hours must end after they start');
      return { weekday, startMinute, endMinute };
    })
    .sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute);

  const overlaps = hours.some((row, i) => i > 0 && row.weekday === hours[i - 1].weekday && row.startMinute < hours[i - 1].endMinute);
  if (overlaps) throw ApiError.badRequest('Two stretches of working hours on the same day overlap');
  return hours;
}

/** Null for none. One that was turned off stays allowed, for a doctor already in it. */
async function readDepartment(hospitalId, raw) {
  if (!raw) return null;
  const id = readId(raw, 'Choose a department');
  if (!(await prisma.department.findFirst({ where: { id, hospitalId }, select: { id: true } }))) throw ApiError.badRequest('Choose a department');
  return id;
}

/**
 * Fields left out stay as they are, so that two people changing different things
 * don't undo each other. The weekly hours are always the whole week. Appointments
 * already booked stay as they are.
 */
export async function updateDoctor(hospitalId, doctorId, body) {
  await findDoctor(hospitalId, doctorId);
  const has = (field) => body[field] !== undefined;

  const account = {
    ...(has('name') && { name: readText(body, 'name', 'Full name', { maxLength: 255, required: true }) }),
    ...(has('phone') && { phone: readText(body, 'phone', 'Phone number', { maxLength: 50 }) }),
  };
  const profile = {
    ...(has('departmentId') && { departmentId: await readDepartment(hospitalId, body.departmentId) }),
    ...(has('specialty') && { specialty: readText(body, 'specialty', 'Specialty', { maxLength: 120 }) }),
    ...(has('qualification') && { qualification: readText(body, 'qualification', 'Qualification', { maxLength: 200 }) }),
    ...(has('registrationNo') && { registrationNo: readText(body, 'registrationNo', 'Council registration number', { maxLength: 60 }) }),
    ...(has('room') && { room: readText(body, 'room', 'Room', { maxLength: 40 }) }),
    ...(has('slotMinutes') && { slotMinutes: readWholeNumber(body.slotMinutes, 'Minutes per appointment', { min: 5, max: 240 }) }),
    ...(has('consultationFee') && { consultationFee: readPrice(body.consultationFee, 'Consultation fee') }),
  };
  const hours = has('hours') ? readHours(body.hours) : null;

  await prisma.$transaction([
    prisma.user.update({ where: { id: doctorId }, data: { ...account, doctorProfile: { update: profile } } }),
    ...(hours
      ? [
          prisma.doctorHours.deleteMany({ where: { doctorId } }),
          prisma.doctorHours.createMany({ data: hours.map((row) => ({ ...row, doctorId })) }),
        ]
      : []),
  ]);
  return getDoctor(hospitalId, doctorId);
}

/**
 * Block out time a doctor is away. Bookings already in it are not touched; their
 * number comes back so someone can call those patients.
 */
export async function addTimeOff(hospitalId, doctorId, body) {
  await findDoctor(hospitalId, doctorId);
  const startsAt = readMoment(body.startsAt, 'The start');
  const endsAt = readMoment(body.endsAt, 'The end');
  if (endsAt <= startsAt) throw ApiError.badRequest('Time off must end after it starts');
  if (endsAt <= new Date()) throw ApiError.badRequest('This time off is already over');
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255 });

  await prisma.doctorTimeOff.create({ data: { doctorId, startsAt, endsAt, reason } });
  const [doctor, bookedDuring] = await Promise.all([
    getDoctor(hospitalId, doctorId),
    prisma.appointment.count({ where: { doctorId, status: 'BOOKED', startsAt: { lt: endsAt }, endsAt: { gt: startsAt } } }),
  ]);
  return { doctor, bookedDuring };
}

export async function removeTimeOff(hospitalId, doctorId, timeOffId) {
  await findDoctor(hospitalId, doctorId);
  const timeOff = await prisma.doctorTimeOff.findFirst({ where: { id: timeOffId, doctorId }, select: { leaveId: true } });
  if (timeOff?.leaveId) throw ApiError.conflict('This is approved leave. Cancel the leave instead, and the calendar follows.', { code: 'IS_LEAVE' });
  const { count } = await prisma.doctorTimeOff.deleteMany({ where: { id: timeOffId, doctorId, leaveId: null } });
  if (!count) throw ApiError.notFound('Time off not found');
  return getDoctor(hospitalId, doctorId);
}
