import { Prisma } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { DISCOUNT_ORDER, discountPart, percentOf, toPaisa, toRupees } from '../../utils/billMath.js';
import { atMinute, betweenDays, fromDateColumn, isDay, localDay } from '../../utils/localTime.js';
import { countDays, moveDay, moveMonths } from '../../utils/payMath.js';
import { isId } from '../../utils/readBody.js';
import { toFile } from './account.service.js';
import { letterheadSelect, toLetterhead } from './letterhead.service.js';
import { whichCanOpen } from './patientAccess.service.js';

/**
 * The doctors' share of the fees: a percentage of what was billed for the work they did
 * themselves. There is none for sending a patient to the laboratory, the pharmacy or
 * radiology: that would be a commission for ordering more.
 *
 * Nothing is written while a month runs. The lines are worked out from the bills, each
 * once with a plus on the day the bill was paid and, if it was refunded, once with a minus
 * on the day of the refund. A finished payroll settles exactly the lines it paid
 * (doctor_share_lines), as they were then; whatever is not settled goes into the next one.
 * Of the plus and the minus of a line, one that is settled decides about the other: same
 * doctor, same percentage.
 */

/** Kinds of work, and the field of the terms that has their percentage. */
export const SHARE_KINDS = { VISIT: 'visit', EMERGENCY: 'emergency', OPERATION: 'operation', ANAESTHETIC: 'anaesthetic', EXAMINATION: 'examination', SERVICE: 'service' };
const MAX_DAYS = 366;

const termsSelect = { userId: true, effectiveFrom: true, ...Object.fromEntries(Object.values(SHARE_KINDS).map((field) => [field, true])) };
const latestTermsFirst = [{ effectiveFrom: 'desc' }, { id: 'desc' }];
export const toTerms = ({ effectiveFrom, ...row }) => ({ ...row, ...Object.fromEntries(Object.values(SHARE_KINDS).map((field) => [field, Number(row[field])])), effectiveFrom: fromDateColumn(effectiveFrom) });

/** Everyone's terms, by doctor, the latest first. */
async function readTerms(db, hospitalId, doctorId) {
  const terms = new Map();
  for (const row of await db.doctorShareTerms.findMany({ where: { hospitalId, userId: doctorId }, select: termsSelect, orderBy: latestTermsFirst })) {
    const { userId, ...item } = toTerms(row);
    terms.set(userId, [...(terms.get(userId) ?? []), item]);
  }
  return terms;
}

// -----------------------------------------------------------------------------
// The lines
// -----------------------------------------------------------------------------

/** Where a line stands in the order its bill's discount is shared out in. */
const placeOf = (line) => Prisma.sql`(${Prisma.raw(line)}.tax_included, array_position(${DISCOUNT_ORDER}::text[], ${Prisma.raw(line)}.kind::text), ${Prisma.raw(line)}.id)`;

const columns = Prisma.sql`
  l.id AS "lineId", l.description, l.quantity, l.amount::float AS amount, b.subtotal::float AS subtotal, b.discount::float AS discount,
  CASE WHEN b.discount > 0 THEN (SELECT COALESCE(SUM(o.amount), 0) FROM bill_lines o WHERE o.bill_id = b.id AND ${placeOf('o')} < ${placeOf('l')}) ELSE 0 END::float AS before,
  b.id AS "billId", b.bill_no AS "billNo", b.created_at AS "paidAt", r.created_at AS "refundedAt", p.id AS "patientId", p.name AS "patientName", p.patient_no AS "patientNo"`;
const tables = Prisma.sql`bill_lines l JOIN bills b ON b.id = l.bill_id LEFT JOIN refunds r ON r.bill_id = b.id LEFT JOIN patients p ON p.id = b.patient_id`;

/**
 * Whose work each line was, by what the line is linked to. A visit counts once it is over
 * and an examination once it is reported: until then nobody has done anything.
 */
