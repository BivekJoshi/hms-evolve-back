import * as fleet from '../../services/hospital/ambulance.service.js';
import * as trips from '../../services/hospital/ambulanceTrip.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Ambulances and trips. A change answers with the vehicle or the trip it was about. */

const ambulanceId = (req) => Number(req.params.ambulanceId);
const tripId = (req) => Number(req.params.tripId);

export const getAmbulances = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ambulances: await fleet.listAmbulances(req.hospital.id) });
});

const vehicle = (status, message, change) =>
  asyncHandler(async (req, res) => {
    res.status(status).json({ success: true, message, ambulance: await change(req.hospital.id, ambulanceId(req), req.body || {}) });
  });
export const postAmbulance = vehicle(201, 'Ambulance added', (hospitalId, _id, body) => fleet.addAmbulance(hospitalId, body));
export const putAmbulance = vehicle(200, 'Ambulance changed', fleet.changeAmbulance);
export const patchAmbulance = vehicle(200, 'Saved', fleet.setInService);

/** GET /ambulances/trips?list=OPEN|DONE|CANCELLED&search=&page= */
export const getTrips = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await trips.listTrips(req.hospital.id, req.query)) });
});
export const getTrip = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, trip: await trips.getTrip(req.hospital.id, tripId(req)) });
});

const trip = (status, message, change) =>
  asyncHandler(async (req, res) => {
    const done = await change(req.user, tripId(req), req.body || {});
    const id = typeof done === 'number' ? done : tripId(req);
    res.status(status).json({ success: true, message: done?.message ?? message, trip: await trips.getTrip(req.hospital.id, id) });
  });
export const postTrip = trip(201, 'Call written down', (user, _id, body) => trips.addTrip(user, body));
export const putTrip = trip(200, 'Trip changed', trips.changeTrip);
export const postSend = trip(200, 'Ambulance chosen', trips.chooseAmbulance);
export const postTime = trip(200, 'Time written down', trips.writeTime);
export const postCancel = trip(200, 'Trip cancelled', trips.cancelTrip);

/** POST /ambulances/trips/:id/bill `{ payment }` */
export const postBill = asyncHandler(async (req, res) => {
  const bill = await trips.payTrip(req.user, tripId(req), req.body?.payment ?? {});
  res.status(201).json({ success: true, message: `Bill ${bill.billNo} paid`, bill, trip: await trips.getTrip(req.hospital.id, tripId(req)) });
});
