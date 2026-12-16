import { Prisma, ReviewResult } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { paginate } from '../../utils/pagination.js';
import { readChoice, readId, readText } from '../../utils/readBody.js';
import { fullName } from './medicine.service.js';

/**
 * What a pharmacist should look at again: things done in spite of a warning, or
 * without a check that was due. Nothing is copied here; the list is read from the
 * records themselves, and a review says what came of looking.
 */

const person = { select: { id: true, name: true } };
const patient = { select: { id: true, patientNo: true, name: true } };
const reviewSelect = { select: { result: true, note: true, createdAt: true, reviewedBy: { select: { name: true } } } };

const KINDS = {
  /** A doctor prescribed in spite of a warning. */
  PRESCRIBED: {
    column: 'consultationId',
    ids: (hospitalId) => Prisma.sql`SELECT c.id, c.finished_at AS at, r.id AS review FROM consultations c LEFT JOIN reviews r ON r.consultation_id = c.id
      WHERE c.hospital_id = ${hospitalId} AND cardinality(c.warnings) > 0 AND c.finished_at IS NOT NULL`,
    read: async (where) =>
      (await prisma.consultation.findMany({
        where,
        select: { id: true, warnings: true, warningReason: true, doctor: person, patient, medicines: { select: { name: true }, orderBy: { position: 'asc' } }, review: reviewSelect },
      })).map(({ warningReason, doctor, medicines, ...row }) => ({ ...row, reason: warningReason, by: doctor, medicines: medicines.map((medicine) => medicine.name) })),
  },
  /** A pharmacist gave it out in spite of a warning. */
  GIVEN_OUT: {
    column: 'dispenseId',
    ids: (hospitalId) => Prisma.sql`SELECT d.id, d.created_at AS at, r.id AS review FROM dispenses d LEFT JOIN reviews r ON r.dispense_id = d.id
      WHERE d.hospital_id = ${hospitalId} AND d.allergy_reason IS NOT NULL`,
    read: async (where) =>
      (await prisma.dispense.findMany({
        where,
        select: { id: true, allergyReason: true, createdBy: person, patient, bill: { select: { customerName: true } }, lines: { select: { medicine: { select: { name: true, strength: true } } } }, review: reviewSelect },
      })).map(({ allergyReason, createdBy, bill, lines, ...row }) => ({
        ...row,
        reason: allergyReason,
        by: createdBy,
        customerName: bill?.customerName ?? null,
        medicines: [...new Set(lines.map(({ medicine }) => fullName(medicine)))],
      })),
  },
  /** A high-alert medicine was given on the ward without a second person checking it. */
  NOT_CHECKED: {
    column: 'wardMedicineId',
    ids: (hospitalId) => Prisma.sql`SELECT w.id, w.given_at AS at, r.id AS review FROM ward_medicines w LEFT JOIN reviews r ON r.ward_medicine_id = w.id
      WHERE w.hospital_id = ${hospitalId} AND w.needs_check AND w.checked_by_id IS NULL AND w.outcome = 'GIVEN' AND w.cancelled_at IS NULL`,
    read: async (where) =>
      (await prisma.wardMedicine.findMany({
        where,
        select: { id: true, dose: true, note: true, recordedBy: person, prescribed: { select: { name: true } }, admission: { select: { patient } }, review: reviewSelect },
      })).map(({ dose, note, recordedBy, prescribed, admission, ...row }) => ({ ...row, reason: note, by: recordedBy, patient: admission.patient, medicines: [[prescribed.name, dose].filter(Boolean).join(', ')] })),
  },
  /** A count of a controlled medicine didn't match the register. */
  COUNTED: {
    column: 'controlledEntryId',
    ids: (hospitalId) => Prisma.sql`SELECT e.id, e.created_at AS at, r.id AS review FROM controlled_entries e JOIN stock_movements m ON m.id = e.movement_id LEFT JOIN reviews r ON r.controlled_entry_id = e.id
      WHERE e.hospital_id = ${hospitalId} AND m.change = 'CORRECTED'`,
    read: async (where) =>
      (await prisma.controlledEntry.findMany({
        where,
        select: { id: true, balance: true, recordedBy: person, medicine: { select: { name: true, strength: true } }, movement: { select: { quantity: true, reason: true } }, review: reviewSelect },
      })).map(({ recordedBy, medicine, movement, ...row }) => ({ ...row, reason: movement.reason, difference: movement.quantity, by: recordedBy, medicines: [fullName(medicine)] })),
  },
};