const work = Prisma.sql`CROSS JOIN LATERAL (
  SELECT CASE WHEN EXISTS (SELECT 1 FROM emergency_visits e WHERE e.appointment_id = a.id) THEN 'EMERGENCY' ELSE 'VISIT' END AS kind,
         CASE WHEN r.id IS NOT NULL THEN r.visit_doctor_id WHEN a.status = 'COMPLETED' THEN COALESCE(seen.doctor_id, a.doctor_id) END AS doctor_id
  -- In an emergency another doctor may take the patient over after the notes were signed: the visit stays with whoever signed them.
  FROM appointments a LEFT JOIN consultations seen ON seen.appointment_id = a.id AND seen.finished_at IS NOT NULL
  WHERE l.kind = 'CONSULTATION' AND a.id = b.appointment_id
  UNION ALL
  SELECT one.kind, one.doctor_id FROM surgeries s CROSS JOIN LATERAL (VALUES ('OPERATION', s.surgeon_id), ('ANAESTHETIC', s.anaesthetist_id)) AS one(kind, doctor_id) WHERE s.id = l.surgery_id
  UNION ALL
  -- Whoever is named as the reader, or else whoever wrote the first report: putting a word right is not reading it.
  SELECT 'EXAMINATION', CASE WHEN named.version IS NULL THEN first.written_by_id ELSE named.read_by_id END
  FROM imaging_reports first
  LEFT JOIN LATERAL (SELECT n.version, n.read_by_id FROM imaging_reports n WHERE n.order_study_id = first.order_study_id AND n.read_by IS NOT NULL ORDER BY n.version DESC LIMIT 1) named ON true
  WHERE first.order_study_id = l.order_study_id AND first.version = 1 AND (r.id IS NULL OR r.created_at >= first.created_at)
  UNION ALL
  SELECT 'SERVICE', CASE WHEN change.id IS NULL THEN l.carried_out_by_id ELSE change.doctor_id END
  FROM (VALUES (1)) AS once(x) LEFT JOIN LATERAL (SELECT c.id, c.doctor_id FROM work_doctor_changes c WHERE c.bill_line_id = l.id ORDER BY c.id DESC LIMIT 1) change ON true
  WHERE l.kind = 'SERVICE' AND l.surgery_id IS NULL
) w`;

/** The two sides of a line that nobody has settled, at the terms of the day its bill was paid. */
function workedOut(row, terms) {
  const day = localDay(row.paidAt);
  const percent = terms.get(row.doctorId)?.find((item) => item.effectiveFrom <= day)?.[SHARE_KINDS[row.kind]] ?? 0;
  const basis = toRupees(toPaisa(row.amount) - partOfDiscount(row));
  if (percent <= 0 || basis <= 0) return [];
  const line = { ...row, basis, percent, share: percentOf(basis, percent) };
  return row.refundedAt ? [line, turnedRound(line)] : [line];
}

const partOfDiscount = ({ amount, before, subtotal, discount }) => discountPart({ amount: toPaisa(amount), before: toPaisa(before), subtotal: toPaisa(subtotal), discount: toPaisa(discount) });
const minus = (rupees) => (rupees ? -rupees : 0);
const turnedRound = (line) => ({ ...line, isRefund: !line.isRefund, basis: minus(line.basis), share: minus(line.share), run: null });

/** Settled rows with the other side of each: settled too, or still to come at the same figures. */
function withOtherSide(rows) {
  const byWork = Map.groupBy(rows, (row) => `${row.lineId} ${row.kind}`);
  return [...byWork.values()].flatMap((sides) => {
    const [one] = sides;
    if (sides.length === 2 || (!one.isRefund && !one.refundedAt)) return sides;
    return [one, turnedRound(one)];
  });
}

const settledColumns = Prisma.sql`${columns}, s.kind::text AS kind, s.doctor_id AS "doctorId", s.is_refund AS "isRefund", s.basis::float AS basis, s.percent::float AS percent, s.share::float AS share, json_build_object('id', run.id, 'runNo', run.run_no) AS run`;

const momentOf = (line) => (line.isRefund ? line.refundedAt : line.paidAt);

