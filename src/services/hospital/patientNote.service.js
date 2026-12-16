import { PatientNoteKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { consultationSelect } from '../../lib/selects.js';
import { ApiError } from '../../utils/ApiError.js';
import { readChoice, readId, readText } from '../../utils/readBody.js';
import { findRecord, worksWith } from './patientAccess.service.js';
import { toConsultation } from './visit.service.js';

/**
 * Everything written about a patient in words. Notes made on their page, such as
 * after a phone call, are never changed: what is added stands below. Nurses read
 * what nurses wrote; doctors also what doctors wrote, on visits and rounds too.
 */

const LATEST = 100;
const name = { select: { name: true } };
const select = { id: true, kind: true, text: true, isNursing: true, createdAt: true, writtenBy: name };
const stay = { select: { admittedAt: true, dischargedAt: true, outcome: true, outcomeNote: true } }; // for a discharge summary on paper
const toNote = ({ writtenBy, ...note }) => ({ ...note, writtenBy: writtenBy.name });

export async function listNotes(user, patientId) {
  await findRecord(user, patientId);
  const { isDoctor } = worksWith(user);
  const ofPatient = { hospitalId: user.hospitalId, patientId };
  const [notes, nursing, consultations] = await Promise.all([
    prisma.patientNote.findMany({
      where: { ...ofPatient, addsToId: null, ...(isDoctor ? {} : { isNursing: true }) },
      select: { ...select, additions: { select, orderBy: { id: 'asc' } } },
      orderBy: { id: 'desc' },
      take: LATEST,
    }),
    prisma.nursingNote.findMany({
      where: { hospitalId: user.hospitalId, admission: { patientId } },
      select: { id: true, kind: true, text: true, createdAt: true, admissionId: true, writtenBy: name },
      orderBy: { id: 'desc' },
      take: LATEST,
    }),
    isDoctor
      ? prisma.consultation.findMany({ where: { ...ofPatient, finishedAt: { not: null } }, select: { ...consultationSelect, admission: stay }, orderBy: { finishedAt: 'desc' }, take: LATEST })
      : [],
  ]);
  return {
    notes: notes.map(({ additions, ...note }) => ({ ...toNote(note), additions: additions.filter((added) => isDoctor || added.isNursing).map(toNote) })),
    nursing: nursing.map(toNote),
    consultations: consultations.map(toConsultation),
  };
}

/** A new note, or with `addsToId` something added to one: `{ kind, text, addsToId?, requestKey }`. */
export async function writeNote(user, patientId, body) {
  await findRecord(user, patientId);
  const { isDoctor } = worksWith(user);
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const text = readText(body, 'text', 'The note', { maxLength: 4000, required: true });
  let kind;
  let addsToId = null;
  if (body.addsToId) {
    const first = await prisma.patientNote.findFirst({
      where: { id: readId(body.addsToId, 'Choose the note again'), patientId, hospitalId: user.hospitalId, addsToId: null, ...(isDoctor ? {} : { isNursing: true }) },
      select: { id: true, kind: true },
    });
    if (!first) throw ApiError.notFound('This note was not found');
    ({ id: addsToId, kind } = first);
  } else {
    kind = readChoice(body.kind ?? 'OTHER', Object.values(PatientNoteKind), 'Choose what the note is about');
  }
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`; // the same note sent twice takes turns
    if (await tx.patientNote.count({ where: { patientId, requestKey } })) return;
    await tx.patientNote.create({ data: { kind, text, addsToId, requestKey, isNursing: !isDoctor, hospitalId: user.hospitalId, patientId, writtenById: user.id } });
  });
}
