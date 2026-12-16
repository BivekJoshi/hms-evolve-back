import prisma from '../../lib/prisma.js';
import { consultationSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { isStillTaken } from '../../utils/doseTimes.js';
import { readText } from '../../utils/readBody.js';
import { findRecord, worksWith } from './patientAccess.service.js';
import { toConsultation } from './visit.service.js';

/** The medicines of a patient: what doctors here prescribed, and what was given on the ward. */

const PRESCRIPTIONS = 50;
const DOSES = 200;
const name = { select: { name: true } };

const medicines = {
  select: {
    ...consultationSelect.medicines.select,
    id: true,
    stop: { select: { reason: true, stoppedAt: true, stoppedBy: name } },
  },
  orderBy: { position: 'asc' },
};

/** Latest first. `isTaken` is worked out from how long it was prescribed for. Nurses don't see why it was. */
export async function listPrescribed(user, patientId) {
  await findRecord(user, patientId);
  const { isDoctor } = worksWith(user);
  const where = { hospitalId: user.hospitalId, patientId, finishedAt: { not: null }, medicines: { some: {} } };
  const [rows, total] = await Promise.all([
    prisma.consultation.findMany({ where, select: { ...consultationSelect, admissionId: true, admission: { select: { status: true } }, medicines }, orderBy: { finishedAt: 'desc' }, take: PRESCRIPTIONS }),
    prisma.consultation.count({ where }),
  ]);
  return {
    total,
    rows: rows.map(({ admission, ...row }) => {
      const isOver = row.kind === 'ROUND' && admission.status !== 'ADMITTED'; // ordered for a stay that has ended
      const { complaint, findings, diagnosis, notes, warnings, warningReason, ...prescription } = toConsultation(row);
      return {
        ...prescription,
        ...(isDoctor ? { complaint, findings, diagnosis, notes, warnings, warningReason } : { notes: [] }),
        medicines: row.medicines.map(({ stop, ...medicine }) => ({
          ...medicine,
          stop: stop && { ...stop, stoppedBy: stop.stoppedBy.name },
          isTaken: !stop && !isOver && isStillTaken({ ...medicine, orderedAt: row.finishedAt }),
        })),
      };
    }),
  };
}

/** The doctor ends a medicine before its time. It is not given any more, on the ward or at the pharmacy. */
export async function stopPrescribed(user, patientId, prescribedId, body) {
  await findRecord(user, patientId);
  const reason = readText(body, 'reason', 'Reason', { maxLength: 255, required: true });
  await prisma.$transaction(async (tx) => {
    const medicine = await tx.prescribedMedicine.findFirst({
      where: { id: prescribedId, consultation: { patientId, hospitalId: user.hospitalId, finishedAt: { not: null } } },
      select: { consultationId: true, name: true },
    });
    if (!medicine) throw ApiError.notFound('This medicine was not found');
    await tx.$queryRaw`SELECT id FROM consultations WHERE id = ${medicine.consultationId} FOR UPDATE`; // the pharmacy may be giving it out
    if (await tx.medicineStop.count({ where: { prescribedId } })) throw ApiError.conflict(`${medicine.name} is already stopped.`, { code: 'STOPPED' });
    await tx.medicineStop.create({ data: { prescribedId, reason, stoppedById: user.id } });
  });
}

/** What was given on the ward, held or refused, in every stay. Latest first. */
export async function listDoses(user, patientId) {
  await findRecord(user, patientId);
  const where = { hospitalId: user.hospitalId, admission: { patientId } };
  const [rows, total] = await Promise.all([
    prisma.wardMedicine.findMany({
      where,
      select: {
        id: true, admissionId: true, outcome: true, dose: true, note: true, givenAt: true, needsCheck: true, cancelledAt: true, cancelReason: true,
        prescribed: { select: { name: true } }, recordedBy: name, checkedBy: name,
      },
      orderBy: [{ givenAt: 'desc' }, { id: 'desc' }],
      take: DOSES,
    }),
    prisma.wardMedicine.count({ where }),
  ]);
  return { total, rows: rows.map(({ prescribed, recordedBy, checkedBy, ...dose }) => ({ ...dose, medicine: prescribed.name, recordedBy: recordedBy.name, checkedBy: checkedBy?.name ?? null })) };
}