/** Every line of the doctors in `terms`, settled or not, for bills paid or refunded `during` ({ gte, lt }). Without `gte` only what is still open. */
async function readLines(db, hospitalId, terms, { gte, lt }) {
  const doctorIds = [...terms.keys()];
  if (!doctorIds.length) return [];
  const firstDay = [...terms.values()].map((items) => items.at(-1).effectiveFrom).sort()[0];
  const moved = gte
    ? Prisma.sql`b.id IN (SELECT id FROM bills WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt} UNION SELECT bill_id FROM refunds WHERE hospital_id = ${hospitalId} AND created_at >= ${gte} AND created_at < ${lt})`
    : Prisma.sql`b.created_at < ${lt}`;
  const settled = (more) => Prisma.sql`
    SELECT ${settledColumns} FROM doctor_share_lines s JOIN payroll_runs run ON run.id = s.run_id JOIN (${tables}) ON l.id = s.bill_line_id
    WHERE s.hospital_id = ${hospitalId} AND s.doctor_id = ANY(${doctorIds}::int[]) AND s.released_at IS NULL AND ${more}`;
  const [open, done] = await Promise.all([
    db.$queryRaw`
      SELECT ${columns}, w.kind, w.doctor_id AS "doctorId", FALSE AS "isRefund" FROM ${tables} ${work}
      WHERE b.hospital_id = ${hospitalId} AND b.created_at >= ${atMinute(firstDay, 0)} AND l.amount > 0 AND w.doctor_id = ANY(${doctorIds}::int[]) AND ${moved}
        AND NOT EXISTS (SELECT 1 FROM doctor_share_lines s WHERE s.bill_line_id = l.id AND s.kind::text = w.kind AND s.released_at IS NULL)`,
    // Of what is settled on both sides nothing is open.
    db.$queryRaw(settled(gte ? moved : Prisma.sql`r.id IS NOT NULL AND (SELECT COUNT(*) FROM doctor_share_lines other WHERE other.bill_line_id = s.bill_line_id AND other.kind = s.kind AND other.released_at IS NULL) = 1`)),
  ]);
  return [...open.flatMap((row) => workedOut({ ...row, run: null }, terms)), ...withOtherSide(done)].filter((line) => {
    const at = momentOf(line);
    return at < lt && (gte ? at >= gte : !line.run);
  });
}

const sumOf = (lines, field = 'share') => toRupees(lines.reduce((sum, line) => sum + toPaisa(line[field]), 0));

/**
 * What no payroll has settled up to a day, for each doctor: `{ total, lines }`. Only a sum
 * above zero is paid. After refunds it can be below: then all of it waits and is set off
 * against the doctor's next work. Nothing is lost, and nobody's salary is touched.
 */
export async function shareDue(db, hospitalId, day) {
  const lines = await readLines(db, hospitalId, await readTerms(db, hospitalId), { lt: betweenDays(day, day).lt });
  const byDoctor = Map.groupBy(lines, (line) => line.doctorId);
  return new Map([...byDoctor].map(([doctorId, own]) => [doctorId, { total: sumOf(own), lines: own }]));
}

/** Settle exactly these lines with a payroll that is being finished. The database refuses one that already is. */
export const settleShares = (tx, hospitalId, runId, lines) =>
  tx.doctorShareLine.createMany({ data: lines.map(({ doctorId, lineId, kind, isRefund, basis, percent, share }) => ({ hospitalId, runId, doctorId, billLineId: lineId, kind, isRefund, basis, percent, share })) });

/** A finished payroll was cancelled: its lines are free again. */
export const freeShares = (tx, runId) => tx.doctorShareLine.updateMany({ where: { runId, releasedAt: null }, data: { releasedAt: new Date() } });

// -----------------------------------------------------------------------------
// Statements
// -----------------------------------------------------------------------------

/** `?from=&to=`, or this month. */
function readPeriod(query) {
  const today = localDay();
  const first = `${today.slice(0, 7)}-01`;
  const [from, to] = isDay(query.from) && isDay(query.to) ? [query.from, query.to] : [first, moveDay(moveMonths(first, 1), -1)];
  if (to < from) throw ApiError.badRequest("The last day can't be before the first");
  if (countDays(from, to) > MAX_DAYS) throw ApiError.badRequest('Choose a year at most');
  return { from, to };
}

/** `?payrollId=`: the days and lines of that payroll; what it settled, or what it would settle now. */
async function readRun(hospitalId, payrollId, doctorId) {
  const run = isId(Number(payrollId)) && (await prisma.payrollRun.findFirst({ where: { id: Number(payrollId), hospitalId }, select: { id: true, runNo: true, status: true, fromDay: true, toDay: true, payslips: { select: { userId: true, lines: true } } } }));
  if (!run) throw ApiError.notFound('Payroll not found');
  const { payslips, fromDay, toDay, ...rest } = run;
  const [from, to] = [fromDateColumn(fromDay), fromDateColumn(toDay)];
  let lines;
  if (run.status === 'DRAFT') {
    const inIt = payslips.filter((slip) => slip.lines.some((line) => line.isShare)).map((slip) => slip.userId);
    const due = await shareDue(prisma, hospitalId, to);
    lines = inIt.flatMap((id) => due.get(id)?.lines ?? []);
  } else {
    lines = await prisma.$queryRaw`SELECT ${settledColumns} FROM doctor_share_lines s JOIN payroll_runs run ON run.id = s.run_id JOIN (${tables}) ON l.id = s.bill_line_id WHERE s.hospital_id = ${hospitalId} AND s.run_id = ${run.id}`;
  }
  return { from, to, run: rest, lines: doctorId ? lines.filter((line) => line.doctorId === doctorId) : lines };
}

