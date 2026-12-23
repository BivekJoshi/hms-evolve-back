import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { consultationSelect, latestReadingFirst, patientSelect, readingsThatCount, vitalsSelect, workDoctorSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill } from '../../utils/billMath.js';
import { isId } from '../../utils/readBody.js';
import { hideNames } from './bill.service.js';
import { owedBeforeStay } from './emergencyBill.service.js';
import { depositColumns, toDeposit } from './deposit.service.js';
import { readForDoctor as readImaging } from './imagingOrder.service.js';
import { orderSelect, toOrder } from './labOrder.service.js';
import { readLeaving } from './leaving.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { searchPatients, toPatient } from './patient.service.js';
import { accountLines, accountSelect } from './stayAccount.service.js';
import { nurseSelect, toHomeDay, toNurse } from './stayPlan.service.js';
import { listTaxRules } from './taxRule.service.js';
import { readAlerts } from './patientAlerts.service.js';
import { readAllergies, readHistory, toConsultation, toVitals } from './visit.service.js';
import { toWorkDoctor } from './workDoctor.service.js';

/**
 * A hospital stay as each person may see it, read in one request.
 *
 *   front desk, admin, accountant   the bed and the account, with medicines and
 *                                   tests unnamed
 *   nurse                           readings, allergies, what the doctors ordered
 *                                   (not what they found), and the services added
 *   doctor                          the medical record
 *   pharmacist                      allergies and the medicines given out
 */

const LAB_LENGTH = 50;

/** For a doctor: tests and scans they asked for, whose answer they still have to read. */
export const askedBy = (user) => {
  const some = { orderedById: user.id, status: { not: 'CANCELLED' } };
  // Blood that was given can turn out unsafe long after: whoever asked for it is told, and has to see for whom.
  const blood = { requestedById: user.id, OR: [{ status: { not: 'CANCELLED' } }, { matches: { some: { transfusion: { isNot: null } } } }] };
  return [{ labOrders: { some } }, { imagingOrders: { some } }, { bloodRequests: { some: blood } }];
};

/**
 * Doctors can open anyone who is in the hospital now, because whoever is on duty
 * looks after them; once discharged, only patients they treated or ordered something
 * for. `asked: false` leaves the last out, for a search that looks at orders itself.
 */
export function staysOf(user, { asked = true } = {}) {
  const allowed = permissionsOf(user.role);
  const here = { status: 'ADMITTED' };
  if (allowed.includes('consultation:write')) {
    return { hospitalId: user.hospitalId, OR: [here, { doctorId: user.id }, { consultations: { some: { doctorId: user.id } } }, ...(asked ? askedBy(user) : [])] };
  }
  if (allowed.includes('vitals:record')) return { hospitalId: user.hospitalId, ...here };
  if (allowed.includes('pharmacy:dispense')) return { hospitalId: user.hospitalId, OR: [here, { status: 'DISCHARGED', paidBillId: null }] };
  return { hospitalId: user.hospitalId };
}

const admissionSelect = {
  id: true,
  admissionNo: true,
  appointmentId: true,
  status: true,
  note: true,
  urgency: true,
  expectedDays: true,
  homeOn: true,
  outcome: true,
  outcomeNote: true,
  nurses: nurseSelect,
  cancelReason: true,
  createdAt: true,
  admittedAt: true,
  readyAt: true,
  dischargedAt: true,
  openAtLeaving: true,
  patient: { select: { ...patientSelect, ...depositColumns } },
  doctor: { select: { id: true, name: true } },
  paidBill: { select: { id: true, billNo: true, total: true } },
  ...accountSelect,
};

/** The stay without anything medical; `canSeeMoney` adds what it has come to. */
function toAdmission({ patient, stays, charges, paidBill, nurses, homeOn, ...admission }, { canSeeMoney, taxRules }) {
  const { depositTreatment, depositMedicine, ...person } = patient;
  const bed = stays.at(-1);
  const base = {
    ...admission,
    homeOn: toHomeDay(homeOn),
    nurse: toNurse(nurses),
    patient: toPatient(person),
    bed: bed ? { wardName: bed.wardName, bedName: bed.bedName } : null,
    paidBill: paidBill && { ...paidBill, total: Number(paidBill.total) },
  };
  if (!canSeeMoney) return { ...base, paidBill: undefined };
  return {
    ...base,
    stays: stays.map((stay) => ({ ...stay, dailyPrice: Number(stay.dailyPrice) })),
    deposit: toDeposit({ depositTreatment, depositMedicine }),
    total: calculateBill(accountLines({ stays, charges }), taxRules).total,
  };
}

const seesMoney = (user) => permissionsOf(user.role).includes('admission:account');

/** Lists by where patients stand. READY is part of ADMITTED: the doctor has written the summary. */
const STATUSES = {
  REQUESTED: { status: 'REQUESTED' },
  ADMITTED: { status: 'ADMITTED' },
  READY: { status: 'ADMITTED', readyAt: { not: null } },
  DISCHARGED: { status: 'DISCHARGED' },
};

/** The stays this person may see, narrowed by patient or admission number. */
export function admissionsFor(user, search) {
  const number = Number(search);
  return {
    AND: [
      staysOf(user),
      search
        ? {
            OR: [
              { patient: searchPatients({ search }) },
              ...(isId(number) ? [{ admissionNo: number }] : []),
            ],
          }
        : {},
    ],
  };
}

