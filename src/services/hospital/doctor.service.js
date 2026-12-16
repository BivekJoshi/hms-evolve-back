import prisma from '../../lib/prisma.js';
import { doctorSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { toMinutes, toTime } from '../../utils/localTime.js';
import { isId, readId, readMoment, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';

/**
 * Doctors: the active accounts with the DOCTOR role, what patients are told
 * about them, and when they see patients. The account itself is staff.service.js.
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

export async function findDoctor(hospitalId, doctorId) {
  const doctor = await prisma.user.findFirst({ where: { id: doctorId, ...isDoctorOf(hospitalId) }, select: doctorSelect });
  if (!doctor) throw ApiError.notFound('Doctor not found');
  return toDoctor(doctor);
}

/** A doctor with the time off that isn't over yet. */
export async function getDoctor(hospitalId, doctorId) {
  const [doctor, timeOff] = await Promise.all([
    findDoctor(hospitalId, doctorId),
    prisma.doctorTimeOff.findMany({
      where: { doctorId, endsAt: { gt: new Date() } },
      select: { id: true, startsAt: true, endsAt: true, reason: true },
      orderBy: { startsAt: 'asc' },
    }),
  ]);
  return { ...doctor, timeOff };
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

/** Save the profile and the whole week together. Appointments already booked stay as they are. */
export async function updateDoctor(hospitalId, doctorId, body) {
  await findDoctor(hospitalId, doctorId);

  const departmentId = body.departmentId ? readId(body.departmentId, 'Choose a department') : null;
  if (departmentId && !(await prisma.department.findFirst({ where: { id: departmentId, hospitalId }, select: { id: true } }))) {
    throw ApiError.badRequest('Choose a department');
  }
  const profile = {
    departmentId,
    specialty: readText(body, 'specialty', 'Specialty', { maxLength: 120 }),
    qualification: readText(body, 'qualification', 'Qualification', { maxLength: 200 }),
    registrationNo: readText(body, 'registrationNo', 'Council registration number', { maxLength: 60 }),
    room: readText(body, 'room', 'Room', { maxLength: 40 }),
    slotMinutes: readWholeNumber(body.slotMinutes, 'Minutes per appointment', { min: 5, max: 240 }),
    consultationFee: readPrice(body.consultationFee ?? 0, 'Consultation fee'),
  };
  const hours = readHours(body.hours);

  await prisma.$transaction([
    prisma.doctorProfile.update({ where: { userId: doctorId }, data: profile }),
    prisma.doctorHours.deleteMany({ where: { doctorId } }),
    prisma.doctorHours.createMany({ data: hours.map((row) => ({ ...row, doctorId })) }),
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
  const { count } = await prisma.doctorTimeOff.deleteMany({ where: { id: timeOffId, doctorId } });
  if (!count) throw ApiError.notFound('Time off not found');
  return getDoctor(hospitalId, doctorId);
}
