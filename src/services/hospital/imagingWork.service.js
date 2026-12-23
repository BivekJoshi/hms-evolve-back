import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';
import { findWorkDoctors } from './workDoctor.service.js';
import { getImagingOrder, notFound } from './imagingOrder.service.js';
import { answerSelect, tellAnswer } from './notice.service.js';

/** Radiology's own work: taking the pictures and writing what they show. Every change locks the order first. */

const MAX_REPORT = 10_000;

/** `change` may answer "CORRECTED" for a report that was written before. */
async function changeStudy(user, orderId, studyId, change) {
  const news = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM imaging_orders WHERE id = ${orderId} AND hospital_id = ${user.hospitalId} FOR UPDATE`;
    const order = await tx.imagingOrder.findFirst({
      where: { id: orderId, hospitalId: user.hospitalId },
      select: {
        ...answerSelect,
        status: true,
        doneAt: true,
        patient: { select: { name: true } },
        studies: { select: { id: true, name: true, takenAt: true, reports: { select: { version: true, findings: true, impression: true, readBy: true, readById: true }, orderBy: { version: 'desc' }, take: 1 } } },
      },
    });
    const study = order?.studies.find((item) => item.id === studyId);
    if (!study) throw notFound();
    if (order.status === 'CANCELLED') throw ApiError.conflict('This order was cancelled.', { code: 'CANCELLED' });
    if (order.status === 'UNPAID') throw ApiError.conflict('This order has not been paid for yet.', { code: 'PAYMENT_REQUIRED' });
    const isCorrected = (await change(tx, study)) === 'CORRECTED';

    // Where the order stands follows from its examinations.
    const studies = await tx.imagingOrderStudy.findMany({ where: { orderId }, select: { takenAt: true, _count: { select: { reports: true } } } });
    let status = 'WAITING';
    if (studies.every((item) => item._count.reports)) status = 'DONE';
    else if (studies.every((item) => item.takenAt)) status = 'TAKEN';
    await tx.imagingOrder.update({ where: { id: orderId }, data: { status, doneAt: status === 'DONE' ? (order.doneAt ?? new Date()) : null } });
    const isReady = status === 'DONE' && order.status !== 'DONE';
    return (isReady || isCorrected) && { order, text: `The radiology report of ${order.patient.name} ${isReady ? 'is ready' : 'was corrected'}` };
  });
  if (news) await tellAnswer(user, news.order, 'IMAGING', { text: news.text });
  return getImagingOrder(user, orderId);
}

/** The pictures of one examination were taken. */
export function takePictures(user, orderId, studyId, body) {
  const takenNote = readText(body, 'note', 'The note', { maxLength: 255 });
  return changeStudy(user, orderId, studyId, async (tx, study) => {
    if (study.takenAt) throw ApiError.conflict(`The pictures of ${study.name} were already taken.`, { code: 'ALREADY_TAKEN' });
    await tx.imagingOrderStudy.update({ where: { id: studyId }, data: { takenAt: new Date(), takenById: user.id, takenNote } });
  });
}

/**
 * Write the report; the doctor sees it at once. Writing again corrects it: that
 * needs the `version` being replaced and a reason, and the earlier one stays. The
 * same words sent twice change nothing.
 */
export async function writeReport(user, orderId, studyId, body) {
  const reader = body.readById ? (await findWorkDoctors(user.hospitalId, [body.readById], { evenLeft: true }))[0] : null;
  const report = {
    findings: readText(body, 'findings', 'What the pictures show', { maxLength: MAX_REPORT, required: true }),
    impression: readText(body, 'impression', 'The conclusion', { maxLength: MAX_REPORT, required: true }),
    readBy: reader?.name.slice(0, 160) ?? readText(body, 'readBy', 'Read by', { maxLength: 160 }),
    readById: reader?.id ?? null,
  };
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255 });
  return changeStudy(user, orderId, studyId, async (tx, study) => {
    if (!study.takenAt) throw ApiError.conflict(`Take the pictures of ${study.name} first.`, { code: 'NOT_TAKEN' });
    const [latest] = study.reports;
    if (latest && Object.keys(report).every((field) => latest[field] === report[field])) return;
    if (latest && body.version !== latest.version) {
      throw ApiError.conflict(`Someone else has written a report on ${study.name}. Open the order again.`, { code: 'CHANGED_ELSEWHERE' });
    }
    if (latest && !reason) throw ApiError.badRequest('Write why the report is corrected');
    await tx.imagingReport.create({
      data: { ...report, orderStudyId: studyId, version: (latest?.version ?? 0) + 1, reason: latest ? reason : null, writtenById: user.id },
    });
    return latest ? 'CORRECTED' : undefined;
  });
}
