import { BedUrgency } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readId, readText, readWholeNumber, saidAnyway } from '../../utils/readBody.js';
import { admissionsFor, countAdmissions, findAdmission, isListed, LISTS, openAdmission, readAdmissionRows } from './admissionView.service.js';
import { getBill, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { lockDeposit, payIn, readPaidIn } from './deposit.service.js';
import { endBloodOf, pointOutBlood, tellBloodEnded } from './bloodRequest.service.js';
import { bedLeft, openBedTask, tellCleaners } from './cleaning.service.js';
import { findDoctor } from './doctor.service.js';
import { openSteps } from './leaving.service.js';
import { notify } from './notice.service.js';
import { getPatient } from './patient.service.js';
import { assertAlive } from './patientBooking.service.js';
import { listServices } from './priceList.service.js';
import { accountLines, accountSelect, addCharges, assertAccountOpen, assertAdmitted, cancelCharges, lockStay } from './stayAccount.service.js';
import { homeDay } from './stayPlan.service.js';
import { endSurgeriesOf, tellCancelled } from './surgery.service.js';
import { readWorkDoctors } from './workDoctor.service.js';

/**
 * Hospital stays from the front desk: a bed, moving, the account, and the final
 * bill. A doctor asks for a bed during a visit, or the desk admits someone
 * directly. What happens on the ward is admissionCare.service.js.
 */

/** Patients by where they stand, with how many there are of each. */
export async function listAdmissions(user, query) {
  const status = isListed(query.status) ? query.status : 'ADMITTED';
  const where = admissionsFor(user, query.search?.toString().trim());
  const [page, ...counts] = await Promise.all([
    paginate(query, { count: () => countAdmissions(where, status), find: (range) => readAdmissionRows(user, { where, status, range }) }),
    ...LISTS.map((name) => countAdmissions(where, name)),
  ]);
  return { ...page, counts: Object.fromEntries(LISTS.map((name, i) => [name, counts[i]])) };
}

const readNote = (body) => readText(body, 'note', 'The note', { maxLength: 255 });
const readExpectedDays = (body) => (body.expectedDays ? readWholeNumber(body.expectedDays, 'How many days', { min: 1, max: 365 }) : null);

/** Refuse a second stay. Run with the patient locked, so two desks at once can't both get past it. */
async function assertNotHere(tx, patientId) {
  await assertAlive(tx, patientId);
  const open = await tx.admission.findFirst({
    where: { patientId, status: { in: ['REQUESTED', 'ADMITTED'] } },
    select: { status: true, stays: { where: { endedAt: null }, select: { wardName: true, bedName: true } } },
  });
  if (!open) return;
  const [bed] = open.stays;
  throw ApiError.conflict(
    bed ? `This patient is already admitted: ${bed.wardName}, bed ${bed.bedName}.` : 'A bed has already been asked for. The patient is on the waiting list.',
    { code: 'ALREADY_ADMITTED' },
  );
}

/** A doctor decides during a visit that the patient should stay. The front desk then finds a bed. */
export async function requestAdmission(user, { patientId, appointmentId }, body) {
  const note = readNote(body);
  const urgency = readChoice(body.urgency ?? 'ROUTINE', Object.values(BedUrgency), 'Say how soon the bed is needed');
  const expectedDays = readExpectedDays(body);
  const { patient } = await prisma.$transaction(async (tx) => {
    await lockDeposit(tx, patientId);
    await assertNotHere(tx, patientId);
    return tx.admission.create({ data: { hospitalId: user.hospitalId, patientId, appointmentId, doctorId: user.id, note, urgency, expectedDays, createdById: user.id }, select: { patient: { select: { name: true } } } });
  });
  await notify(user, { roles: ['RECEPTIONIST'], text: `${user.name} asks for a bed for ${patient.name}${urgency === 'EMERGENCY' ? ', at once' : ''}`, page: 'ADMISSIONS', isUrgent: urgency !== 'ROUTINE' });
}

/**
 * Put a locked stay in a bed. Of two desks giving out the same bed, the second is told.
 * One that is not clean yet is given only to somebody who says so (`anyway`).
 */
async function giveBed(tx, user, admissionId, bedId, startedAt, body) {
  await tx.$queryRaw`SELECT id FROM beds WHERE id = ${bedId} FOR NO KEY UPDATE`;
  const bed = await tx.bed.findFirst({
    where: { id: bedId, isActive: true, ward: { hospitalId: user.hospitalId, isActive: true } },
    select: { name: true, ward: { select: { name: true, dailyPrice: true } }, stays: { where: { endedAt: null }, select: { id: true } } },
  });
  if (!bed) throw ApiError.conflict('This bed is not in use any more. Choose another.', { code: 'BED_GONE' });
  if (bed.stays.length) throw ApiError.conflict(`Bed ${bed.name} in ${bed.ward.name} has just been taken. Choose another.`, { code: 'BED_TAKEN' });
  const cleaning = await openBedTask(tx, bedId);
  if (cleaning && !saidAnyway(body, 'BED_NOT_CLEAN')) {
    throw ApiError.conflict(`Bed ${bed.name} in ${bed.ward.name} ${cleaning.status === 'DOING' ? 'is still being cleaned' : 'has not been cleaned yet'}.`, { code: 'BED_NOT_CLEAN' });
  }
  await tx.bedStay.create({
    data: { admissionId, bedId, wardName: bed.ward.name, bedName: bed.name, dailyPrice: bed.ward.dailyPrice, startedAt, createdById: user.id },
  });
}

/**
 * Admit a patient: someone a doctor asked a bed for (`id`), or anyone, for a
 * doctor the desk names. The bed, the number and the first deposit are written
 * together or not at all.
 */
export async function admitPatient(user, id, body) {
  const bedId = readId(body.bedId, 'Choose a bed');
  const paid = readPaidIn(body.deposit);

  let columns = null;
  let patientId;
  if (id) ({ patientId } = await findAdmission(user, id));
  else {
    const doctor = await findDoctor(user.hospitalId, readId(body.doctorId, 'Choose a doctor'));
    ({ id: patientId } = await getPatient(user.hospitalId, readId(body.patientId, 'Choose a patient')));
    columns = { hospitalId: user.hospitalId, patientId, doctorId: doctor.id, note: readNote(body), expectedDays: readExpectedDays(body), createdById: user.id };
  }

  const admissionId = await prisma.$transaction(async (tx) => {
    await lockDeposit(tx, patientId);
    if (id) {
      const { status } = await lockStay(tx, user, id);
      if (status !== 'REQUESTED') {
        throw ApiError.conflict(status === 'CANCELLED' ? 'This request was cancelled.' : 'This patient has already been given a bed.', { code: 'ALREADY_ADMITTED' });
      }
    } else {
      await assertNotHere(tx, patientId);
      ({ id } = await tx.admission.create({ data: columns, select: { id: true } }));
    }
    const admittedAt = new Date();
    await giveBed(tx, user, id, bedId, admittedAt, body);
    const { lastAdmissionNo } = await tx.hospital.update({
      where: { id: user.hospitalId },
      data: { lastAdmissionNo: { increment: 1 } },
      select: { lastAdmissionNo: true },
    });
    const { expectedDays } = await tx.admission.findUnique({ where: { id }, select: { expectedDays: true } });
    await tx.admission.update({ where: { id }, data: { homeOn: homeDay(expectedDays), status: 'ADMITTED', admissionNo: lastAdmissionNo, admittedAt, admittedById: user.id } });
    if (paid) await payIn(tx, user, patientId, paid);
    return id;
  });
  return openAdmission(user, admissionId);
}

/** To another bed. From today on it costs what that bed costs. */
export async function movePatient(user, id, body) {
  const bedId = readId(body.bedId, 'Choose a bed');
  const left = await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, id));
    const now = new Date();
    const current = await tx.bedStay.findFirst({ where: { admissionId: id, endedAt: null }, select: { id: true, bedId: true } });
    if (current.bedId === bedId) throw ApiError.badRequest('The patient is already in this bed');
    await tx.bedStay.update({ where: { id: current.id }, data: { endedAt: now } });
    await giveBed(tx, user, id, bedId, now, body);
    return bedLeft(tx, user, current.bedId);
  });
  await tellCleaners(user, left);
  return openAdmission(user, id);
}

