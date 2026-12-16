import * as queue from '../../services/hospital/queue.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Calling patients, and the waiting-room screen. */

const called = (res, appointment) => res.status(200).json({ success: true, message: `Token ${appointment.tokenNo} called: ${appointment.patient.name}`, appointment });

/** POST /hospital/appointments/:appointmentId/call */
export const callPatient = asyncHandler(async (req, res) => {
  called(res, await queue.callPatient(req.user, Number(req.params.appointmentId)));
});

/** POST /hospital/appointments/call-next: `{ doctorId }`, which a doctor leaves out. */
export const callNext = asyncHandler(async (req, res) => {
  called(res, await queue.callNext(req.user, req.body || {}));
});

export const getWaitingRoom = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, waitingRoom: await queue.getWaitingRoom(req.user) });
});

export const turnOnBoard = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'The screen has a new address', waitingRoom: await queue.setBoard(req.user, true) });
});

export const turnOffBoard = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'The screen is off', waitingRoom: await queue.setBoard(req.user, false) });
});

/** GET /api/board/:boardCode, open to anyone with the code. */
export const getBoard = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, board: await queue.getBoard(req.params.boardCode) });
});