async function readStatement(hospitalId, query, doctorId) {
  if (query.payrollId) return readRun(hospitalId, query.payrollId, doctorId);
  const { from, to } = readPeriod(query);
  return { from, to, run: null, lines: await readLines(prisma, hospitalId, await readTerms(prisma, hospitalId, doctorId), betweenDays(from, to)) };
}

/** Sums by kind of work, in the order of SHARE_KINDS. `cameIn` is what was billed for this work before tax. */
const byKind = (lines) =>
  Object.keys(SHARE_KINDS).flatMap((kind) => {
    const own = lines.filter((line) => line.kind === kind);
    return own.length ? [{ kind, count: own.filter((line) => !line.isRefund).length, refunds: own.filter((line) => line.isRefund).length, cameIn: sumOf(own, 'basis'), share: sumOf(own) }] : [];
  });

const totalsOf = (lines) => ({
  cameIn: sumOf(lines, 'basis'),
  share: sumOf(lines),
  refunds: sumOf(lines.filter((line) => line.isRefund)),
  settled: sumOf(lines.filter((line) => line.run)),
  open: sumOf(lines.filter((line) => !line.run)),
});

const inOrder = (lines) => lines.toSorted((a, b) => momentOf(a) - momentOf(b) || a.billNo - b.billNo || a.lineId - b.lineId || a.isRefund - b.isRefund);

/**
 * A line with all it was worked out from: amount - discount = basis, basis x percent = share.
 * What was examined is only for the doctor who did it; the names in `seen` for those who may know them.
 */
const toLine = ({ seen, isOwn }) => ({ lineId, kind, isRefund, description, quantity, amount, billId, billNo, paidAt, patientId, patientName, patientNo, basis, percent, share, run, ...row }) => {
  const sign = isRefund ? -1 : 1;
  const isHidden = kind === 'VISIT' || kind === 'EMERGENCY' || (kind === 'EXAMINATION' && !isOwn);
  return {
    key: `${lineId}-${kind}-${isRefund}`,
    kind,
    isRefund,
    day: localDay(isRefund ? row.refundedAt : paidAt),
    paidOn: localDay(paidAt),
    billId: isOwn ? null : billId,
    billNo,
    what: isHidden ? null : description,
    quantity,
    patient: patientId && seen.has(patientId) ? { name: patientName, patientNo } : null,
    amount: sign * amount,
    discount: minus(sign * toRupees(partOfDiscount({ amount, ...row }))),
    basis,
    percent,
    share,
    run,
  };
};

/** The patients whose names this person may read here: those who see every bill all of them, a doctor their own. */
async function namesFor(user, lines) {
  const patientIds = [...new Set(lines.map((line) => line.patientId).filter(Boolean))];
  const allowed = permissionsOf(user.role);
  return allowed.includes('bill:view') || allowed.includes('imaging:work') ? new Set(patientIds) : whichCanOpen(user, patientIds);
}

/** Visits that were paid in these days and that nobody has ended: they count from then on. */
const countUnfinished = (hospitalId, doctorId, { from, to }) =>
  prisma.appointment.count({ where: { hospitalId, doctorId, status: { in: ['BOOKED', 'CHECKED_IN'] }, paidBill: { createdAt: betweenDays(from, to), subtotal: { gt: 0 } } } });

