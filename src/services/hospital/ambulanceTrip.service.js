import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { sayMoment } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readId, readMoment, readPhone, readText } from '../../utils/readBody.js';
import { isMarkedNo } from '../../utils/search.js';
import { isOut } from './ambulance.service.js';
import { getBill, issueBill, oncePerPayment, prepareBill, startBill } from './bill.service.js';
import { getPatient, searchPatients } from './patient.service.js';

/**
 * Calls for an ambulance, from the phone ringing until the vehicle is back. An ambulance
 * goes on one trip at a time; the database has the last word on that.
 */

const LISTS = {
  OPEN: isOut,
  DONE: { backAt: { not: null }, cancelledAt: null },
  CANCELLED: { cancelledAt: { not: null } },
};

const tripSelect = {
  id: true, driverName: true, callerName: true, callerPhone: true, pickUp: true, destination: true, comesHere: true, patientName: true, note: true,
  askedAt: true, leftAt: true, reachedAt: true, backAt: true, cancelledAt: true, cancelReason: true,
  ambulance: { select: { id: true, plateNo: true, driverPhone: true } },
  patient: { select: { id: true, patientNo: true, name: true, phone: true } },
  paidBill: { select: { id: true, billNo: true, total: true } },
  createdBy: { select: { name: true } },
  cancelledBy: { select: { name: true } },
  emergencyVisits: { select: { id: true, emergencyNo: true }, orderBy: { id: 'asc' } },
};

/** Where it stands: ASKED (no ambulance yet), READY (one chosen), OUT (left), REACHED, DONE or CANCELLED. */
function stateOf({ ambulance, leftAt, reachedAt, backAt, cancelledAt }) {
  if (cancelledAt) return 'CANCELLED';
  if (backAt) return 'DONE';
  if (reachedAt) return 'REACHED';
  if (leftAt) return 'OUT';
  return ambulance ? 'READY' : 'ASKED';
}

const toTrip = ({ paidBill, createdBy, cancelledBy, ...trip }) => ({
  ...trip,
  state: stateOf(trip),
  paidBill: paidBill && { ...paidBill, total: Number(paidBill.total) },
  createdBy: createdBy.name,
  cancelledBy: cancelledBy?.name ?? null,
});

/** Open ones as they came in, the others latest first. */
export async function listTrips(hospitalId, query) {
  const list = Object.hasOwn(LISTS, query.list ?? '') ? query.list : 'OPEN';
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : '';
  const contains = { contains: search, mode: 'insensitive' };
  const found = search ? { OR: [{ callerName: contains }, { callerPhone: contains }, { pickUp: contains }, { destination: contains }, { patientName: contains }, { patient: { name: contains } }, ...(isMarkedNo(search) ? [{ patient: searchPatients({ search }) }] : []), { ambulance: { plateNo: contains } }] } : {};
  const where = { AND: [{ hospitalId }, LISTS[list], found] };
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.ambulanceTrip.count({ where }),
      find: (range) => prisma.ambulanceTrip.findMany({ where, ...range, select: tripSelect, orderBy: list === 'OPEN' ? [{ askedAt: 'asc' }, { id: 'asc' }] : [{ askedAt: 'desc' }, { id: 'desc' }] }),
    }),
    ...Object.values(LISTS).map((only) => prisma.ambulanceTrip.count({ where: { hospitalId, ...only } })),
  ]);
  return { list, ...page, rows: page.rows.map(toTrip), counts: Object.fromEntries(Object.keys(LISTS).map((key, i) => [key, counts[i]])) };
}

const notFound = () => ApiError.notFound('Ambulance trip not found');

export async function getTrip(hospitalId, id) {
  const trip = await prisma.ambulanceTrip.findFirst({ where: { id, hospitalId }, select: tripSelect });
  if (!trip) throw notFound();
  return toTrip(trip);
}

const SLIP = 60 * 1000; // clocks differ a little

function readTime(raw, label) {
  if (!raw) return new Date();
  const moment = readMoment(raw, label);
  const now = Date.now();
  if (moment.getTime() > now + SLIP) throw ApiError.badRequest(`${label} can't be in the future`);
  return new Date(Math.min(moment.getTime(), now));
}

