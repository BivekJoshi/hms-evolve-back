import { addWalkIn, changeDoctor, checkIn, findByTicket } from '../../services/hospital/checkIn.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Tickets and arrivals at the desk. */

/** GET /tickets/:code — the booking a scanned or typed ticket code belongs to. */
export const getTicket = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, appointment: await findByTicket(req.user, req.params.code) });
});

/** POST /appointments/:id/check-in — with `{ payment }` when the fee is still due. */
export const checkInPatient = asyncHandler(async (req, res) => {
  const { appointment, alreadyCheckedIn } = await checkIn(req.user, Number(req.params.appointmentId), req.body || {});
  const message = `${appointment.patient.name} ${alreadyCheckedIn ? 'already has' : 'has'} token ${appointment.tokenNo}`;
  res.status(200).json({ success: true, message, appointment, alreadyCheckedIn });
});

/** POST /appointments/:id/change-doctor, for somebody who is waiting */
export const giveToDoctor = asyncHandler(async (req, res) => {
  const appointment = await changeDoctor(req.user, Number(req.params.appointmentId), req.body || {});
  res.status(200).json({ success: true, message: `${appointment.patient.name} now waits for ${appointment.doctor.name} with token ${appointment.tokenNo}. Print the new ticket.`, appointment });
});

/** POST /appointments/walk-in — with `{ payment }` when the doctor charges a fee. */
export const walkIn = asyncHandler(async (req, res) => {
  const appointment = await addWalkIn(req.user, req.body || {});
  res.status(201).json({ success: true, message: `${appointment.patient.name} has token ${appointment.tokenNo}`, appointment });
});