const toReview = (review) => review && { ...review, reviewedBy: review.reviewedBy.name };

/** Another pharmacist who could look at it instead. */
const othersReview = async (user) => (await prisma.user.count({ where: { hospitalId: user.hospitalId, role: 'PHARMACIST', isActive: true, id: { not: user.id } } })) > 0;

/** `list=OPEN|DONE`, latest first, with how many are open. `kind` leaves out the others. */
export async function listReviews(user, query) {
  const { hospitalId } = user;
  const list = query.list === 'DONE' ? 'DONE' : 'OPEN';
  const names = Object.hasOwn(KINDS, query.kind ?? '') ? [query.kind] : Object.keys(KINDS);
  const all = (kinds) => Prisma.join(kinds.map((name) => Prisma.sql`SELECT ${name} AS kind, x.* FROM (${KINDS[name].ids(hospitalId)}) x`), ' UNION ALL ');
  const wanted = list === 'OPEN' ? Prisma.sql`review IS NULL` : Prisma.sql`review IS NOT NULL`;
  const order = list === 'OPEN' ? Prisma.sql`at DESC, id DESC` : Prisma.sql`review DESC`;
  const count = async (kinds, filter) => (await prisma.$queryRaw`SELECT COUNT(*)::int AS total FROM (${all(kinds)}) y WHERE ${filter}`)[0].total;

  const [page, open, hasOthers] = await Promise.all([
    paginate(query, {
      count: () => count(names, wanted),
      find: async ({ skip, take }) => {
        const found = await prisma.$queryRaw`SELECT kind, id, at FROM (${all(names)}) y WHERE ${wanted} ORDER BY ${order} OFFSET ${skip} LIMIT ${take}`;
        const details = new Map();
        for (const kind of new Set(found.map((row) => row.kind))) {
          const rows = await KINDS[kind].read({ hospitalId, id: { in: found.filter((row) => row.kind === kind).map((row) => row.id) } });
          for (const row of rows) details.set(`${kind}-${row.id}`, row);
        }
        return found.map(({ kind, id, at }) => ({ kind, at, ...details.get(`${kind}-${id}`) }));
      },
    }),
    count(Object.keys(KINDS), Prisma.sql`review IS NULL`),
    othersReview(user),
  ]);
  return {
    ...page,
    list,
    open,
    rows: page.rows.map(({ by, review, ...row }) => ({ ...row, by: by.name, review: toReview(review), canReview: !review && (by.id !== user.id || !hasOthers) })),
  };
}

/** Write what came of looking at it: `{ kind, id, result, note }`. */
export async function writeReview(user, body) {
  const kind = KINDS[readChoice(body.kind, Object.keys(KINDS), 'Open the list again')];
  const id = readId(body.id, 'Open the list again');
  const result = readChoice(body.result, Object.values(ReviewResult), 'Say what came of it');
  const note = readText(body, 'note', 'Note', { maxLength: 500, required: result !== 'FINE' });

  const [found] = await prisma.$queryRaw`SELECT review FROM (${kind.ids(user.hospitalId)}) x WHERE id = ${id}`;
  if (!found) throw ApiError.notFound('This is no longer on the list');
  const alreadyDone = () => ApiError.conflict('Someone already reviewed this.', { code: 'ALREADY_REVIEWED' });
  if (found.review) throw alreadyDone();
  const [{ by }] = await kind.read({ hospitalId: user.hospitalId, id });
  if (by.id === user.id && (await othersReview(user))) throw ApiError.forbidden('Another pharmacist has to review what you did yourself.', { code: 'NEEDS_SOMEONE_ELSE' });
  try {
    await prisma.review.create({ data: { hospitalId: user.hospitalId, [kind.column]: id, result, note, reviewedById: user.id } });
  } catch (error) {
    if (error.code === 'P2002') throw alreadyDone();
    throw error;
  }
}