async function readDetails(hospitalId, body) {
  const patient = body.patientId ? await getPatient(hospitalId, readId(body.patientId, 'Choose a patient')) : null;
  return {
    callerName: readText(body, 'callerName', 'Who asked', { maxLength: 120, required: true }),
    callerPhone: readPhone({ phone: body.callerPhone }),
    pickUp: readText(body, 'pickUp', 'Where to pick up', { maxLength: 255, required: true }),
    destination: readText(body, 'destination', 'Where to go', { maxLength: 255, required: true }),
    comesHere: body.comesHere === true,
    patientId: patient?.id ?? null,
    patientName: patient ? null : readText(body, 'patientName', 'The patient', { maxLength: 120 }),
    note: readText(body, 'note', 'The note', { maxLength: 255 }),
  };
}

/** A call: `ambulanceId` too if one is chosen at once. Sent twice, it counts once. */
export async function addTrip(user, body) {
  const { hospitalId } = user;
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const findRepeated = () => prisma.ambulanceTrip.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { id: true } });
  const repeated = await findRepeated();
  if (repeated) return repeated.id;
  const data = { ...(await readDetails(hospitalId, body)), askedAt: readTime(body.askedAt, 'The time of the call'), hospitalId, requestKey, createdById: user.id };
  const ambulanceId = body.ambulanceId ? readId(body.ambulanceId, 'Choose an ambulance') : null;
  try {
    return await prisma.$transaction(async (tx) => {
      const chosen = ambulanceId ? await takeAmbulance(tx, hospitalId, ambulanceId) : {};
      const { id } = await tx.ambulanceTrip.create({ data: { ...data, ...chosen }, select: { id: true } });
      return id;
    });
  } catch (error) {
    const winner = error.code === 'P2002' || error instanceof ApiError ? await findRepeated() : null;
    if (winner) return winner.id;
    throw error;
  }
}

/** An ambulance that can go now, locked, as a trip's columns. `exceptTripId` is the trip it is for. */
async function takeAmbulance(tx, hospitalId, id, exceptTripId = 0) {
  await tx.$queryRaw`SELECT id FROM ambulances WHERE id = ${id} AND hospital_id = ${hospitalId} FOR UPDATE`;
  const ambulance = await tx.ambulance.findFirst({ where: { id, hospitalId }, select: { plateNo: true, driverName: true, isInService: true, trips: { where: { ...isOut, id: { not: exceptTripId } }, select: { id: true } } } });
  if (!ambulance) throw ApiError.notFound('Ambulance not found');
  if (!ambulance.isInService) throw ApiError.conflict(`${ambulance.plateNo} is not in service.`, { code: 'NOT_IN_SERVICE' });
  if (ambulance.trips.length) throw ApiError.conflict(`${ambulance.plateNo} is on another trip.`, { code: 'AMBULANCE_OUT' });
  return { ambulanceId: id, driverName: ambulance.driverName };
}

/** `write(tx, trip)` with the trip locked. */
async function withTrip(user, id, write, { isOpen = true } = {}) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM ambulance_trips WHERE id = ${id} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
    const trip = await tx.ambulanceTrip.findFirst({
      where: { id, hospitalId: user.hospitalId },
      select: { ambulanceId: true, patientId: true, askedAt: true, leftAt: true, reachedAt: true, backAt: true, cancelledAt: true, paidBillId: true, emergencyVisits: { select: { patientId: true }, take: 1 } },
    });
    if (!trip) throw notFound();
    if (trip.cancelledAt) throw ApiError.conflict('This trip was cancelled.', { code: 'CANCELLED' });
    if (isOpen && trip.backAt) throw ApiError.conflict('This trip is over.', { code: 'DONE' });
    await write(tx, trip);
  });
}

/** Who asked, where to, and who the patient is, which is often known later. */
export async function changeTrip(user, id, body) {
  await getTrip(user.hospitalId, id);
  const data = await readDetails(user.hospitalId, body);
  await withTrip(user, id, (tx, trip) => {
    if (trip.paidBillId && data.patientId !== trip.patientId) throw ApiError.conflict('This trip was paid for this patient. Refund the bill first.', { code: 'PAID' });
    return tx.ambulanceTrip.update({ where: { id }, data });
  }, { isOpen: false });
}

