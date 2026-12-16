import { FluidKind, MedicineOutcome, NursingNoteKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { nextDose } from '../../utils/doseTimes.js';
import { localDay } from '../../utils/localTime.js';
import { isId, readChoice, readId, readMoment, readText, readWholeNumber } from '../../utils/readBody.js';
import { findAdmission } from './admissionView.service.js';
import { lookUp } from './medicineSafety.service.js';
import { assertAdmitted, lockStay } from './stayAccount.service.js';
import { askWitness, listColleagues } from './witness.service.js';

/**
 * The ward chart of a hospital stay: medicines given, fluids in and out, nursing
 * notes and care plans. Entries are only added. One made by mistake is cancelled
 * and stays to be seen, and nothing is written for someone who has gone home.
 */

const ENTRIES = 100;
const RECENT_MINUTES = 60;
const CLOCK_SLACK_MS = 2 * 60 * 1000; // a screen's clock may run a little ahead
const CHECKERS = ['DOCTOR', 'NURSE', 'PHARMACIST']; // who may check a high-alert dose
const FLUIDS_IN = ['ORAL', 'DRIP', 'BLOOD', 'TUBE', 'OTHER_IN'];

const name = { select: { name: true } };
const entrySelect = { id: true, createdAt: true, cancelledAt: true, cancelReason: true, recordedBy: name };
const toEntry = ({ recordedBy, ...entry }) => ({ ...entry, recordedBy: recordedBy.name });

/** When readings are due next: `readingsEvery` hours after the last ones, or since admission. Null without a schedule. */
export const nextReading = ({ readingsEvery, admittedAt }, lastAt) =>
  readingsEvery ? new Date((lastAt ?? admittedAt).getTime() + readingsEvery * 60 * 60 * 1000) : null;

/** Medicines ordered for the stay: on its rounds, and at the visit it began with. What a patient takes home is not given here. */
export const orderedFor = ({ id, appointmentId }) => ({
  consultation: { finishedAt: { not: null }, OR: [{ admissionId: id, kind: 'ROUND' }, ...(appointmentId ? [{ appointmentId }] : [])] },
});

/**
 * When each medicine of a stay is due next: `Map(id → { dueAt, isLate })`, without
 * those that can't be told. `medicines` come newest order first, each with `lastAt`,
 * its last entry of any kind. Ordered again, only the newest order counts.
 */
export function dosesDue(medicines, admittedAt) {
  const due = new Map();
  const seen = new Set();
  for (const { id, name: medicine, frequency, duration, orderedAt, lastAt, isStopped, isTimeCritical } of medicines) {
    const key = medicine.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const next = isStopped ? null : nextDose({ frequency, duration, orderedAt: orderedAt > admittedAt ? orderedAt : admittedAt, lastAt, isTimeCritical });
    if (next) due.set(id, next);
  }
  return due;
}

export async function getChart(user, id) {
  const stay = await findAdmission(user, id, { id: true, status: true, appointmentId: true, admittedAt: true, readingsEvery: true });
  const [medicines, given, fluids, notes, plans, lastReading] = await Promise.all([
    prisma.prescribedMedicine.findMany({
      where: orderedFor(stay),
      select: {
        id: true, medicineId: true, name: true, dose: true, frequency: true, duration: true, instructions: true,
        consultation: { select: { finishedAt: true, doctor: name } },
        stop: { select: { reason: true, stoppedAt: true, stoppedBy: name } },
      },
      orderBy: [{ consultationId: 'desc' }, { position: 'asc' }],
    }),
    prisma.wardMedicine.findMany({
      where: { admissionId: id },
      select: { ...entrySelect, prescribedId: true, outcome: true, dose: true, note: true, givenAt: true, needsCheck: true, checkedBy: name },
      orderBy: [{ givenAt: 'desc' }, { id: 'desc' }],
      take: ENTRIES * 3,
    }),
    prisma.fluidEntry.findMany({ where: { admissionId: id }, select: { ...entrySelect, kind: true, amountMl: true, measuredAt: true }, orderBy: [{ measuredAt: 'desc' }, { id: 'desc' }] }),
    prisma.nursingNote.findMany({ where: { admissionId: id }, select: { id: true, kind: true, text: true, createdAt: true, writtenBy: name }, orderBy: { id: 'desc' }, take: ENTRIES }),
    prisma.carePlan.findMany({
      where: { admissionId: id },
      select: { id: true, problem: true, goal: true, actions: true, outcome: true, createdAt: true, endedAt: true, startedBy: name, endedBy: name },
      orderBy: { id: 'desc' },
    }),
    prisma.vitalSigns.findFirst({ where: { admissionId: id }, select: { createdAt: true }, orderBy: { id: 'desc' } }),
  ]);

  const isHere = stay.status === 'ADMITTED';
  const safety = await lookUp(user.hospitalId, medicines);
  const timeCritical = new Set(medicines.filter((medicine, i) => safety[i].isTimeCritical).map((medicine) => medicine.id));
  const highAlert = new Set(medicines.filter((medicine, i) => safety[i].isHighAlert).map((medicine) => medicine.id));
  const lastAt = new Map();
  for (const entry of given) if (!entry.cancelledAt && !lastAt.has(entry.prescribedId)) lastAt.set(entry.prescribedId, entry.givenAt);
  const due = isHere
    ? dosesDue(medicines.map(({ consultation, stop, ...medicine }) => ({ ...medicine, orderedAt: consultation.finishedAt, isStopped: Boolean(stop), lastAt: lastAt.get(medicine.id), isTimeCritical: timeCritical.has(medicine.id) })), stay.admittedAt)
    : new Map();

  return {
    admissionId: id,
    isHere,
    readingsEvery: stay.readingsEvery,
    nextReadingAt: nextReading(stay, lastReading?.createdAt),
    // Who can check a high-alert dose; asked for only when there is one.
    checkers: isHere && highAlert.size ? await listColleagues(user, CHECKERS) : [],
    medicines: medicines.map(({ consultation, stop, medicineId: _medicineId, ...medicine }) => ({
      ...medicine,
      isHighAlert: highAlert.has(medicine.id),
      isTimeCritical: timeCritical.has(medicine.id),
      orderedBy: consultation.doctor.name,
      orderedAt: consultation.finishedAt,
      stop: stop && { ...stop, stoppedBy: stop.stoppedBy.name },
      due: due.get(medicine.id) ?? null,
      entries: given.filter((entry) => entry.prescribedId === medicine.id).map(({ checkedBy, ...entry }) => ({ ...toEntry(entry), checkedBy: checkedBy?.name ?? null })),
    })),
    fluidDays: addUpFluids(fluids),
    fluids: fluids.slice(0, ENTRIES).map(toEntry),
    notes: notes.map(({ writtenBy, ...note }) => ({ ...note, writtenBy: writtenBy.name })),
    plans: plans.map(({ startedBy, endedBy, ...plan }) => ({ ...plan, startedBy: startedBy.name, endedBy: endedBy?.name ?? null })),
  };
}

/** `[{ day, in, out, balance }]` in ml, newest day first. Cancelled entries don't count. */
function addUpFluids(entries) {
  const days = new Map();
  for (const { kind, amountMl, measuredAt, cancelledAt } of entries) {
    if (cancelledAt) continue;
    const day = localDay(measuredAt);
    const sums = days.get(day) ?? { day, in: 0, out: 0 };
    sums[FLUIDS_IN.includes(kind) ? 'in' : 'out'] += amountMl;
    days.set(day, sums);
  }
  return [...days.values()].map((row) => ({ ...row, balance: row.in - row.out }));
}

/** Write to the chart of someone who is here. An entry sent twice (the same `requestKey`) is written once. */
async function writeEntry(user, id, model, body, write) {
  await findAdmission(user, id);
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  await prisma.$transaction(async (tx) => {
    const stay = await lockStay(tx, user, id);
    if (await tx[model].count({ where: { admissionId: id, requestKey } })) return;
    assertAdmitted(stay);
    const data = await write(tx);
    await tx[model].create({ data: { ...data, requestKey, hospitalId: user.hospitalId, admissionId: id } });
  });
  return getChart(user, id);
}

/** A time during the stay, up to now. Now, when none is sent. */
async function readTime(tx, id, raw, label) {
  const now = Date.now();
  const moment = raw === undefined || raw === null || raw === '' ? new Date(now) : readMoment(raw, label);
  const { admittedAt } = await tx.admission.findUnique({ where: { id }, select: { admittedAt: true } });
  if (moment.getTime() > now + CLOCK_SLACK_MS) throw ApiError.badRequest(`${label} can't be in the future`);
  if (moment.getTime() < admittedAt.getTime() - CLOCK_SLACK_MS) throw ApiError.badRequest(`${label} is before the patient was admitted`);
  return moment;
}

/**
 * A dose given, held or refused. A medicine the doctor stopped can't be given, and
 * one given within the last hour only with `again: true`: two nurses may each
 * think it is theirs to give. A high-alert medicine is checked by a colleague
 * (`witnessId`, `witnessPassword`); `notChecked: true` when nobody else was there,
 * and then the note says so.
 */
export async function recordMedicine(user, id, body) {
  const prescribedId = readId(body.prescribedId, 'Choose a medicine');
  const outcome = readChoice(body.outcome, Object.values(MedicineOutcome), 'Say whether it was given');
  const dose = readText(body, 'dose', 'Dose', { maxLength: 120 });
  const note = readText(body, 'note', outcome === 'GIVEN' ? 'Note' : 'Why it was not given', { maxLength: 255, required: outcome !== 'GIVEN' });
  const check = outcome === 'GIVEN' ? await readCheck(user, id, prescribedId, body, note) : {};

  return writeEntry(user, id, 'wardMedicine', body, async (tx) => {
    const { appointmentId } = await tx.admission.findUnique({ where: { id }, select: { appointmentId: true } });
    const medicine = await tx.prescribedMedicine.findFirst({
      where: { id: prescribedId, ...orderedFor({ id, appointmentId }) },
      select: { name: true, dose: true, stop: { select: { stoppedAt: true } } },
    });
    if (!medicine) throw ApiError.badRequest('This medicine was not ordered for this stay');
    const givenAt = await readTime(tx, id, body.givenAt, 'The time');
    if (outcome === 'GIVEN') {
      if (medicine.stop && givenAt > medicine.stop.stoppedAt) throw ApiError.conflict(`The doctor has stopped ${medicine.name}.`, { code: 'STOPPED' });
      const last = await tx.wardMedicine.findFirst({
        where: { admissionId: id, prescribedId, outcome: 'GIVEN', cancelledAt: null },
        select: { givenAt: true, recordedBy: name },
        orderBy: { givenAt: 'desc' },
      });
      const minutes = last && Math.round(Math.abs(givenAt - last.givenAt) / 60_000);
      if (last && minutes < RECENT_MINUTES && body.again !== true) {
        throw ApiError.conflict(`${last.recordedBy.name} gave ${medicine.name} ${minutes ? `${minutes} minutes` : 'less than a minute'} from this time. Give it again?`, { code: 'GIVEN_RECENTLY' });
      }
    }
    return { prescribedId, outcome, dose: dose ?? (outcome === 'GIVEN' ? medicine.dose : null), note, givenAt, ...check, recordedById: user.id };
  });
}

/** Who checked this dose, if it has to be checked. Outside the transaction: a password takes a moment. */
async function readCheck(user, id, prescribedId, body, note) {
  const { appointmentId } = await findAdmission(user, id, { id: true, appointmentId: true });
  const medicine = await prisma.prescribedMedicine.findFirst({ where: { id: prescribedId, ...orderedFor({ id, appointmentId }) }, select: { medicineId: true, name: true } });
  if (!medicine || !(await lookUp(user.hospitalId, [medicine]))[0].isHighAlert) return {};
  if (body.notChecked === true) {
    if (!note) throw ApiError.badRequest('Write in the note why nobody could check it');
    return { needsCheck: true };
  }
  const missing = `${medicine.name} is a high-alert medicine. A colleague checks the medicine, the dose and the patient, and types their own password.`;
  return { needsCheck: true, checkedById: await askWitness(user, body, { roles: CHECKERS, missing }) };
}

/** The doctor ends a medicine before its time. */
export async function stopMedicine(user, id, body) {
  const stay = await findAdmission(user, id, { id: true, appointmentId: true });
  const prescribedId = readId(body.prescribedId, 'Choose a medicine');
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, id));
    const medicine = await tx.prescribedMedicine.findFirst({ where: { id: prescribedId, ...orderedFor(stay) }, select: { stop: { select: { stoppedAt: true } } } });
    if (!medicine) throw ApiError.badRequest('This medicine was not ordered for this stay');
    if (!medicine.stop) await tx.medicineStop.create({ data: { prescribedId, reason, stoppedById: user.id } });
  });
  return getChart(user, id);
}

