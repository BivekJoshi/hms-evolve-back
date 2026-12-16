import { addTimeOff, findDoctor, getDoctor, listDoctors, removeTimeOff, updateDoctor } from '../../services/hospital/doctor.service.js';
import { daySlots } from '../../services/hospital/slot.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { readDay } from '../../utils/readBody.js';

const doctorId = (req) => Number(req.params.doctorId);

export const getDoctors = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, doctors: await listDoctors(req.hospital.id, req.query) });
});

export const getOneDoctor = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, doctor: await getDoctor(req.hospital.id, doctorId(req)) });
});

export const editDoctor = asyncHandler(async (req, res) => {
  const doctor = await updateDoctor(req.hospital.id, doctorId(req), req.body || {});
  res.status(200).json({ success: true, message: `${doctor.name} saved`, doctor });
});

/** GET /doctors/:doctorId/slots?day=2026-12-15 — the free times that day, those taken, and why when none is free. */
export const getSlots = asyncHandler(async (req, res) => {
  const day = readDay(req.query.day, 'The day');
  const doctor = await findDoctor(req.hospital.id, doctorId(req));
  const { free, taken, noneFree } = await daySlots(doctor, day);
  res.status(200).json({ success: true, day, slots: free, taken, noneFree });
});

export const addDoctorTimeOff = asyncHandler(async (req, res) => {
  const { doctor, bookedDuring } = await addTimeOff(req.hospital.id, doctorId(req), req.body || {});
  res.status(201).json({ success: true, message: 'Time off added', doctor, bookedDuring });
});

export const deleteDoctorTimeOff = asyncHandler(async (req, res) => {
  const doctor = await removeTimeOff(req.hospital.id, doctorId(req), Number(req.params.timeOffId));
  res.status(200).json({ success: true, message: 'Time off removed', doctor });
});