/** Still in the emergency department without the bed they waited for: only the doctor can say what happens now. */
async function tellEmergency(user, id, cancelReason) {
  const visit = await prisma.emergencyVisit.findFirst({ where: { hospitalId: user.hospitalId, admissionId: id, outcome: 'ADMITTED' }, select: { id: true, patient: { select: { name: true } }, admission: { select: { doctorId: true } } } });
  if (!visit) return;
  const text = `The bed for ${visit.patient.name} in the emergency department was cancelled${cancelReason ? `: ${cancelReason}` : ''}. Say how it ended.`;
  await notify(user, { to: [visit.admission.doctorId], text, page: 'EMERGENCY', targetId: visit.id, isUrgent: true });
}

/** A request that isn't needed any more, or someone admitted by mistake, as long as nothing has been done for them. */
export async function cancelAdmission(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  const { patientId } = await findAdmission(user, id);
  const surgeries = await prisma.$transaction(async (tx) => {
    await lockDeposit(tx, patientId); // the patient first, as whoever asks for blood or writes down a birth does
    return cancelLocked(tx, user, await lockStay(tx, user, id), cancelReason);
  });
  await tellCancelled(user, surgeries);
  await tellEmergency(user, id, cancelReason);
  await pointOutBlood(user, patientId);
  return openAdmission(user, id);
}

