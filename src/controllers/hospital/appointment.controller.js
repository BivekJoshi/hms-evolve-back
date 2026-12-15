import {
  bookAppointment,
  cancelAppointment,
  completeAppointment,
  findAppointment,
  listAppointments,
  markNoShow,
  rescheduleAppointment,
} from '../../services/hospital/appointment.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Booking. Every answer carries the whole appointment, ticket details included. */

const appointmentId = (req) => Number(req.params.appointmentId);

/** GET /appointments?day=&doctorId=&patientId=&status=&page= */
export const getAppointments = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listAppointments(req.user, req.query)) });
});

export const getAppointment = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, appointment: await findAppointment(req.user, { id: appointmentId(req) }) });
});

export const book = asyncHandler(async (req, res) => {
  const appointment = await bookAppointment(req.user, req.body || {});
  res.status(201).json({ success: true, message: 'Appointment booked', appointment });
});

export const reschedule = asyncHandler(async (req, res) => {
  const appointment = await rescheduleAppointment(req.user, appointmentId(req), req.body || {});
  res.status(200).json({ success: true, message: 'Appointment moved. The ticket code is the same.', appointment });
});

export const cancel = asyncHandler(async (req, res) => {
  const appointment = await cancelAppointment(req.user, appointmentId(req), req.body || {});
  res.status(200).json({ success: true, message: 'Appointment cancelled', appointment });
});

export const complete = asyncHandler(async (req, res) => {
  const appointment = await completeAppointment(req.user, appointmentId(req));
  res.status(200).json({ success: true, message: `${appointment.patient.name} completed`, appointment });
});

export const noShow = asyncHandler(async (req, res) => {
  const appointment = await markNoShow(req.user, appointmentId(req));
  res.status(200).json({ success: true, message: 'Marked as a no-show', appointment });
});
