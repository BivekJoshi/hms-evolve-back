import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill } from '../../utils/billMath.js';
import { paginate } from '../../utils/pagination.js';
import { emergenciesOf } from './emergencyAccess.service.js';
import { getBill, hideNames, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { orderedLinesOf as linesOfScans, owedNow as owedScans, putImagingOnStay } from './imagingOrder.service.js';
import { linesOf as linesOfTests, owedNow as owedTests, putOnStay } from './labOrder.service.js';
import { searchPatients, toPatient } from './patient.service.js';
import { currentStaySelect, whereNow } from './stayAccount.service.js';
import { listTaxRules } from './taxRule.service.js';

/**
 * Money in an emergency. Everywhere else patients pay before they are seen; here
 * treatment comes first. What is owed is never kept as a sum of its own: it is the
 * doctor's fee and the tests that no bill has paid yet, and one ordinary bill pays them.
 */

/** Visits a doctor took, with a fee or tests that nobody has paid. */
const owing = {
  appointment: {
    status: { in: ['CHECKED_IN', 'COMPLETED'] },
    OR: [{ paidBillId: null, emergencyVisit: { fee: { gt: 0 } } }, { labOrders: { some: owedTests } }, { imagingOrders: { some: owedScans } }],
  },
};

const dueSelect = {
  fee: true,
  appointment: {
    select: {
      id: true,
      status: true,
      paidBillId: true,
      doctor: { select: { name: true } },
      labOrders: { where: owedTests, select: { id: true, tests: { select: { name: true, price: true }, orderBy: { id: 'asc' } } }, orderBy: { id: 'asc' } },
      imagingOrders: { where: owedScans, select: { id: true, studies: { select: { id: true, name: true, price: true }, orderBy: { id: 'asc' } } }, orderBy: { id: 'asc' } },
    },
  },
};

/** What a bill for everything owed now has on it. */
function readDue({ fee, appointment }) {
  const isSeen = appointment && ['CHECKED_IN', 'COMPLETED'].includes(appointment.status);
  if (!isSeen) return { consultation: null, otherLines: [], labOrders: [], imagingOrders: [] };
  const { labOrders, imagingOrders, doctor, paidBillId } = appointment;
  return {
    consultation: !paidBillId && Number(fee) > 0 ? { doctorName: doctor.name, fee: Number(fee) } : null,
    otherLines: [...labOrders.flatMap(({ tests }) => linesOfTests(tests)), ...imagingOrders.flatMap(({ studies }) => linesOfScans(studies))],
    labOrders: labOrders.map(({ id }) => id),
    imagingOrders: imagingOrders.map(({ id }) => id),
  };
}

const allLines = ({ consultation, otherLines }) => [
  ...(consultation ? [{ kind: 'CONSULTATION', description: `Consultation: ${consultation.doctorName}`, quantity: 1, unitPrice: consultation.fee }] : []),
  ...otherLines,
];

/** What the emergency visit that led to a stay still has to pay, for the desk to see before the patient goes home. Null when nothing. */
export async function owedBeforeStay(user, admissionId) {
  const visit = await prisma.emergencyVisit.findFirst({ where: { AND: [emergenciesOf(user), { admissionId }, owing] }, select: { id: true, emergencyNo: true, ...dueSelect }, orderBy: { id: 'desc' } });
  if (!visit) return null;
  const { total } = calculateBill(allLines(readDue(visit)), await listTaxRules(user.hospitalId, { activeOnly: true }));
  return { id: visit.id, emergencyNo: visit.emergencyNo, total };
}

/** For the front desk: what is owed, with tests unnamed, and the bills made so far. */
export async function readAccount(user, id) {
  if (!permissionsOf(user.role).includes('bill:view')) return null;
  const visit = await prisma.emergencyVisit.findFirst({
    where: { AND: [emergenciesOf(user), { id }] },
    select: { ...dueSelect, appointmentId: true, patient: { select: { admissions: currentStaySelect } } },
  });
  const [rules, bills] = await Promise.all([
    listTaxRules(user.hospitalId, { activeOnly: true }),
    visit.appointmentId
      ? prisma.bill.findMany({ where: { hospitalId: user.hospitalId, appointmentId: visit.appointmentId }, select: { id: true, billNo: true, total: true, createdAt: true, refund: { select: { createdAt: true } } }, orderBy: { id: 'asc' } })
      : [],
  ]);
  const due = readDue(visit);
  const lines = allLines(due);
  return {
    lines: hideNames(user, lines.map(({ orderStudyId, ...line }) => ({ ...line, amount: line.unitPrice * line.quantity }))),
    total: calculateBill(lines, rules).total,
    // The tests can go on the account of a stay instead.
    stay: due.labOrders.length || due.imagingOrders.length ? whereNow(visit.patient.admissions) : null,
    bills: bills.map(({ total, refund, ...bill }) => ({ ...bill, total: Number(total), isRefunded: Boolean(refund) })),
  };
}

/** Everything that is owed, and whatever else the desk adds, on one bill. `payment` as in prepareBill(). */
export async function payEmergency(user, id, payment) {
  const bill = await oncePerPayment(user, payment, {
    repeated: (earlier) => earlier,
    write: async () => {
      const visit = await findOwn(user, id);
      if (!visit.appointmentId) throw ApiError.conflict('No doctor has seen this patient, so there is nothing to pay here.', { code: 'NOT_SEEN' });
      const due = readDue(visit);
      const { appointmentId, patientId } = visit;
      const prepared = await prepareBill(user, { patientId, appointmentId, consultation: due.consultation, otherLines: due.otherLines, payment });
      const billId = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`; // first, like everything about a patient: their record may be joined to another right now
        await startBill(tx, prepared);
        await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${appointmentId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM lab_orders WHERE id = ANY(${due.labOrders}::int[]) ORDER BY id FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM imaging_orders WHERE id = ANY(${due.imagingOrders}::int[]) ORDER BY id FOR UPDATE`;
        const now = readDue(await tx.emergencyVisit.findUnique({ where: { id }, select: dueSelect }));
        if (JSON.stringify(now) !== JSON.stringify(due)) {
          throw ApiError.conflict('Something was just ordered, cancelled or paid. Check the new total.', { code: 'TOTAL_CHANGED' });
        }
        const newId = await issueBill(tx, prepared);
        await tx.labOrder.updateMany({ where: { id: { in: due.labOrders } }, data: { laterBillId: newId } });
        await tx.imagingOrder.updateMany({ where: { id: { in: due.imagingOrders } }, data: { laterBillId: newId } });
        return newId;
      });
      return { id: billId };
    },
  });
  return getBill(user, bill.id);
}

