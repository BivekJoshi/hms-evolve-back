import { addWalkIn, checkIn, findByTicket } from '../../services/hospital/checkIn.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Tickets and arrivals at the desk. */

/** GET /tickets/:code — the booking a scanned or typed ticket code belongs to. */
export const getTicket = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, appointment: await findByTicket(req.user, req.params.code) });
});

export const checkInPatient = asyncHandler(async (req, res) => {
  const { appointment, alreadyCheckedIn } = await checkIn(req.user, Number(req.params.appointmentId));
  const message = `${appointment.patient.name} ${alreadyCheckedIn ? 'already has' : 'has'} token ${appointment.tokenNo}`;
  res.status(200).json({ success: true, message, appointment, alreadyCheckedIn });
});

export const walkIn = asyncHandler(async (req, res) => {
  const appointment = await addWalkIn(req.user, req.body || {});
  res.status(201).json({ success: true, message: `${appointment.patient.name} has token ${appointment.tokenNo}`, appointment });
});