/** Cancel a stay from lockStay(), and answer with the operations that were planned, for tellCancelled(). */
export async function cancelLocked(tx, user, { id, status }, cancelReason) {
  if (status !== 'REQUESTED') assertAdmitted({ status });
  const { patientId, admittedAt } = await tx.admission.findUnique({ where: { id }, select: { patientId: true, admittedAt: true } });
  const since = { gte: admittedAt ?? new Date() }; // births and blood are not always tied to a stay: what came after the bed belongs to this one
  const born = { cancelledAt: null, pregnancy: { patientId }, createdAt: since };
  const used = await Promise.all([
    tx.admissionCharge.count({ where: { admissionId: id, cancelledAt: null } }),
    tx.consultation.count({ where: { admissionId: id } }),
    tx.vitalSigns.count({ where: { admissionId: id } }),
    tx.surgery.count({ where: { admissionId: id, inRoomAt: { not: null } } }),
    tx.wardMedicine.count({ where: { admissionId: id, cancelledAt: null } }),
    tx.fluidEntry.count({ where: { admissionId: id, cancelledAt: null } }),
    tx.nursingNote.count({ where: { admissionId: id } }),
    tx.carePlan.count({ where: { admissionId: id } }),
    tx.mealServing.count({ where: { admissionId: id, isTaken: true, cancelledAt: null } }), // free ones are no charge
    tx.birth.count({ where: born }),
    tx.labourReading.count({ where: born }),
    tx.pregnancyCheck.count({ where: born }),
    tx.bloodRequest.count({ where: { admissionId: id, OR: [{ status: { not: 'CANCELLED' } }, { matches: { some: { issuedAt: { not: null } } } }] } }),
    tx.transfusion.count({ where: { patientId, startedAt: since } }), // asked for before the stay
  ]);
  if (used.some(Boolean)) {
    throw ApiError.conflict('This patient has already been treated. Discharge them with a final bill instead.', { code: 'HAS_RECORDS' });
  }
  const ended = await endSurgeriesOf(tx, user, id);
  await tx.bedStay.updateMany({ where: { admissionId: id, endedAt: null }, data: { endedAt: new Date() } });
  await tx.patientNurse.updateMany({ where: { admissionId: id, endedAt: null }, data: { endedAt: new Date() } });
  await tx.admission.update({ where: { id }, data: { status: 'CANCELLED', cancelReason } });
  return ended;
}

// -----------------------------------------------------------------------------
// The account
// -----------------------------------------------------------------------------