async function findOwn(user, id) {
  const visit = await prisma.emergencyVisit.findFirst({ where: { AND: [emergenciesOf(user), { id }] }, select: { ...dueSelect, appointmentId: true, patientId: true } });
  if (!visit) throw ApiError.notFound('Emergency visit not found');
  return visit;
}

/** The patient was admitted since: the tests go on the account of the stay. The doctor's fee is still paid here. */
export async function putTestsOnStay(user, id) {
  const { labOrders, imagingOrders } = readDue(await findOwn(user, id));
  if (!labOrders.length && !imagingOrders.length) throw ApiError.conflict('No tests are waiting to be paid.', { code: 'NOTHING_DUE' });
  for (const orderId of labOrders) await putOnStay(user, orderId);
  for (const orderId of imagingOrders) await putImagingOnStay(user, orderId);
}

/** Who still owes something, the longest first, whether they are here or have left. */
export async function listOwing(user, query) {
  const where = { AND: [emergenciesOf(user), owing, { patient: searchPatients(query) }] };
  const [page, rules] = await Promise.all([
    paginate(query, {
      count: () => prisma.emergencyVisit.count({ where }),
      find: (range) =>
        prisma.emergencyVisit.findMany({
          where,
          ...range,
          select: { id: true, emergencyNo: true, arrivedAt: true, endedAt: true, outcome: true, patient: { select: { id: true, patientNo: true, name: true, phone: true, gender: true, dateOfBirth: true } }, ...dueSelect },
          orderBy: { id: 'asc' },
        }),
    }),
    listTaxRules(user.hospitalId, { activeOnly: true }),
  ]);
  return {
    ...page,
    rows: page.rows.map(({ fee, appointment, patient, ...visit }) => ({
      ...visit,
      patient: toPatient(patient),
      doctor: appointment.doctor.name,
      total: calculateBill(allLines(readDue({ fee, appointment })), rules).total,
    })),
  };
}
