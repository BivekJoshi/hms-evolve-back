import { openAdmission, findAdmission } from '../../services/hospital/admissionView.service.js';
import {
  cancelImagingOrder,
  createImagingOrder,
  getImagingOrder,
  listImagingOrders,
  orderAtDesk,
  payImagingOrder,
  putImagingOnStay,
} from '../../services/hospital/imagingOrder.service.js';
import { createStudy, listStudies, updateStudy } from '../../services/hospital/imagingStudy.service.js';
import { takePictures, writeReport } from '../../services/hospital/imagingWork.service.js';
import { assertArrived, findVisit, openVisit } from '../../services/hospital/visit.service.js';
import { listWorkDoctors } from '../../services/hospital/workDoctor.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

const id = (req, name = 'imagingOrderId') => Number(req.params[name]);

// The list of examinations

/** GET /imaging/studies?search=&active=true&page= */
export const getStudies = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listStudies(req.hospital.id, req.query)) });
});

export const addStudy = asyncHandler(async (req, res) => {
  const study = await createStudy(req.hospital.id, req.body || {});
  res.status(201).json({ success: true, message: `${study.name} added`, study });
});

export const editStudy = asyncHandler(async (req, res) => {
  const study = await updateStudy(req.hospital.id, id(req, 'studyId'), req.body || {});
  res.status(200).json({ success: true, message: `${study.name} saved`, study });
});

/** Who may have read the pictures that somebody else types the report of. */
export const getReaders = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, doctors: await listWorkDoctors(req.hospital.id) });
});

// Orders

/** GET /imaging/orders?status=&search=&page= */
export const getOrders = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listImagingOrders(req.user, req.query)) });
});

export const getOrder = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, order: await getImagingOrder(req.user, id(req)) });
});

/** POST /imaging/orders — at the front desk, for someone sent from elsewhere. */
export const addOrder = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Ordered', order: await orderAtDesk(req.user, req.body || {}) });
});

export const pay = asyncHandler(async (req, res) => {
  const { bill, order } = await payImagingOrder(req.user, id(req), req.body?.payment ?? {});
  res.status(201).json({ success: true, message: `Bill ${bill.billNo} paid`, bill, order });
});

export const payWithStay = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Added to the hospital stay', order: await putImagingOnStay(req.user, id(req)) });
});

export const cancelOrder = asyncHandler(async (req, res) => {
  await cancelImagingOrder(req.user, id(req), req.body || {});
  res.status(200).json({ success: true, message: 'Order cancelled', order: await getImagingOrder(req.user, id(req)) });
});

// Radiology's work

export const addPictures = asyncHandler(async (req, res) => {
  const order = await takePictures(req.user, id(req), id(req, 'orderStudyId'), req.body || {});
  res.status(201).json({ success: true, message: 'Pictures recorded', order });
});

export const putReport = asyncHandler(async (req, res) => {
  const order = await writeReport(req.user, id(req), id(req, 'orderStudyId'), req.body || {});
  res.status(200).json({ success: true, message: 'Report saved', order });
});

// The doctor's, from a visit or a hospital stay: these answer with the visit or the stay

export const orderFromVisit = asyncHandler(async (req, res) => {
  const appointment = await findVisit(req.user, id(req, 'appointmentId'));
  assertArrived(appointment);
  await createImagingOrder(req.user, { patientId: appointment.patient.id, appointmentId: appointment.id }, req.body || {});
  res.status(201).json({ success: true, message: 'Ordered', visit: await openVisit(req.user, appointment.id) });
});

export const cancelFromVisit = asyncHandler(async (req, res) => {
  await findVisit(req.user, id(req, 'appointmentId'));
  await cancelImagingOrder(req.user, id(req), req.body || {});
  res.status(200).json({ success: true, message: 'Order cancelled', visit: await openVisit(req.user, id(req, 'appointmentId')) });
});

export const orderFromStay = asyncHandler(async (req, res) => {
  const { patientId } = await findAdmission(req.user, id(req, 'admissionId'));
  await createImagingOrder(req.user, { patientId, admissionId: id(req, 'admissionId') }, req.body || {});
  res.status(201).json({ success: true, message: 'Ordered', admission: await openAdmission(req.user, id(req, 'admissionId')) });
});

export const cancelFromStay = asyncHandler(async (req, res) => {
  await findAdmission(req.user, id(req, 'admissionId'));
  await cancelImagingOrder(req.user, id(req), req.body || {});
  res.status(200).json({ success: true, message: 'Order cancelled', admission: await openAdmission(req.user, id(req, 'admissionId')) });
});