/** Something from the price list: a dressing, a doctor's round, an X-ray. */
export async function chargeService(user, id, body) {
  await findAdmission(user, id);
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const quantity = readWholeNumber(body.quantity ?? 1, 'Quantity', { min: 1, max: 1000 });
  const serviceId = readId(body.serviceId, 'Choose a service');
  const service = (await listServices(user.hospitalId, { activeOnly: true })).find((item) => item.id === serviceId);
  if (!service) throw ApiError.badRequest('This service is no longer on the price list');
  const [carriedOutById] = await readWorkDoctors(user.hospitalId, [body.carriedOutById]);

  await prisma.$transaction(async (tx) => {
    assertAccountOpen(await lockStay(tx, user, id));
    if (await tx.admissionCharge.count({ where: { admissionId: id, requestKey } })) return; // sent twice
    await addCharges(tx, user, id, [{ kind: 'SERVICE', serviceId, description: service.name, quantity, unitPrice: service.price, carriedOutById }], { requestKey });
  });
  return openAdmission(user, id);
}

/** Medicines are taken back by the pharmacy and tests cancelled on their order, so that stock and samples follow. */
export async function cancelService(user, id, chargeId, body) {
  await findAdmission(user, id);
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await prisma.$transaction(async (tx) => {
    assertAccountOpen(await lockStay(tx, user, id));
    if (!(await cancelCharges(tx, user, { id: chargeId, admissionId: id, kind: 'SERVICE' }, reason))) {
      throw ApiError.conflict('This can no longer be taken off the account.', { code: 'NOT_CANCELLABLE' });
    }
  });
  return openAdmission(user, id);
}

/**
 * The final bill, which frees the bed. The doctor must have written the discharge
 * summary. If a final bill was refunded because it was wrong, this makes the new one.
 */
export async function dischargePatient(user, id, payment) {
  let left = null;
  let blood = null;
  const bill = await oncePerPayment(user, payment, {
    repeated: (earlier) => earlier,
    write: async () => {
      let surgeries = [];
      const readLines = async (db, until) => accountLines(await db.admission.findUnique({ where: { id }, select: accountSelect }), until);
      const admission = await findAdmission(user, id, { status: true, paidBillId: true, readyAt: true, patientId: true });
      assertPayable(admission);
      const lines = await readLines(prisma, new Date());
      const prepared = await prepareBill(user, { patientId: admission.patientId, admissionId: id, otherLines: lines, payment });

      const billId = await prisma.$transaction(async (tx) => {
        await startBill(tx, prepared);
        await tx.$queryRaw`SELECT id FROM patients WHERE id = ${admission.patientId} FOR NO KEY UPDATE`; // before the stay: blood is asked for in this order
        const stay = await lockStay(tx, user, id);
        assertPayable(stay);
        const now = new Date(); // after the lock: the patient may have been moved a moment ago
        // Nothing may have been added or taken off since the total was worked out, nor a day begun.
        if (JSON.stringify(await readLines(tx, now)) !== JSON.stringify(lines)) {
          throw ApiError.conflict('Something was just added to or taken off this account. Check the new total.', { code: 'TOTAL_CHANGED' });
        }
        if (stay.status === 'ADMITTED') {
          surgeries = await endSurgeriesOf(tx, user, id);
          blood = await endBloodOf(tx, user, admission.patientId, 'has left the hospital');
          const current = await tx.bedStay.findFirst({ where: { admissionId: id, endedAt: null }, select: { bedId: true } });
          await tx.bedStay.updateMany({ where: { admissionId: id, endedAt: null }, data: { endedAt: now } });
          if (current) left = await bedLeft(tx, user, current.bedId);
          await tx.patientNurse.updateMany({ where: { admissionId: id, endedAt: null }, data: { endedAt: now } });
          await tx.admission.update({ where: { id }, data: { status: 'DISCHARGED', dischargedAt: now, dischargedById: user.id, openAtLeaving: await openSteps(tx, id) } });
        }
        const newId = await issueBill(tx, prepared);
        await tx.admission.update({ where: { id }, data: { paidBillId: newId } });
        return newId;
      });
      await tellCancelled(user, surgeries);
      if (blood) await tellBloodEnded(user, blood);
      return { id: billId };
    },
  });
  await tellCleaners(user, left);
  return { bill: await getBill(user, bill.id), admission: await openAdmission(user, id) };
}

function assertPayable(admission) {
  assertAccountOpen(admission);
  if (!admission.readyAt) {
    throw ApiError.conflict('The doctor has not written the discharge summary yet.', { code: 'NO_SUMMARY' });
  }
}