export function recordFluid(user, id, body) {
  const kind = readChoice(body.kind, Object.values(FluidKind), 'Choose what went in or came out');
  const amountMl = readWholeNumber(body.amountMl, 'Amount (ml)', { min: 1, max: 10_000 });
  return writeEntry(user, id, 'fluidEntry', body, async (tx) => ({ kind, amountMl, measuredAt: await readTime(tx, id, body.measuredAt, 'The time'), recordedById: user.id }));
}

export function writeNursingNote(user, id, body) {
  const kind = readChoice(body.kind ?? 'NOTE', Object.values(NursingNoteKind), 'Choose what kind of note it is');
  const text = readText(body, 'text', 'The note', { maxLength: 4000, required: true });
  return writeEntry(user, id, 'nursingNote', body, () => ({ kind, text, writtenById: user.id }));
}

export function startCarePlan(user, id, body) {
  const data = {
    problem: readText(body, 'problem', 'The problem', { maxLength: 255, required: true }),
    goal: readText(body, 'goal', 'The goal', { maxLength: 255 }),
    actions: readText(body, 'actions', 'What to do', { maxLength: 1000, required: true }),
  };
  return writeEntry(user, id, 'carePlan', body, () => ({ ...data, startedById: user.id }));
}

/** Close one row of this stay's chart, once. */
async function closeEntry(user, id, model, entryId, marker, data, gone) {
  await findAdmission(user, id);
  if (!isId(entryId)) throw ApiError.notFound(gone);
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, id));
    const { count } = await tx[model].updateMany({ where: { id: entryId, admissionId: id, [marker]: null }, data: { [marker]: new Date(), ...data } });
    if (!count) throw ApiError.notFound(gone);
  });
  return getChart(user, id);
}