/** Which ambulance goes, or another one as long as none has left. */
export async function chooseAmbulance(user, id, body) {
  const ambulanceId = readId(body.ambulanceId, 'Choose an ambulance');
  await withTrip(user, id, async (tx, trip) => {
    if (trip.leftAt) throw ApiError.conflict('The ambulance has already left.', { code: 'HAS_LEFT' });
    await tx.ambulanceTrip.update({ where: { id }, data: await takeAmbulance(tx, user.hospitalId, ambulanceId, id) });
  });
}

/** In this order. `needs` is what must have happened before, `next` what can't have yet. */
const STEPS = {
  LEFT: { field: 'leftAt', label: 'The time it left', needs: 'askedAt', next: ['reachedAt', 'backAt'] },
  REACHED: { field: 'reachedAt', label: 'The time it got there', needs: 'leftAt', next: ['backAt'] },
  BACK: { field: 'backAt', label: 'The time it was back', needs: 'leftAt', next: [] },
};

/** `{ step, at }`, now if no time is given. The latest one can be put right by sending it again: the answer, which the audit log keeps, says what stood there. */
export async function writeTime(user, id, body) {
  const { field, label, needs, next } = STEPS[readChoice(body.step, Object.keys(STEPS), 'Choose what happened')];
  const at = readTime(body.at, label);
  let was = null;
  await withTrip(user, id, async (tx, trip) => {
    was = trip[field];
    if (field === 'leftAt' && !trip.ambulanceId) throw ApiError.conflict('Choose an ambulance first.', { code: 'NO_AMBULANCE' });
    if (!trip[needs]) throw ApiError.conflict('The ambulance has not left yet.', { code: 'NOT_LEFT' });
    if (next.some((later) => trip[later])) throw ApiError.conflict('What came after this is already written down.', { code: 'TOO_LATE' });
    const before = field === 'backAt' ? (trip.reachedAt ?? trip.leftAt) : trip[needs];
    if (at < before) throw ApiError.badRequest(`${label} is before the step ahead of it`);
    await tx.ambulanceTrip.update({ where: { id }, data: { [field]: at } });
  });
  return was ? { message: `${label} changed. It was ${sayMoment(was)}` } : undefined;
}

/** Not needed any more. One that has already gone out for nothing can be cancelled on the way too. */
export async function cancelTrip(user, id, body) {
  const cancelReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await withTrip(user, id, async (tx, trip) => {
    if (trip.emergencyVisits.length) throw ApiError.conflict('This ambulance has brought a patient.', { code: 'HAS_PATIENT' });
    await tx.ambulanceTrip.update({ where: { id }, data: { cancelReason, cancelledAt: new Date(), cancelledById: user.id } });
  });
}

/** The charge, from the price list, on an ordinary bill: `payment` as in prepareBill(). Only for a registered patient. */
export async function payTrip(user, id, payment) {
  const { patient, state } = await getTrip(user.hospitalId, id);
  return oncePerPayment(user, payment, {
    repeated: (earlier) => earlier,
    write: async () => {
      if (!patient) throw ApiError.conflict('Say who the patient is first. A bill needs a registered patient.', { code: 'NO_PATIENT' });
      if (state === 'ASKED' || state === 'READY') throw ApiError.conflict('The ambulance has not left yet.', { code: 'NOT_LEFT' });
      const prepared = await prepareBill(user, { patientId: patient.id, payment });
      const billId = await prisma.$transaction(async (tx) => {
        await startBill(tx, prepared);
        await tx.$queryRaw`SELECT id FROM ambulance_trips WHERE id = ${id} FOR UPDATE`;
        const now = await tx.ambulanceTrip.findUnique({ where: { id }, select: { patientId: true, paidBillId: true, cancelledAt: true } });
        if (now.paidBillId) throw ApiError.conflict('This trip has already been paid for.', { code: 'ALREADY_PAID' });
        if (now.cancelledAt || now.patientId !== patient.id) throw ApiError.conflict('This trip has just changed. Look at it again.', { code: 'CHANGED' });
        const newId = await issueBill(tx, prepared);
        await tx.ambulanceTrip.update({ where: { id }, data: { paidBillId: newId } });
        return newId;
      });
      return getBill(user, billId);
    },
  });
}
