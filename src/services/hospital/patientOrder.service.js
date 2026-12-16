import prisma from '../../lib/prisma.js';
import { billSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { readAdmissionRows, staysOf } from './admissionView.service.js';
import { toBill } from './bill.service.js';
import { createImagingOrder, cancelImagingOrder, orderSelect as imagingSelect, toOrder as toImagingOrder } from './imagingOrder.service.js';
import { cancelLabOrder, createLabOrder, orderSelect as labSelect, toOrder as toLabOrder } from './labOrder.service.js';
import { findRecord, worksWith } from './patientAccess.service.js';
import { assertAlive } from './patientBooking.service.js';
import { findPlace } from './patientPlace.service.js';

/** What was ordered for a patient, their hospital stays, and what they paid. */

const LATEST = 50;

/** One kind of order, as its doctors work with it. Lab tests and X-rays go the same way. */
const orders = ({ table, select, toOrder, view, create, cancel }) => ({
  async list(user, patientId) {
    await findRecord(user, patientId);
    const where = { hospitalId: user.hospitalId, patientId };
    const [rows, total] = await Promise.all([
      prisma[table].findMany({ where, select: { ...select, orderedById: true }, orderBy: { id: 'desc' }, take: LATEST }),
      prisma[table].count({ where }),
    ]);
    return { total, rows: rows.map(({ orderedById, ...order }) => ({ ...toOrder(order, view), isMine: orderedById === user.id })) };
  },

  /** For the stay or the visit the patient is in. In between, they pay at the front desk first. */
  async order(user, patientId, body) {
    await findRecord(user, patientId);
    await assertAlive(prisma, patientId);
    await create(user, { patientId, ...(await findPlace(user, patientId)) }, body);
  },

  async cancel(user, patientId, id, body) {
    await findRecord(user, patientId);
    if (!(await prisma[table].count({ where: { id, patientId, hospitalId: user.hospitalId } }))) throw ApiError.notFound('This order was not found');
    await cancel(user, id, body);
  },
});

export const labTests = orders({ table: 'labOrder', select: labSelect, toOrder: toLabOrder, view: 'lab', create: createLabOrder, cancel: cancelLabOrder });
export const scans = orders({ table: 'imagingOrder', select: imagingSelect, toOrder: toImagingOrder, view: 'report', create: createImagingOrder, cancel: cancelImagingOrder });

const byName = { select: { name: true } };

/** Hospital stays as far as this person may open them; for nurses and doctors with the operations. */
export async function listStays(user, patientId) {
  await findRecord(user, patientId);
  const { isMedical } = worksWith(user);
  const where = { AND: [staysOf(user), { patientId, status: { not: 'CANCELLED' } }] };
  const [rows, operations] = await Promise.all([
    readAdmissionRows(user, { where, range: { take: LATEST } }),
    isMedical
      ? prisma.surgery.findMany({
          where: { admission: where },
          select: { id: true, surgeryNo: true, admissionId: true, operation: true, site: true, startsAt: true, begunAt: true, status: true, cancelReason: true, surgeon: byName, room: byName },
          orderBy: { startsAt: 'desc' },
          take: LATEST,
        })
      : [],
  ]);
  return { rows, operations: operations.map(({ surgeon, room, ...operation }) => ({ ...operation, surgeon: surgeon.name, room: room.name })) };
}

/** Bills, latest first, and what is ordered but not paid for yet. */
export async function listBillsOf(user, patientId) {
  await findRecord(user, patientId);
  const where = { hospitalId: user.hospitalId, patientId };
  const unpaid = { where: { ...where, status: 'UNPAID' }, orderBy: { id: 'asc' } };
  const [rows, total, tests, pictures] = await Promise.all([
    prisma.bill.findMany({ where, select: billSelect, orderBy: { id: 'desc' }, take: LATEST }),
    prisma.bill.count({ where }),
    prisma.labOrder.findMany({ ...unpaid, select: labSelect }),
    prisma.imagingOrder.findMany({ ...unpaid, select: imagingSelect }),
  ]);
  const due = (kind, order, count) => ({ kind, id: order.id, createdAt: order.createdAt, count, amount: order.amountDue });
  return {
    total,
    rows: rows.map((bill) => toBill(user, bill)),
    due: [
      ...tests.map((order) => toLabOrder(order, 'amounts')).map((order) => due('LAB', order, order.testCount)),
      ...pictures.map((order) => toImagingOrder(order, 'amounts')).map((order) => due('IMAGING', order, order.studyCount)),
    ],
  };
}
