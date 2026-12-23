import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { billSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { calculateBill, percentOf, toPaisa, toRupees } from '../../utils/billMath.js';
import { isDay, onDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { readMethod } from '../../utils/paymentMethod.js';
import { isId, readId, readPrice, readText, readWholeNumber } from '../../utils/readBody.js';
import { isMarkedNo, searchWords, toPlainDigits } from '../../utils/search.js';
import { findAppointment, justChanged } from './appointment.service.js';
import { lockDeposit, payFromDeposit, refundToDeposit, splitDeposit } from './deposit.service.js';
import { readLetterhead } from './letterhead.service.js';
import { getPatient, searchPatients } from './patient.service.js';
import { insuranceDiscounts } from './patientInsurance.service.js';
import { listServices } from './priceList.service.js';
import { dropReturnedBlood } from './stayAccount.service.js';
import { listTaxRules } from './taxRule.service.js';
import { readWorkDoctors, toWorkDoctor } from './workDoctor.service.js';

/**
 * Bills. A bill is made when the money is taken, in full, and never changes: a
 * mistake is put right with a refund and a new bill. The database enforces it.
 *
 * Making one has two halves, so that checking a patient in can include it:
 * prepareBill() checks everything, and inside a transaction startBill(), first,
 * and issueBill(), last, write it.
 */

const MAX_ITEMS = 30;

/**
 * Names of medicines and tests tell what someone is treated for, so those lines
 * just say "Medicine" outside the pharmacy, and "Lab test". A long stay would be a
 * page of them, so with `merge` the hidden lines of one kind become one. Kinds in
 * `show` keep their names.
 */
export function hideNames(user, lines, { merge = false, show = [] } = {}) {
  const hidden = {
    MEDICINE: permissionsOf(user.role).includes('pharmacy:dispense') ? null : ['Medicine', 'Medicines'],
    LAB: show.includes('LAB') ? null : ['Lab test', 'Lab tests'],
    IMAGING: show.includes('IMAGING') ? null : ['X-ray or scan', 'X-rays and scans'],
  };
  const merged = new Map();
  return lines.flatMap((line) => {
    if (!hidden[line.kind]) return [line];
    const [one, many] = hidden[line.kind];
    if (!merge) return [{ ...line, description: one }];
    const key = `${line.kind} ${line.taxIncluded}`; // apart, because only one of them is taxed
    const amount = toPaisa(line.unitPrice) * line.quantity;
    const first = merged.get(key);
    if (first) {
      first.unitPrice = first.amount = toRupees(toPaisa(first.amount) + amount);
      return [];
    }
    merged.set(key, { ...line, description: many, quantity: 1, unitPrice: toRupees(amount), amount: toRupees(amount) });
    return [merged.get(key)];
  });
}

const isFromDesk = (order) => Boolean(order) && !permissionsOf(order.orderedBy.role).includes('consultation:write');

/** A bill as this person may see it. Tests the front desk ordered itself keep their names. */
export function toBill(user, { lines, refund, createdBy, dispense, labOrder, imagingOrder, packageSale, ...bill }) {
  const money = (row, fields) => Object.fromEntries(fields.map((field) => [field, Number(row[field])]));
  return {
    ...bill,
    ...money(bill, ['subtotal', 'discount', 'taxTotal', 'total', 'fromDeposit']),
    createdBy: createdBy.name,
    isPharmacy: Boolean(dispense),
    labOrderId: labOrder?.id ?? null,
    imagingOrderId: imagingOrder?.id ?? null,
    package: packageSale ?? null,
    lines: hideNames(
      user,
      lines.map((line) => ({ ...toWorkDoctor(line), ...money(line, ['unitPrice', 'amount']) })),
      { merge: Boolean(bill.admissionId), show: [...(isFromDesk(labOrder) ? ['LAB'] : []), ...(isFromDesk(imagingOrder) ? ['IMAGING'] : [])] },
    ),
    refund: refund && { ...refund, ...money(refund, ['amount', 'toDeposit']), createdBy: refund.createdBy.name },
  };
}

/** `[{ serviceId, quantity, carriedOutById }]` as bill lines, at today's prices. */
async function readServiceLines(hospitalId, items = []) {
  if (!Array.isArray(items) || items.length > MAX_ITEMS) throw ApiError.badRequest(`Add at most ${MAX_ITEMS} services to a bill`);
  if (!items.length) return [];
  const [services, doctorIds] = await Promise.all([listServices(hospitalId, { activeOnly: true }), readWorkDoctors(hospitalId, items.map((item) => item?.carriedOutById))]);
  const priceList = new Map(services.map((service) => [service.id, service]));
  return items.map((item, index) => {
    const service = priceList.get(item?.serviceId);
    if (!service) throw ApiError.badRequest('A service on this bill is no longer on the price list');
    const quantity = readWholeNumber(item.quantity ?? 1, 'Quantity', { min: 1, max: 1000 });
    return { kind: 'SERVICE', serviceId: service.id, description: service.name, quantity, unitPrice: service.price, carriedOutById: doctorIds[index] };
  });
}

/**
 * The discount on a bill with this subtotal. Either the one that comes with the
 * patient's insurance, which the admin has set, or one an admin gives now.
 */
async function readDiscount(user, patientId, subtotal, payment) {
  const discount = readPrice(payment.discount || 0, 'Discount');
  if (payment.insuranceId) {
    if (discount > 0) throw ApiError.badRequest('Give one discount: for the insurance, or another');
    const insurance = (await insuranceDiscounts(user.hospitalId, patientId)).find((item) => item.id === payment.insuranceId);
    if (!insurance) throw ApiError.conflict("This insurance doesn't give a discount any more.", { code: 'INSURANCE_CHANGED' });
    return {
      discount: percentOf(subtotal, insurance.discountPercent),
      discountReason: `${insurance.insurer} ${insurance.discountPercent}%, member ${insurance.memberNo}`,
      insuranceId: insurance.id,
    };
  }
  const discountReason = readText(payment, 'discountReason', 'Reason for the discount', { maxLength: 255, required: discount > 0 });
  if (discount > 0 && !permissionsOf(user.role).includes('bill:discount')) {
    throw ApiError.forbidden('Only an admin can give a discount', { code: 'NOT_ALLOWED' });
  }
  return { discount, discountReason: discount > 0 ? discountReason : null, insuranceId: null };
}

/**
 * Check a payment and work out its bill. `consultation` is `{ doctorName, fee, followsId }`
 * when the fee is part of it (consultationDue), `otherLines` medicines given out, lab tests or a
 * hospital stay's account. `payment` is what the desk sent:
 * `{ services, fullFee, discount, discountReason, insuranceId, fromDeposit, method, reference, requestKey, expectedTotal }`.
 * Taking it needs `permission`. `discountOf(subtotal)` is for a discount that comes with what is
 * sold (packageSale.service.js): `{ discount, discountReason }`, and then nobody gives another.
 */
export async function prepareBill(
  user,
  { patientId = null, customerName = null, appointmentId = null, admissionId = null, consultation, otherLines = [], payment, permission = 'bill:create', discountOf = null },
) {
  if (!permissionsOf(user.role).includes(permission)) throw ApiError.forbidden('You do not have permission to take payments', { code: 'NOT_ALLOWED' });

  const requestKey = readText(payment, 'requestKey', 'The payment key', { maxLength: 64, required: true });
  const [serviceLines, rules] = await Promise.all([
    readServiceLines(user.hospitalId, payment.services),
    listTaxRules(user.hospitalId, { activeOnly: true }),
  ]);
  const lines = [
    ...(consultation ? [{ kind: 'CONSULTATION', description: `${consultation.followsId ? 'Follow-up' : 'Consultation'}: ${consultation.doctorName}`, quantity: 1, unitPrice: consultation.fee }] : []),
    ...serviceLines,
    ...otherLines,
  ];
  if (!lines.length) throw ApiError.badRequest('Add at least one service to the bill');

  const { subtotal } = calculateBill(lines, []);
  const { discount, ...discountDetails } = discountOf ? discountOf(subtotal) : await readDiscount(user, patientId, subtotal, payment);
  const { medicineTotal, ...sums } = calculateBill(lines, rules, discount);
  if (discount > sums.subtotal) throw ApiError.badRequest('The discount is more than the bill');
  if (sums.total > 99_999_999) throw ApiError.badRequest('This bill is too large');
  // The desk has told the patient an amount. If a price or tax changed since, say so before taking money.
  if (Number(payment.expectedTotal) !== sums.total) {
    throw ApiError.conflict(`A price or tax has changed. The total is now NPR ${sums.total}.`, { code: 'TOTAL_CHANGED' });
  }

  // Any part may come from the deposit; the rest is paid now.
  const fromDeposit = readPrice(payment.fromDeposit || 0, 'The amount from the deposit');
  if (fromDeposit > 0 && !patientId) throw ApiError.badRequest('Only a registered patient can have a deposit');
  if (fromDeposit > sums.total) throw ApiError.badRequest('The amount from the deposit is more than the bill');
  const isCovered = fromDeposit > 0 && fromDeposit === sums.total;
  const method = isCovered ? 'DEPOSIT' : readMethod(payment.method);
  const reference = isCovered ? null : readText(payment, 'reference', 'Reference', { maxLength: 100 });

  return {
    user,
    medicineTotal,
    paysConsultation: Boolean(consultation),
    followsId: consultation?.followsId ?? null,
    data: {
      ...sums,
      fromDeposit,
      hospitalId: user.hospitalId,
      patientId,
      customerName,
      appointmentId,
      admissionId,
      ...discountDetails,
      method,
      reference,
      requestKey,
      createdById: user.id,
      lines: { create: lines.map((line) => ({ ...line, amount: calculateBill([line], []).total })) },
    },
  };
}

/** Lock the deposit a bill uses, and see that it is enough. Call this first in the transaction. */
export async function startBill(tx, { data, medicineTotal }) {
  if (data.fromDeposit > 0) splitDeposit(await lockDeposit(tx, data.patientId), data.fromDeposit, medicineTotal);
}

/**
 * Write a prepared bill under the hospital's next number. Returns its id.
 *
 * Everything that touches these rows locks them in one order, so two desks can
 * never wait on each other: patient, then appointment or stay, then what is being
 * paid for, then token counter, then hospital. Inside a larger transaction, call
 * this last, and startBill() first.
 */
export async function issueBill(tx, { user, data, medicineTotal, paysConsultation, followsId }) {
  if (paysConsultation) await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${data.appointmentId} FOR UPDATE`;
  const { lastBillNo: billNo } = await tx.hospital.update({
    where: { id: data.hospitalId },
    data: { lastBillNo: { increment: 1 } },
    select: { lastBillNo: true },
  });
  const { id } = await tx.bill.create({ data: { ...data, billNo }, select: { id: true } });

  if (paysConsultation) {
    const { count } = await tx.appointment.updateMany({ where: { id: data.appointmentId, paidBillId: null }, data: { paidBillId: id, followsId } });
    if (!count) throw ApiError.conflict('This consultation has already been paid for.', { code: 'ALREADY_PAID' });
  }
  if (data.fromDeposit > 0) {
    const parts = splitDeposit(await lockDeposit(tx, data.patientId), data.fromDeposit, medicineTotal);
    await payFromDeposit(tx, user, { patientId: data.patientId, billId: id, parts });
  }
  return id;
}

/**
 * The bill this payment already made, if it was sent before: a double click, or
 * a retry after the connection dropped. The money was taken once, so there is one bill.
 */
export async function findRepeated(user, payment) {
  const requestKey = payment?.requestKey;
  if (typeof requestKey !== 'string' || !requestKey.trim()) return null;
  const bill = await prisma.bill.findUnique({
    where: { hospitalId_requestKey: { hospitalId: user.hospitalId, requestKey: requestKey.trim() } },
    select: billSelect,
  });
  return bill && toBill(user, bill);
}

/** Run a write that issues a bill; if the same payment got in first, use what that one made. */
export async function oncePerPayment(user, payment, { write, repeated }) {
  const earlier = await findRepeated(user, payment);
  if (earlier) return repeated(earlier);
  try {
    return await write();
  } catch (error) {
    const winner = error.code === 'P2002' || error instanceof ApiError ? await findRepeated(user, payment) : null;
    if (winner) return repeated(winner);
    throw error;
  }
}

/**
 * The fee still to pay for an appointment, as prepareBill() takes it; null when there is
 * nothing due. With `payment.fullFee` the desk asks the full fee of a patient who comes
 * back within the days of a follow-up (followUp.service.js), but with something new.
 */
export function consultationDue({ doctor, consultationFee, followUp, paymentDue }, payment) {
  if (payment?.fullFee === true && followUp?.fullFee) return { doctorName: doctor.name, fee: followUp.fullFee, followsId: null };
  return paymentDue ? { doctorName: doctor.name, fee: consultationFee, followsId: followUp?.id ?? null } : null;
}

/** The fee was worked out for this doctor and this day. Locks the visit, so nobody moves it while it is paid. */
async function assertStill(tx, { id, doctor, startsAt }) {
  await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${id} FOR UPDATE`;
  if (!(await tx.appointment.count({ where: { id, doctorId: doctor.id, startsAt } }))) throw justChanged();
}

/** Take a payment: for a booked appointment (its fee is added if due), for services, or both. */
export function createBill(user, body) {
  return oncePerPayment(user, body, {
    repeated: (bill) => bill,
    write: async () => {
      const appointment = body.appointmentId
        ? await findAppointment(user, { id: readId(body.appointmentId, 'Choose an appointment') })
        : null;
      const patient = appointment?.patient ?? (await getPatient(user.hospitalId, readId(body.patientId, 'Choose a patient')));
      const prepared = await prepareBill(user, {
        patientId: patient.id,
        appointmentId: appointment?.id,
        consultation: appointment && consultationDue(appointment, body),
        payment: body,
      });
      const id = await prisma.$transaction(async (tx) => {
        await startBill(tx, prepared);
        if (prepared.paysConsultation) await assertStill(tx, appointment);
        return issueBill(tx, prepared);
      });
      return getBill(user, id);
    },
  });
}

/** A bill with what its receipt needs, the hospital's own details included. */
export async function getBill(user, id) {
  const [bill, seller] = await Promise.all([
    prisma.bill.findFirst({ where: { id, hospitalId: user.hospitalId }, select: billSelect }),
    readLetterhead(user.hospitalId),
  ]);
  if (!bill) throw ApiError.notFound('Bill not found');
  return { ...toBill(user, bill), seller };
}

/**
 * `{ CASH: 1500, CARD: 800 }`: the money that changed hands, from grouped sums as
 * `[method, rupees]`. What was moved in or out of a deposit is not money in the till.
 */
function byMethod(sums) {
  const totals = {};
  for (const [method, rupees] of sums) {
    if (method !== 'DEPOSIT') totals[method] = toRupees(toPaisa(totals[method] ?? 0) + toPaisa(rupees));
  }
  return totals;
}

/** What was taken and given back in a period, by payment method, for closing the till. Deposits paid in and out are part of it. */
export async function readTakings(hospitalId, createdAt) {
  const grouped = { by: ['method'], where: { hospitalId, createdAt } };
  const [bills, refunds, deposits] = await Promise.all([
    prisma.bill.groupBy({ ...grouped, _sum: { total: true, fromDeposit: true } }),
    prisma.refund.groupBy({ ...grouped, _sum: { amount: true, toDeposit: true } }),
    prisma.depositEntry.groupBy({ by: ['method', 'change'], where: { ...grouped.where, method: { not: null } }, _sum: { amount: true } }),
  ]);
  const deposit = (change, sign) => deposits.filter((row) => row.change === change).map((row) => [row.method, sign * row._sum.amount]);
  const paidIn = deposit('PAID_IN', 1);
  const paidOut = deposit('PAID_OUT', -1);
  const total = (sums) => toRupees(sums.reduce((sum, [, rupees]) => sum + toPaisa(rupees), 0));
  return {
    collected: byMethod([...bills.map((row) => [row.method, row._sum.total - row._sum.fromDeposit]), ...paidIn]),
    refunded: byMethod([...refunds.map((row) => [row.method, row._sum.amount - row._sum.toDeposit]), ...paidOut]),
    depositsIn: total(paidIn),
    depositsOut: total(paidOut),
  };
}

/**
 * The same money person by person, for handing over what each one took: `[{ id, name,
 * amounts: { CASH: 1200 } }]`. What they gave back is taken off.
 */
async function readTakers(hospitalId, { gte, lt }) {
  const sums = await prisma.$queryRaw`
    SELECT u.id, u.name, moved.method::text AS method, SUM(moved.amount)::float AS amount
    FROM (
      SELECT created_by_id, method, total - from_deposit AS amount
      FROM bills WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt}
      UNION ALL
      SELECT created_by_id, method, to_deposit - amount
      FROM refunds WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt}
      UNION ALL
      SELECT created_by_id, method, amount
      FROM deposit_entries WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt} AND change IN ('PAID_IN', 'PAID_OUT')
    ) moved JOIN users u ON u.id = moved.created_by_id
    WHERE moved.method <> 'DEPOSIT'
    GROUP BY u.id, moved.method ORDER BY u.name, u.id`;
  const people = new Map();
  for (const { id, name, method, amount } of sums) {
    if (!people.has(id)) people.set(id, { id, name, amounts: {} });
    people.get(id).amounts[method] = amount;
  }
  return [...people.values()];
}

/**
 * Bills, newest first, by day and by bill number or patient. With a day, also
 * what was taken and given back that day by payment method, for closing the till,
 * and who took it.
 */
export async function listBills(user, query) {
  const search = toPlainDigits(query.search?.toString().trim() ?? '');
  const words = searchWords(search);
  const day = isDay(query.day) ? onDay(query.day) : null;
  const where = {
    hospitalId: user.hospitalId,
    ...(day ? { createdAt: day } : {}),
    ...(search
      ? {
          OR: [
            { AND: words.map((word) => ({ patient: { name: { contains: word, mode: 'insensitive' } } })) },
            { AND: words.map((word) => ({ customerName: { contains: word, mode: 'insensitive' } })) },
            ...(isId(Number(search)) ? [{ billNo: Number(search) }] : []),
            ...(isMarkedNo(search) ? [{ patient: searchPatients({ search }) }] : []),
          ],
        }
      : {}),
  };

  const [page, takings, takers] = await Promise.all([
    paginate(query, {
      count: () => prisma.bill.count({ where }),
      find: (range) => prisma.bill.findMany({ where, ...range, select: billSelect, orderBy: { id: 'desc' } }),
    }),
    day ? readTakings(user.hospitalId, day) : null,
    day ? readTakers(user.hospitalId, day) : null,
  ]);
  return {
    ...page,
    rows: page.rows.map((bill) => toBill(user, bill)),
    takings,
    takers,
  };
}

/**
 * What a refund of this bill does, from what the desk sent. The part paid from
 * the deposit always goes back there. `keepAsDeposit` puts the rest there too;
 * otherwise it is given back by `method`.
 */
export function prepareRefund(user, bill, body, reason) {
  const total = Number(bill.total);
  const rest = toRupees(toPaisa(total) - toPaisa(bill.fromDeposit));
  const keeps = body.keepAsDeposit === true || (Number(bill.fromDeposit) > 0 && rest === 0);
  if (keeps && !bill.patientId) throw ApiError.badRequest('Only a registered patient can have a deposit');
  const toDeposit = keeps ? total : Number(bill.fromDeposit);
  return {
    user,
    rest: keeps ? rest : 0,
    patientId: bill.patientId,
    data: {
      hospitalId: user.hospitalId,
      billId: bill.id,
      amount: total,
      toDeposit,
      method: keeps ? 'DEPOSIT' : readMethod(body.method),
      reason,
      createdById: user.id,
    },
  };
}

/** Like a bill: startRefund() first in the transaction, writeRefund() last. */
export async function startRefund(tx, { data, patientId }) {
  if (data.toDeposit > 0) await lockDeposit(tx, patientId);
}

export async function writeRefund(tx, { user, data, patientId, rest }) {
  // Who saw the patient, while the bill still says so: the doctor's share of it goes back with the fee.
  const visit = await tx.appointment.findFirst({ where: { paidBillId: data.billId, status: 'COMPLETED' }, select: { doctorId: true, consultation: { select: { doctorId: true, finishedAt: true } } } });
  const seenBy = visit?.consultation?.finishedAt ? visit.consultation.doctorId : visit?.doctorId;
  await tx.refund.create({ data: { ...data, visitDoctorId: seenBy ?? null } });
  if (data.toDeposit > 0) await refundToDeposit(tx, user, { patientId, billId: data.billId, rest });
}

/**
 * Give the whole amount back, once. A consultation it paid for is unpaid again,
 * and so is a hospital stay, whose account can then be put right and billed again.
 */
export async function refundBill(user, id, body) {
  const reason = readText(body, 'reason', 'Reason for the refund', { maxLength: 255, required: true });
  const bill = await getBill(user, id);
  if (bill.refund) throw alreadyRefunded();
  // Somebody has to say whether the medicines can go back on the shelf.
  if (bill.isPharmacy) throw ApiError.conflict('This bill is for medicines. The pharmacist takes them back and refunds it.', { code: 'RETURN_TO_PHARMACY' });
  const refund = prepareRefund(user, { ...bill, patientId: bill.patient?.id ?? null }, body, reason);

  try {
    await prisma.$transaction(async (tx) => {
      await startRefund(tx, refund);
      const [paidFor] = await tx.$queryRaw`SELECT status, EXISTS (SELECT 1 FROM emergency_visits e WHERE e.appointment_id = a.id) AS "isEmergency" FROM appointments a WHERE paid_bill_id = ${id} FOR UPDATE`;
      // In an emergency they are seen whether it is paid or not.
      if (paidFor?.status === 'CHECKED_IN' && !paidFor.isEmergency) {
        throw ApiError.conflict('This patient is waiting to be seen. Cancel the appointment first, then refund.', { code: 'PATIENT_WAITING' });
      }
      const [order] = await tx.$queryRaw`SELECT id, status, pay_later AS "payLater" FROM lab_orders WHERE paid_bill_id = ${id} FOR UPDATE`;
      if (order?.status === 'SAMPLED' && !order.payLater) {
        throw ApiError.conflict('The lab is working on these tests. They can be refunded before a sample is taken, or once they are done.', { code: 'LAB_WORKING' });
      }
      const [pictures] = await tx.$queryRaw`SELECT id, status, pay_later AS "payLater", EXISTS (SELECT 1 FROM imaging_order_studies s WHERE s.order_id = o.id AND s.taken_at IS NOT NULL) AS started
        FROM imaging_orders o WHERE paid_bill_id = ${id} FOR UPDATE`;
      if (pictures?.started && !pictures.payLater && pictures.status !== 'DONE') {
        throw ApiError.conflict('Radiology is working on this order. It can be refunded before a picture is taken, or once it is done.', { code: 'RADIOLOGY_WORKING' });
      }
      await writeRefund(tx, refund);
      const stay = await tx.admission.findFirst({ where: { paidBillId: id }, select: { id: true } });
      await tx.admission.updateMany({ where: { paidBillId: id }, data: { paidBillId: null } });
      if (stay) await dropReturnedBlood(tx, user, stay.id);
      await tx.appointment.updateMany({ where: { paidBillId: id }, data: { paidBillId: null } });
      await tx.labOrder.updateMany({ where: { laterBillId: id }, data: { laterBillId: null } });
      await tx.imagingOrder.updateMany({ where: { laterBillId: id }, data: { laterBillId: null } });
      await tx.ambulanceTrip.updateMany({ where: { paidBillId: id }, data: { paidBillId: null } });
      if (order) {
        const status = order.status === 'WAITING' && !order.payLater ? 'UNPAID' : order.status;
        await tx.labOrder.update({ where: { id: order.id }, data: { paidBillId: null, status } });
      }
      if (pictures) {
        const status = pictures.status === 'WAITING' && !pictures.payLater ? 'UNPAID' : pictures.status;
        await tx.imagingOrder.update({ where: { id: pictures.id }, data: { paidBillId: null, status } });
      }
    });
  } catch (error) {
    if (error.code === 'P2002') throw alreadyRefunded();
    throw error;
  }
  return getBill(user, id);
}

export const alreadyRefunded = () => ApiError.conflict('This bill has already been refunded.', { code: 'ALREADY_REFUNDED' });
