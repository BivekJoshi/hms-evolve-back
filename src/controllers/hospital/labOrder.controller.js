import { cancelLabOrder, createLabOrder, getLabOrder, listLabOrders, orderAtDesk, payLabOrder, putOnStay } from '../../services/hospital/labOrder.service.js';
import { assertArrived, findVisit, openVisit } from '../../services/hospital/visit.service.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

const orderId = (req) => Number(req.params.orderId);
const appointmentId = (req) => Number(req.params.appointmentId);

/** GET /lab/orders?status=&search=&page= */
export const getLabOrders = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, ...(await listLabOrders(req.user, req.query)) });
});

export const getOneLabOrder = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, order: await getLabOrder(req.user, orderId(req)) });
});

/** POST /lab/orders — at the front desk, for someone who came only for tests. */
export const addLabOrder = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Tests ordered', order: await orderAtDesk(req.user, req.body || {}) });
});

export const pay = asyncHandler(async (req, res) => {
  const { bill, order } = await payLabOrder(req.user, orderId(req), req.body?.payment ?? {});
  res.status(201).json({ success: true, message: `Bill ${bill.billNo} paid`, bill, order });
});

/** POST /lab/orders/:id/put-on-stay — the patient was admitted since: it is paid with the stay. */
export const payWithStay = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: 'Added to the hospital stay', order: await putOnStay(req.user, orderId(req)) });
});

export const cancelOrder = asyncHandler(async (req, res) => {
  await cancelLabOrder(req.user, orderId(req), req.body || {});
  res.status(200).json({ success: true, message: 'Order cancelled', order: await getLabOrder(req.user, orderId(req)) });
});

/** POST /appointments/:id/lab-orders — by the doctor, during the visit. Answers with the visit. */
export const orderFromVisit = asyncHandler(async (req, res) => {
  const appointment = await findVisit(req.user, appointmentId(req));
  assertArrived(appointment);
  await createLabOrder(req.user, { patientId: appointment.patient.id, appointmentId: appointment.id }, req.body || {});
  res.status(201).json({ success: true, message: 'Tests ordered', visit: await openVisit(req.user, appointment.id) });
});

export const cancelFromVisit = asyncHandler(async (req, res) => {
  await findVisit(req.user, appointmentId(req));
  await cancelLabOrder(req.user, orderId(req), req.body || {});
  res.status(200).json({ success: true, message: 'Order cancelled', visit: await openVisit(req.user, appointmentId(req)) });
});