const mistake = (user, body) => ({ cancelledById: user.id, cancelReason: readText(body, 'reason', 'What was wrong', { maxLength: 255, required: true }) });

export const cancelMedicine = (user, id, entryId, body) =>
  closeEntry(user, id, 'wardMedicine', entryId, 'cancelledAt', mistake(user, body), 'This entry was not found, or is already cancelled');

export const cancelFluid = (user, id, entryId, body) =>
  closeEntry(user, id, 'fluidEntry', entryId, 'cancelledAt', mistake(user, body), 'This entry was not found, or is already cancelled');

export const endCarePlan = (user, id, planId, body) =>
  closeEntry(user, id, 'carePlan', planId, 'endedAt', { endedById: user.id, outcome: readText(body, 'outcome', 'How it turned out', { maxLength: 255, required: true }) }, 'This care plan was not found, or has already ended');

/** How often readings are due: every 1 to 24 hours, or null for no schedule. */
export async function setReadings(user, id, body) {
  await findAdmission(user, id);
  const readingsEvery = body.hours === null ? null : readWholeNumber(body.hours, 'Hours between readings', { min: 1, max: 24 });
  await prisma.$transaction(async (tx) => {
    assertAdmitted(await lockStay(tx, user, id));
    await tx.admission.update({ where: { id }, data: { readingsEvery } });
  });
  return getChart(user, id);
}
