import prisma from '../../lib/prisma.js';
import { doctorSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { atMinute, localDay, sayMoment, toMinutes, toTime, weekdayOf } from '../../utils/localTime.js';
import { isId, readId, readMoment, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { notify } from './notice.service.js';
import { markNotIn } from './slot.service.js';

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
    followUpFee: profile.followUpFee === null ? null : Number(profile.followUpFee),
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
  return markNotIn(doctors.map(toDoctor));
}

export async function findDoctor(hospitalId, doctorId, select = doctorSelect) {
  const doctor = await prisma.user.findFirst({ where: { id: doctorId, ...isDoctorOf(hospitalId) }, select });
  if (!doctor) throw ApiError.notFound('Doctor not found');
  return toDoctor(doctor);
}

/** Which kind of leave it is stays between the person and the admin: the desk sees only that they are away. */
const toTimeOff = ({ leaveId, reason, ...timeOff }) => ({ ...timeOff, isLeave: leaveId !== null, reason: leaveId === null ? reason : null });

/** Appointments booked with a doctor between two moments. */
const bookedBetween = (doctorId, startsAt, endsAt) => ({ doctorId, status: 'BOOKED', startsAt: { lt: endsAt }, endsAt: { gt: startsAt } });

const patients = (count) => (count === 1 ? '1 patient is' : `${count} patients are`);

/** Tell the desk that patients are booked while the doctor is away, so that somebody moves them. */
export async function tellOfAbsence(user, doctor, { startsAt, endsAt }) {
  const booked = await prisma.appointment.count({ where: bookedBetween(doctor.id, startsAt, endsAt) });
  if (booked) await notify(user, { roles: ['RECEPTIONIST'], text: `${doctor.name} is away from ${sayMoment(startsAt)} to ${sayMoment(endsAt)}. ${patients(booked)} booked then.`, page: 'DOCTOR', targetId: doctor.id });
  return booked;
}

/** Booked times still to come that are outside the weekly hours. */
async function bookedOutside(doctorId, hours) {
  const coming = await prisma.appointment.findMany({ where: { doctorId, status: 'BOOKED', startsAt: { gt: new Date() } }, select: { startsAt: true } });
  return coming.filter(({ startsAt }) => {
    const day = localDay(startsAt);
    const minute = (startsAt - atMinute(day, 0)) / 60_000;
    return !hours.some((row) => row.weekday === weekdayOf(day) && row.startMinute <= minute && minute < row.endMinute);
  }).length;
}

/** A doctor's own page: how to reach them too, and the time off that isn't over yet, with how many are booked in it. */
export async function getDoctor(hospitalId, doctorId) {
  const [doctor, timeOff] = await Promise.all([
    findDoctor(hospitalId, doctorId, { ...doctorSelect, phone: true }),
    prisma.doctorTimeOff.findMany({
      where: { doctorId, endsAt: { gt: new Date() } },
      select: { id: true, startsAt: true, endsAt: true, reason: true, leaveId: true },
      orderBy: { startsAt: 'asc' },
    }),
  ]);
  const booked = await Promise.all(timeOff.map(({ startsAt, endsAt }) => prisma.appointment.count({ where: bookedBetween(doctorId, startsAt, endsAt) })));
  return { ...doctor, timeOff: timeOff.map((row, index) => ({ ...toTimeOff(row), booked: booked[index] })) };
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

const isBlank = (value) => value === null || String(value).trim() === '';

/** Within how many days a visit is a follow-up, and its fee then (followUp.service.js): both, or neither. */
function readFollowUp({ followUpDays: days, followUpFee: fee }, fullFee) {
  if (isBlank(days) && isBlank(fee)) return { followUpDays: null, followUpFee: null };
  if (isBlank(days) || isBlank(fee)) throw ApiError.badRequest('For follow-up visits, enter both the days and the fee. Leave both empty if every visit costs the full fee.');
  const followUpDays = readWholeNumber(days, 'Days for a follow-up', { min: 1, max: 365 });
  const followUpFee = readPrice(fee, 'The follow-up fee');
  if (followUpFee > fullFee) throw ApiError.badRequest("The follow-up fee can't be more than the consultation fee");
  return { followUpDays, followUpFee };
}

/**
 * Fields left out stay as they are, so that two people changing different things
 * don't undo each other. The weekly hours are always the whole week. Appointments
 * already booked stay as they are: `outsideHours` says how many the new hours leave
 * out, and the desk is told.
 */
export async function updateDoctor(user, doctorId, body) {
  const { hospitalId } = user;
  const before = await findDoctor(hospitalId, doctorId);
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
  const changesFollowUp = has('followUpDays') || has('followUpFee');
  if (changesFollowUp || has('consultationFee')) {
    const { followUpDays = before.followUpDays, followUpFee = before.followUpFee } = body;
    const followUp = readFollowUp({ followUpDays, followUpFee }, profile.consultationFee ?? before.consultationFee);
    if (changesFollowUp) Object.assign(profile, followUp);
  }
  const hours = has('hours') ? readHours(body.hours) : null;

  await prisma.$transaction([
    prisma.user.update({ where: { id: doctorId }, data: { ...account, doctorProfile: { update: profile } } }),
    ...(hours
      ? [
          prisma.doctorHours.deleteMany({ where: { doctorId } }),
          prisma.doctorHours.createMany({ data: hours.map((row) => ({ ...row, doctorId })) }),
        ]
      : []),
    // The ticket says where to go: the room is the doctor's, so the department has to be too.
    ...(has('departmentId') && profile.departmentId !== (before.department?.id ?? null)
      ? [prisma.appointment.updateMany({ where: { doctorId, status: 'BOOKED', startsAt: { gt: new Date() } }, data: { departmentId: profile.departmentId } })]
      : []),
  ]);
  const doctor = await getDoctor(hospitalId, doctorId);
  const outsideHours = hours ? await bookedOutside(doctorId, hours) : 0;
  if (outsideHours) await notify(user, { roles: ['RECEPTIONIST'], text: `${doctor.name} has new weekly hours. ${patients(outsideHours)} booked outside them.`, page: 'DOCTOR', targetId: doctorId });
  return { doctor, outsideHours };
}

const YEAR_MS = 366 * 24 * 60 * 60 * 1000;

/**
 * Block out time a doctor is away. Bookings already in it are not touched; their
 * number comes back, and the desk is told, so someone can call those patients.
 */
export async function addTimeOff(user, doctorId, body) {
  const { hospitalId } = user;
  await findDoctor(hospitalId, doctorId);
  const startsAt = readMoment(body.startsAt, 'The start');
  const endsAt = readMoment(body.endsAt, 'The end');
  if (endsAt <= startsAt) throw ApiError.badRequest('Time off must end after it starts');
  if (endsAt <= new Date()) throw ApiError.badRequest('This time off is already over');
  if (endsAt - startsAt > YEAR_MS) throw ApiError.badRequest('Time off can be a year at most. Check the dates.');
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255 });

  await prisma.doctorTimeOff.create({ data: { doctorId, startsAt, endsAt, reason } });
  const doctor = await getDoctor(hospitalId, doctorId);
  return { doctor, bookedDuring: await tellOfAbsence(user, doctor, { startsAt, endsAt }) };
}

export async function removeTimeOff(hospitalId, doctorId, timeOffId) {
  await findDoctor(hospitalId, doctorId);
  const timeOff = await prisma.doctorTimeOff.findFirst({ where: { id: timeOffId, doctorId }, select: { leaveId: true } });
  if (timeOff?.leaveId) throw ApiError.conflict('This is approved leave. Cancel the leave instead, and the calendar follows.', { code: 'IS_LEAVE' });
  const { count } = await prisma.doctorTimeOff.deleteMany({ where: { id: timeOffId, doctorId, leaveId: null } });
  if (!count) throw ApiError.notFound('Time off not found');
  return getDoctor(hospitalId, doctorId);
}