/** One doctor's statement for a period or a payroll. */
async function openStatement(user, person, query) {
  const { hospitalId } = user;
  const isOwn = person.id === user.id;
  const { lines, ...period } = await readStatement(hospitalId, query, person.id);
  const [terms, hospital, seen, unfinished] = await Promise.all([
    readTerms(prisma, hospitalId, person.id),
    prisma.hospital.findUnique({ where: { id: hospitalId }, select: letterheadSelect }),
    namesFor(user, lines),
    period.run ? 0 : countUnfinished(hospitalId, person.id, period),
  ]);
  return {
    ...period,
    doctor: { id: person.id, name: person.name },
    terms: terms.get(person.id) ?? [],
    unfinished,
    kinds: byKind(lines),
    totals: totalsOf(lines),
    lines: inOrder(lines).map(toLine({ seen, isOwn })),
    hospital: toLetterhead(hospital),
  };
}

const findStaff = async (hospitalId, id) => {
  const person = await prisma.user.findFirst({ where: { id, hospitalId }, select: { id: true, name: true } });
  if (!person) throw ApiError.notFound('Staff account not found');
  return person;
};

/** For those who manage pay. */
export const getShareOf = async (user, staffId, query) => openStatement(user, await findStaff(user.hospitalId, staffId), query);

/** A doctor's own; null for somebody who has never had a share. Of the payrolls only finished ones they are in. */
export async function getOwnShare(user, query) {
  if (!(await prisma.doctorShareTerms.count({ where: { userId: user.id } }))) return null;
  if (query.payrollId) {
    const payrollId = Number(query.payrollId);
    if (!isId(payrollId) || !(await prisma.payslip.count({ where: { runId: payrollId, userId: user.id, run: { status: 'FINAL' } } }))) throw ApiError.notFound('Payroll not found');
  }
  return openStatement(user, user, query);
}

/** Every doctor with a share in the period or payroll, by name, with what it comes to. */
export async function listShares(user, query) {
  const { hospitalId } = user;
  const { lines, ...period } = await readStatement(hospitalId, query);
  const byDoctor = Map.groupBy(lines, (line) => line.doctorId);
  const [people, hospital] = await Promise.all([
    prisma.user.findMany({
      where: { hospitalId, OR: [{ id: { in: [...byDoctor.keys()] } }, ...(period.run ? [] : [{ isActive: true, shareTerms: { some: {} } }])] },
      select: { id: true, name: true, isActive: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
    prisma.hospital.findUnique({ where: { id: hospitalId }, select: letterheadSelect }),
  ]);
  return {
    ...period,
    doctors: people.map((person) => ({ ...person, kinds: byKind(byDoctor.get(person.id) ?? []), totals: totalsOf(byDoctor.get(person.id) ?? []) })),
    kinds: byKind(lines),
    totals: totalsOf(lines),
    hospital: toLetterhead(hospital),
  };
}

export const KIND_NAMES = { VISIT: 'Visit', EMERGENCY: 'Emergency visit', OPERATION: 'Operation', ANAESTHETIC: 'Anaesthetic', EXAMINATION: 'Examination', SERVICE: 'Service' };

/** The same line by line as a CSV file, of all doctors or of one (`?staffId=`). */
export async function sharesFile(user, query) {
  const { hospitalId } = user;
  const doctor = query.staffId ? await findStaff(hospitalId, isId(Number(query.staffId)) ? Number(query.staffId) : 0) : null;
  const { from, to, run, lines } = await readStatement(hospitalId, query, doctor?.id);
  const names = new Map((await prisma.user.findMany({ where: { hospitalId, id: { in: [...new Set(lines.map((line) => line.doctorId))] } }, select: { id: true, name: true } })).map((person) => [person.id, person.name]));
  const show = toLine({ seen: await namesFor(user, lines), isOwn: false });
  const rows = inOrder(lines).toSorted((a, b) => names.get(a.doctorId).localeCompare(names.get(b.doctorId)) || a.doctorId - b.doctorId);
  return toFile(run ? `share-of-fees-payroll-${run.runNo}` : 'share-of-fees', { from, to }, [
    ['Doctor', 'Date', 'What', 'Bill number', 'Bill paid on', 'Patient number', 'Patient', 'Kind of work', 'Details', 'Billed before tax', 'Part of the discount', 'Amount', 'Percent', 'Share', 'Settled with payroll'],
    ...rows.map((row) => {
      const line = show(row);
      return [names.get(row.doctorId), line.day, line.isRefund ? 'Refund' : 'Bill', line.billNo, line.paidOn, line.patient?.patientNo, line.patient?.name, KIND_NAMES[line.kind], line.what, line.amount, line.discount, line.basis, line.percent, line.share, line.run?.runNo];
    }),
  ]);
}
