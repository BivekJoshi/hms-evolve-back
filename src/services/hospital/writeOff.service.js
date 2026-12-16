import { Prisma, WriteOffKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readPastDay, readText, readWholeNumber } from '../../utils/readBody.js';
import { needWitness, WITNESS_ROLES } from './controlled.service.js';
import { hold, lockOwnBatch, takeHeld } from './stock.service.js';
import { askWitness, listColleagues } from './witness.service.js';

/**
 * Medicines that can't be sold: expired, broken, called back, stolen. One person
 * puts them aside, and from then on they aren't given out. Someone else approves
 * it, beside them with their own password or later from the list, and only then do
 * they leave the stock. What became of them is written down at the end.
 */

/** Nothing is left to burn or to send back. */
const GONE = ['MISSING'];

/** Nobody else works here who could approve it, as in a clinic with one person. */
const isAlone = async (user) => (await listColleagues(user, WITNESS_ROLES)).length === 0;

const alreadyDecided = () => ApiError.conflict('Someone already decided this.', { code: 'ALREADY_DECIDED' });

/** Take what a waiting write-off holds out of the stock. `approverId` is null for someone who works alone. */
async function settle(tx, batch, writeOff, approverId) {
  const raisedBy = { id: writeOff.createdById, hospitalId: writeOff.hospitalId };
  const movementId = await takeHeld(tx, raisedBy, batch, { quantity: writeOff.quantity, reason: writeOff.reason, witnessId: approverId });
  await tx.writeOff.update({ where: { id: writeOff.id }, data: { status: 'APPROVED', decidedAt: new Date(), decidedById: approverId, movementId } });
}

/** The batch of a write-off nobody has decided yet, locked. The lock makes two people deciding it take turns. */
async function lockWaiting(tx, user, { id, batchId }) {
  const batch = await lockOwnBatch(tx, user, batchId);
  const { status } = await tx.writeOff.findUnique({ where: { id }, select: { status: true } });
  if (status !== 'WAITING') throw alreadyDecided();
  return batch;
}

/**
 * Put some of a batch aside: `{ kind, quantity, reason, requestKey }`. With a
 * colleague's `witnessId` and `witnessPassword` it leaves the stock at once; a
 * controlled medicine always needs that. Answers whether it did.
 */
export async function raiseWriteOff(user, batchId, body) {
  const { hospitalId } = user;
  const found = await prisma.stockBatch.findFirst({ where: { id: batchId, hospitalId }, select: { medicineId: true, expiresOn: true } });
  if (!found) throw ApiError.notFound('Batch not found');
  const kind = readChoice(body.kind, Object.values(WriteOffKind), 'Say what happened to them');
  const quantity = readWholeNumber(body.quantity, 'Quantity', { min: 1, max: 1_000_000 });
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  if (kind === 'EXPIRED' && fromDateColumn(found.expiresOn) >= localDay()) throw ApiError.badRequest("This batch hasn't expired yet");

  const findRepeated = () => prisma.writeOff.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: { status: true } });
  const repeated = await findRepeated();
  if (repeated) return repeated.status === 'APPROVED';

  let witnessId = await needWitness(user, [found.medicineId], body);
  if (!witnessId && body.witnessId) witnessId = await askWitness(user, body, { roles: WITNESS_ROLES, missing: 'The colleague has to type their own password' });
  const isSettled = Boolean(witnessId) || (await isAlone(user));
  try {
    await prisma.$transaction(async (tx) => {
      const batch = await lockOwnBatch(tx, user, batchId);
      const free = batch.quantity - batch.held;
      if (quantity > free) {
        throw ApiError.conflict(batch.held ? `Only ${free} are left in this batch. ${batch.held} are already put aside.` : `Only ${free} are left in this batch.`, { code: 'OUT_OF_STOCK' });
      }
      await hold(tx, batch, quantity);
      const writeOff = await tx.writeOff.create({ data: { hospitalId, batchId, kind, quantity, reason, requestKey, createdById: user.id } });
      if (isSettled) await settle(tx, batch, writeOff, witnessId);
    });
  } catch (error) {
    // The same one sent twice at once: the first may have taken the last of them.
    const winner = error.code === 'P2002' || error instanceof ApiError ? await findRepeated() : null;
    if (!winner) throw error;
    return winner.status === 'APPROVED';
  }
  return isSettled;
}

async function findWriteOff(user, id) {
  const writeOff = await prisma.writeOff.findFirst({ where: { id, hospitalId: user.hospitalId } });
  if (!writeOff) throw ApiError.notFound('Write-off not found');
  return writeOff;
}

/** Approved by whoever is signed in, which for a controlled medicine makes them the witness. */
export async function approveWriteOff(user, id) {
  const writeOff = await findWriteOff(user, id);
  if (writeOff.status !== 'WAITING') throw alreadyDecided();
  const isOwn = writeOff.createdById === user.id;
  if (isOwn && !(await isAlone(user))) throw ApiError.forbidden('Someone else has to approve what you put aside.', { code: 'NEEDS_SOMEONE_ELSE' });
  await prisma.$transaction(async (tx) => settle(tx, await lockWaiting(tx, user, writeOff), writeOff, isOwn ? null : user.id));
}

/** They can be sold after all, or it was a mistake: back on the shelf. Whoever put them aside may do this too. */
export async function refuseWriteOff(user, id, body) {
  const refuseReason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  const writeOff = await findWriteOff(user, id);
  await prisma.$transaction(async (tx) => {
    const batch = await lockWaiting(tx, user, writeOff);
    await tx.writeOff.update({ where: { id }, data: { status: 'REFUSED', decidedAt: new Date(), decidedById: user.id, refuseReason } });
    await hold(tx, batch, -writeOff.quantity);
  });
}

