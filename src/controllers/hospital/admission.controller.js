import {
  admitPatient,
  cancelAdmission,
  cancelService,
  chargeService,
  dischargePatient,
  listAdmissions,
  movePatient,
  requestAdmission,
} from '../../services/hospital/admission.service.js';
import {
  addStayAllergy,
  cancelStayTests,
  keepInHospital,
  orderStayTests,
  recordStayVitals,
  removeStayAllergy,
  writeRound,
  writeSummary,
} from '../../services/hospital/admissionCare.service.js';
import { findAdmission, openAdmission } from '../../services/hospital/admissionView.service.js';
import { tickStep, untickStep } from '../../services/hospital/leaving.service.js';
import { setDoctor, setHomeDay, setNurse } from '../../services/hospital/stayPlan.service.js';
import { assertArrived, findVisit, openVisit } from '../../services/hospital/visit.service.js';
import { nameChargeDoctor } from '../../services/hospital/workDoctor.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

/** Hospital stays. Every change answers with the whole stay, as this person may see it. */

const id = (req) => Number(req.params.admissionId);

const answer = (status, message, change) =>
  asyncHandler(async (req, res) => {
    res.status(status).json({ success: true, message, admission: await change(req.user, id(req), req.body || {}, req.params) });
  });

/** GET /admissions?status=REQUESTED|ADMITTED|READY|DISCHARGED&search=&page= */
export const getAdmissions = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listAdmissions(req.user, req.query)) });
});

export const getAdmission = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, admission: await openAdmission(req.user, id(req)) });
});

// The front desk

/** POST /admissions — `{ patientId, doctorId, bedId, note, deposit }`, for someone no doctor here has seen. */
export const admitDirectly = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Patient admitted', admission: await admitPatient(req.user, null, req.body || {}) });
});
/** POST /admissions/:id/admit — `{ bedId, deposit }`, for a patient a doctor asked a bed for. */
export const admit = answer(200, 'Patient admitted', admitPatient);
export const move = answer(200, 'Patient moved', movePatient);
export const cancelStay = answer(200, 'Admission cancelled', cancelAdmission);

// The account
export const addCharge = answer(201, 'Added to the account', chargeService);
export const cancelCharge = answer(200, 'Taken off the account', (user, stayId, body, params) => cancelService(user, stayId, Number(params.chargeId), body));
/** PUT /admissions/:id/charges/:chargeId/doctor: `{ doctorId, reason }`, who carried a service out. */
export const putChargeDoctor = answer(200, 'Who carried it out was saved', async (user, stayId, body, params) => {
  await findAdmission(user, stayId);
  await nameChargeDoctor(user, stayId, Number(params.chargeId), body);
  return openAdmission(user, stayId);
});

/** POST /admissions/:id/discharge — the final bill. `{ payment }`, like any other. */
export const discharge = asyncHandler(async (req, res) => {
  const result = await dischargePatient(req.user, id(req), req.body?.payment ?? {});
  res.status(201).json({ success: true, message: 'Patient discharged', ...result });
});

// Going home, and who looks after the patient
const onStay = (status, message, change) =>
  asyncHandler(async (req, res) => {
    await findAdmission(req.user, id(req));
    const said = await change(req);
    res.status(status).json({ success: true, message: message ?? said, admission: await openAdmission(req.user, id(req)) });
  });
/** POST /admissions/:id/leaving — `{ step, note }` */
export const tickLeaving = onStay(201, 'Ticked', (req) => tickStep(req.user, id(req), req.body || {}));
export const untickLeaving = onStay(200, 'No longer ticked', (req) => untickStep(req.user, id(req), Number(req.params.leavingCheckId)));
/** PUT /admissions/:id/home-day — `{ homeOn }`, a day or null */
export const putHomeDay = onStay(200, 'Saved', (req) => setHomeDay(req.user, id(req), req.body || {}));
/** PUT /admissions/:id/doctor — `{ doctorId }` */
export const putDoctor = onStay(200, null, (req) => setDoctor(req.user, id(req), req.body || {}));
/** PUT /admissions/:id/nurse — `{ nurseId }`, or null */
export const putNurse = onStay(200, 'Saved', (req) => setNurse(req.user, id(req), req.body || {}));

// The ward
export const addVitals = answer(201, 'Readings saved', recordStayVitals);
export const addAllergy = answer(201, 'Allergies updated', addStayAllergy);
export const deleteAllergy = answer(200, 'Allergy removed', (user, stayId, body, params) => removeStayAllergy(user, stayId, Number(params.allergyId)));
export const addRound = answer(201, 'Note saved', writeRound);
export const addSummary = answer(201, 'Summary saved. The front desk can make the final bill.', writeSummary);
export const keep = answer(200, 'The patient stays', keepInHospital);
export const orderTests = answer(201, 'Tests ordered', orderStayTests);
export const cancelTests = answer(200, 'Order cancelled', (user, stayId, body, params) => cancelStayTests(user, stayId, Number(params.orderId), body));

/** POST /appointments/:id/admission — by the doctor, during the visit. Answers with the visit. */
export const askForBed = asyncHandler(async (req, res) => {
  const appointment = await findVisit(req.user, Number(req.params.appointmentId));
  assertArrived(appointment);
  await requestAdmission(req.user, { patientId: appointment.patient.id, appointmentId: appointment.id }, req.body || {});
  res.status(201).json({ success: true, message: 'The front desk will find a bed', visit: await openVisit(req.user, appointment.id) });
});
