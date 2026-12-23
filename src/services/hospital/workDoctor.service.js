import prisma from '../../lib/prisma.js';
import { workDoctorSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { localDay, toDateColumn } from '../../utils/localTime.js';
import { isId, readId, readText } from '../../utils/readBody.js';
import { assertAccountOpen, lockStay } from './stayAccount.service.js';

/**
 * Which doctor carried a service out, for their share of the fee (doctorShare.service.js).
 * It can be said when the service is charged, and named or corrected afterwards: bills and
 * charges don't change, so a correction is a row of its own and the latest counts.
 */

/** Those a service can be put down to. */
export const listWorkDoctors = (hospitalId) =>
  prisma.user.findMany({ where: { hospitalId, role: 'DOCTOR', isActive: true }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });

/** The doctors with these ids, in the same order; null where there is none. With `evenLeft` also those whose account is switched off. */
export async function findWorkDoctors(hospitalId, ids, { evenLeft = false } = {}) {
  const wanted = ids.map((id) => id ?? null);
  const named = [...new Set(wanted.filter((id) => id !== null))];
  if (!named.length) return wanted;
  const doctors = named.every(isId) ? await prisma.user.findMany({ where: { id: { in: named }, hospitalId, role: 'DOCTOR', ...(evenLeft ? {} : { isActive: true }) }, select: { id: true, name: true } }) : [];
  if (doctors.length !== named.length) throw ApiError.badRequest('Choose a doctor who works here');
  return wanted.map((id) => doctors.find((doctor) => doctor.id === id) ?? null);
}

export const readWorkDoctors = async (hospitalId, ids) => (await findWorkDoctors(hospitalId, ids)).map((doctor) => doctor?.id ?? null);

/** A line or charge from workDoctorSelect with who carried it out now, and what was corrected. */
export function toWorkDoctor({ surgeryId, carriedOutBy, doctorChanges, ...line }) {
  if (line.kind !== 'SERVICE') return line;
  const [latest] = doctorChanges;
  return {
    ...line,
    // An operation has its surgeon and its anaesthetist.
    isOperation: surgeryId !== null,
    carriedOutBy: latest ? latest.doctor : carriedOutBy,
    doctorChanges: doctorChanges.map(({ createdBy, doctor, ...change }, index) => ({ ...change, doctor: doctor?.name ?? null, before: (doctorChanges[index + 1] ? doctorChanges[index + 1].doctor : carriedOutBy)?.name ?? null, createdBy: createdBy.name })),
  };
}

/** `{ doctorId, reason }`: who it was, or null for nobody. Taking it from a doctor who was named needs a reason. */
async function readChange(user, body) {
  const [doctorId] = await readWorkDoctors(user.hospitalId, [body.doctorId === null ? null : readId(body.doctorId, 'Choose who carried it out')]);
  return { doctorId, reason: readText(body, 'reason', 'The reason', { maxLength: 255 }) };
}

/** What has to be written for this line, or null when it says so already. */
function changeOf(line, { doctorId, reason }) {
  const { carriedOutBy, isOperation } = toWorkDoctor(line);
  if (line.kind !== 'SERVICE') throw ApiError.badRequest('Only a service has somebody who carried it out');
  if (isOperation) throw ApiError.conflict('This is an operation. Its surgeon and anaesthetist are on the plan of the operation.', { code: 'IS_OPERATION' });
  if ((carriedOutBy?.id ?? null) === doctorId) return null;
  if (carriedOutBy && !reason) throw ApiError.badRequest('Write why it is corrected');
  return { doctorId, reason: carriedOutBy ? reason : null };
}

/** On a charge of a stay, until the final bill is paid. */
export async function nameChargeDoctor(user, admissionId, chargeId, body) {
  const wanted = await readChange(user, body);
  await prisma.$transaction(async (tx) => {
    assertAccountOpen(await lockStay(tx, user, admissionId));
    const charge = await tx.admissionCharge.findFirst({ where: { id: chargeId, admissionId, cancelledAt: null }, select: { kind: true, ...workDoctorSelect } });
    if (!charge) throw ApiError.notFound('This is not on the account any more');
    const change = changeOf(charge, wanted);
    if (change) await tx.workDoctorChange.create({ data: { ...change, hospitalId: user.hospitalId, chargeId, createdById: user.id } });
  });
}

/** Once the payroll of its month is finished, what a line was settled with stays. */
async function assertNotSettled(tx, hospitalId, { id: billLineId, bill }) {
  // The same lock as finishing a payroll takes: it settles the line with one doctor or the other.
  await tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;
  const day = toDateColumn(localDay(bill.createdAt));
  const run = await tx.payrollRun.findFirst({
    where: { hospitalId, status: 'FINAL', OR: [{ shares: { some: { billLineId, releasedAt: null } } }, { fromDay: { lte: day }, toDay: { gte: day }, finishedAt: { gte: bill.createdAt } }] },
    select: { runNo: true },
  });
  if (run) throw ApiError.conflict(`Payroll ${run.runNo} for this month is finished. Put it right with a line on the next one.`, { code: 'PAYROLL_FINISHED' });
}

/** On a line of a bill, until the payroll of that month is finished. */
export async function nameLineDoctor(user, billId, lineId, body) {
  const { hospitalId } = user;
  const wanted = await readChange(user, body);
  const found = await prisma.billLine.findFirst({ where: { id: lineId, billId, bill: { hospitalId } }, select: { bill: { select: { admissionId: true } } } });
  if (!found) throw ApiError.notFound('Bill not found');
  const { admissionId } = found.bill;
  await prisma.$transaction(async (tx) => {
    if (admissionId) await lockStay(tx, user, admissionId);
    // Not FOR UPDATE: a payroll that is being finished points at the line, and the two would wait for each other.
    await tx.$queryRaw`SELECT id FROM bill_lines WHERE id = ${lineId} FOR NO KEY UPDATE`;
    const line = await tx.billLine.findUnique({
      where: { id: lineId },
      select: { id: true, kind: true, serviceId: true, description: true, unitPrice: true, taxIncluded: true, ...workDoctorSelect, bill: { select: { createdAt: true, refund: { select: { id: true } } } } },
    });
    const change = changeOf(line, wanted);
    if (!change) return;
    if (line.bill.refund) throw ApiError.conflict('This bill was refunded.', { code: 'REFUNDED' });
    await assertNotSettled(tx, hospitalId, line);
    const row = { ...change, hospitalId, createdById: user.id };
    await tx.workDoctorChange.create({ data: { ...row, billLineId: lineId } });
    if (admissionId) await changeChargesBehind(tx, admissionId, line, row);
  });
}

/** The charges that became this line say the same, for a new final bill after a refund. */
async function changeChargesBehind(tx, admissionId, line, row) {
  const { kind, serviceId, description, unitPrice, taxIncluded } = line;
  const before = toWorkDoctor(line).carriedOutBy?.id ?? null;
  const charges = await tx.admissionCharge.findMany({ where: { admissionId, cancelledAt: null, kind, serviceId, description, unitPrice, taxIncluded, surgeryId: null }, select: { id: true, kind: true, ...workDoctorSelect } });
  const same = charges.filter((charge) => (toWorkDoctor(charge).carriedOutBy?.id ?? null) === before);
  await tx.workDoctorChange.createMany({ data: same.map(({ id }) => ({ ...row, chargeId: id })) });
}