export async function readAdmissionRows(user, { where, status, range }) {
  const canSeeMoney = seesMoney(user);
  const [rows, taxRules] = await Promise.all([
    prisma.admission.findMany({
      where: { ...where, ...STATUSES[status] },
      ...range,
      select: admissionSelect,
      // The most urgent first: the enum is in that order.
      orderBy: status === 'REQUESTED' ? [{ urgency: 'desc' }, { id: 'asc' }] : status === 'DISCHARGED' ? { dischargedAt: 'desc' } : { admittedAt: 'desc' },
    }),
    canSeeMoney ? listTaxRules(user.hospitalId, { activeOnly: true }) : [],
  ]);
  return rows.map((row) => toAdmission(row, { canSeeMoney, taxRules }));
}

export const countAdmissions = (where, status) => prisma.admission.count({ where: { ...where, ...STATUSES[status] } });

export const isListed = (status) => Object.hasOwn(STATUSES, status ?? '');
export const LISTS = Object.keys(STATUSES);

/** A stay this person may open, or "not found". */
export async function findAdmission(user, id, select = { id: true, status: true, patientId: true }) {
  const admission = await prisma.admission.findFirst({ where: { AND: [staysOf(user), { id }] }, select });
  if (!admission) throw ApiError.notFound("This stay can't be opened. The patient may have gone home.");
  return admission;
}

/** Charges one by one, as far as this person works with them. */
async function readCharges(user, admissionId) {
  const allowed = permissionsOf(user.role);
  let kind;
  if (allowed.includes('pharmacy:dispense')) kind = 'MEDICINE';
  else if (!allowed.includes('admission:account')) kind = 'SERVICE';

  const charges = await prisma.admissionCharge.findMany({
    where: { admissionId, kind },
    select: {
      id: true,
      kind: true,
      dispenseId: true,
      labOrderId: true,
      imagingOrderId: true,
      description: true,
      quantity: true,
      unitPrice: true,
      taxIncluded: true,
      createdAt: true,
      cancelledAt: true,
      cancelReason: true,
      createdBy: { select: { name: true } },
      ...workDoctorSelect,
    },
    orderBy: { id: 'desc' },
  });
  return hideNames(user, charges.map(({ createdBy, ...charge }) => ({ ...toWorkDoctor(charge), unitPrice: Number(charge.unitPrice), createdBy: createdBy.name })));
}

/** What the final bill would be now, as the payment form needs it. */
function readAccount(user, admission, taxRules) {
  const lines = accountLines(admission);
  const { total, taxes, subtotal } = calculateBill(lines, taxRules);
  const shown = lines.map(({ surgeryId, orderStudyId, carriedOutById, ...line }) => line);
  return { lines: hideNames(user, shown, { merge: true }), subtotal, taxes, total, taxRules };
}

/** A doctor's note as the nurses need it: the medicines and instructions, not the findings. */
const toOrders = ({ complaint, findings, diagnosis, notes, ...orders }) => ({ ...orders, notes: [] });

async function readCare(user, { id, appointmentId, patient }) {
  const isDoctor = permissionsOf(user.role).includes('consultation:write');
  const [vitals, allergies, alerts, consultations, ...more] = await Promise.all([
    prisma.vitalSigns.findMany({ where: { admissionId: id, ...readingsThatCount }, select: vitalsSelect, orderBy: latestReadingFirst, take: 100 }),
    readAllergies(patient.id),
    readAlerts(user, patient.id),
    // The visit it began with, then every round and summary, newest first.
    prisma.consultation.findMany({
      where: { finishedAt: { not: null }, OR: [{ admissionId: id }, ...(appointmentId ? [{ appointmentId }] : [])] },
      select: consultationSelect,
      orderBy: { id: 'desc' },
    }),
    ...(isDoctor
      ? [
          prisma.labOrder.findMany({
            where: { patientId: patient.id, status: { not: 'CANCELLED' }, OR: [{ admissionId: id }, { status: 'DONE' }] },
            select: orderSelect,
            orderBy: { id: 'desc' },
            take: LAB_LENGTH,
          }),
          readHistory(user.hospitalId, patient.id, { appointmentId, admissionId: id }),
          readImaging(user.hospitalId, patient.id, { admissionId: id }),
        ]
      : []),
  ]);
  const notes = consultations.map(toConsultation);
  if (!isDoctor) return { vitals: vitals.map(toVitals), ...allergies, alerts, notes: notes.map(toOrders) };
  const [labOrders, history, imagingOrders] = more;
  return { vitals: vitals.map(toVitals), ...allergies, alerts, notes, labOrders: labOrders.map((order) => toOrder(order, 'lab')), imagingOrders, ...history };
}

export async function openAdmission(user, id) {
  const allowed = permissionsOf(user.role);
  const canSeeMoney = seesMoney(user);
  const admission = await findAdmission(user, id, {
    ...admissionSelect,
    createdBy: { select: { name: true } },
    hospital: { select: letterheadSelect },
  });
  const { createdBy, hospital, ...stay } = admission;
  const taxRules = canSeeMoney ? await listTaxRules(user.hospitalId, { activeOnly: true }) : [];
  const isPharmacist = allowed.includes('pharmacy:dispense');
  const worksWithCharges = canSeeMoney || allowed.includes('admission:charge') || isPharmacist;
  let readMedical = null;
  if (allowed.includes('vitals:record')) readMedical = readCare(user, stay);
  else if (isPharmacist) readMedical = readAllergies(stay.patient.id);

  const [charges, account, care, leaving, emergencyDue] = await Promise.all([
    worksWithCharges ? readCharges(user, id) : undefined,
    canSeeMoney ? readAccount(user, stay, taxRules) : undefined,
    readMedical ?? undefined,
    readLeaving(user, stay),
    canSeeMoney ? owedBeforeStay(user, id) : undefined,
  ]);
  return {
    ...toAdmission(stay, { canSeeMoney, taxRules }),
    createdBy: createdBy.name,
    // For the printed summary.
    hospital: toLetterhead(hospital),
    charges,
    account,
    care,
    leaving,
    emergencyDue,
  };
}