/** How they were destroyed, or who took them back: `{ day, how, certificateNo }`. */
export async function recordDisposal(user, id, body) {
  const writeOff = await findWriteOff(user, id);
  const day = readPastDay(body, 'day', 'The day');
  if (!day) throw ApiError.badRequest('Enter the day');
  const how = readText(body, 'how', 'How', { maxLength: 160, required: true });
  const certificateNo = readText(body, 'certificateNo', 'The number on the paper', { maxLength: 60 });
  if (writeOff.status !== 'APPROVED') throw ApiError.conflict('This has to be approved first.', { code: 'NOT_APPROVED' });
  if (GONE.includes(writeOff.kind)) throw ApiError.conflict('These are missing, so there is nothing left to destroy.', { code: 'NOTHING_LEFT' });
  try {
    await prisma.disposal.create({ data: { writeOffId: id, day: toDateColumn(day), how, certificateNo, recordedById: user.id } });
  } catch (error) {
    if (error.code === 'P2002') throw ApiError.conflict('This was already written down.', { code: 'ALREADY_RECORDED' });
    throw error;
  }
}

// -----------------------------------------------------------------------------
// The list
// -----------------------------------------------------------------------------

const LISTS = {
  WAITING: { status: 'WAITING' },
  TO_DISPOSE: { status: 'APPROVED', kind: { notIn: GONE }, disposal: null },
  ALL: {},
};

const name = { select: { name: true } };
const writeOffSelect = {
  id: true, batchId: true, kind: true, quantity: true, reason: true, status: true, createdAt: true, createdById: true, decidedAt: true, refuseReason: true,
  createdBy: name,
  decidedBy: name,
  movement: { select: { value: true } },
  batch: { select: { batchNo: true, expiresOn: true, medicine: { select: { id: true, name: true, strength: true, form: true, saleRule: true } } } },
  disposal: { select: { day: true, how: true, certificateNo: true, recordedBy: name } },
};

/** `list=WAITING|TO_DISPOSE|ALL`, with how many there are to do. */
export async function listWriteOffs(user, query) {
  const { hospitalId } = user;
  const list = Object.hasOwn(LISTS, query.list ?? '') ? query.list : 'WAITING';
  const where = { hospitalId, ...LISTS[list] };
  const [page, waiting, toDispose, alone] = await Promise.all([
    paginate(query, {
      count: () => prisma.writeOff.count({ where }),
      find: (range) => prisma.writeOff.findMany({ where, ...range, select: writeOffSelect, orderBy: { id: list === 'ALL' ? 'desc' : 'asc' } }),
    }),
    prisma.writeOff.count({ where: { hospitalId, ...LISTS.WAITING } }),
    prisma.writeOff.count({ where: { hospitalId, ...LISTS.TO_DISPOSE } }),
    isAlone(user),
  ]);
  return {
    ...page,
    list,
    counts: { WAITING: waiting, TO_DISPOSE: toDispose },
    rows: page.rows.map(({ batch: { medicine, batchNo, expiresOn }, createdById, createdBy, decidedBy, movement, disposal, ...row }) => ({
      ...row,
      medicine,
      batchNo,
      expiresOn: fromDateColumn(expiresOn),
      value: movement && Math.abs(Number(movement.value)),
      createdBy: createdBy.name,
      decidedBy: decidedBy?.name ?? null,
      canApprove: row.status === 'WAITING' && (createdById !== user.id || alone),
      isToDispose: row.status === 'APPROVED' && !disposal && !GONE.includes(row.kind),
      disposal: disposal && { ...disposal, day: fromDateColumn(disposal.day), recordedBy: disposal.recordedBy.name },
    })),
  };
}

// -----------------------------------------------------------------------------
// Who got a batch
// -----------------------------------------------------------------------------

/** Everyone who was given some of a batch and didn't bring it back, latest first: for when it is called back. */
export async function whoGotBatch(hospitalId, batchId, query) {
  const batch = await prisma.stockBatch.findFirst({
    where: { id: batchId, hospitalId },
    select: { id: true, batchNo: true, expiresOn: true, quantity: true, medicine: { select: { id: true, name: true, strength: true, form: true } } },
  });
  if (!batch) throw ApiError.notFound('Batch not found');
  const given = Prisma.sql`
    FROM dispense_lines l
    JOIN dispenses d ON d.id = l.dispense_id
    LEFT JOIN bills b ON b.id = d.bill_id
    LEFT JOIN refunds r ON r.bill_id = d.bill_id
    LEFT JOIN patients p ON p.id = d.patient_id
    LEFT JOIN admissions a ON a.id = d.admission_id
    WHERE l.batch_id = ${batchId} AND r.id IS NULL
      AND NOT EXISTS (SELECT 1 FROM admission_charges k WHERE k.dispense_id = d.id AND k.cancelled_at IS NOT NULL)`;
  const page = await paginate(query, {
    count: async () => (await prisma.$queryRaw`SELECT COUNT(DISTINCT d.id)::int AS total ${given}`)[0].total,
    find: ({ skip, take }) => prisma.$queryRaw`
      SELECT d.id, SUM(l.quantity)::int AS quantity, d.created_at AS "givenAt", p.id AS "patientId", p.patient_no AS "patientNo",
             COALESCE(p.name, b.customer_name) AS name, p.phone, b.bill_no AS "billNo", a.status = 'ADMITTED' AS "isHere"
      ${given} GROUP BY d.id, p.id, b.id, a.id ORDER BY d.id DESC OFFSET ${skip} LIMIT ${take}`,
  });
  return { batch: { ...batch, expiresOn: fromDateColumn(batch.expiresOn) }, ...page };
}
