import { WoundEnd, WoundFluid, WoundKind } from '@prisma/client';
import { sniffDocument, woundPhotos } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { toDateColumn } from '../../utils/localTime.js';
import { readChoice, readComingDay, readPastDay, readText, readWholeNumber } from '../../utils/readBody.js';
import { findRecord } from './patientAccess.service.js';

/** Wounds, and how they looked each time someone changed the dressing. */

export async function addWound(user, patientId, body) {
  await findRecord(user, patientId);
  const kind = readChoice(body.kind, Object.values(WoundKind), 'Choose what kind of wound it is');
  const place = readText(body, 'place', 'Where it is', { maxLength: 120, required: true });
  const since = readPastDay(body, 'since', 'When it began');
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`; // two people take turns
    if (await tx.wound.count({ where: { patientId, kind, closedAt: null, place: { equals: place, mode: 'insensitive' } } })) {
      throw ApiError.conflict('This wound is already on the list. Add how it looks today there.');
    }
    await tx.wound.create({ data: { hospitalId: user.hospitalId, patientId, kind, place, since: since && toDateColumn(since), addedById: user.id } });
  });
}

async function findOpenWound(user, patientId, id) {
  await findRecord(user, patientId);
  const wound = await prisma.wound.findFirst({ where: { id, patientId }, select: { kind: true, closedAt: true } });
  if (!wound) throw ApiError.notFound('Wound not found');
  if (wound.closedAt) throw ApiError.conflict('This wound is already closed on the record.', { code: 'WOUND_CLOSED' });
  return wound;
}

const size = (body, field, label) => (body[field] ? readWholeNumber(body[field], `${label} (mm)`, { min: 0, max: 1000 }) : null);

/** How it looks today. The photo comes with it, as the form field "file". */
export async function addWoundCheck(user, patientId, woundId, body, file) {
  const { kind } = await findOpenWound(user, patientId, woundId);
  const check = {
    length: size(body, 'length', 'Length'),
    width: size(body, 'width', 'Width'),
    depth: size(body, 'depth', 'Depth'),
    stage: body.stage && kind === 'PRESSURE' ? readWholeNumber(body.stage, 'Stage', { min: 1, max: 4 }) : null,
    fluid: body.fluid ? readChoice(body.fluid, Object.values(WoundFluid), 'Choose how much fluid there is') : null,
    looks: readText(body, 'looks', 'How it looks', { maxLength: 500 }),
    dressing: readText(body, 'dressing', 'Dressing', { maxLength: 255 }),
  };
  if (!file && Object.values(check).every((value) => value === null)) throw ApiError.badRequest('Write down how the wound looks, or add a photo');
  const nextOn = readComingDay(body, 'nextOn', 'The next look');

  let photo = {};
  if (file) {
    const detected = sniffDocument(file.buffer);
    if (!detected?.mime.startsWith('image/')) throw ApiError.badRequest('The photo must be a JPG or PNG file');
    photo = { photoKey: await woundPhotos.save(user.hospitalId, file.buffer, detected.ext), photoType: detected.mime };
  }
  try {
    await prisma.woundCheck.create({ data: { ...check, ...photo, nextOn: nextOn && toDateColumn(nextOn), woundId, checkedById: user.id } });
  } catch (error) {
    if (photo.photoKey) await woundPhotos.remove(photo.photoKey);
    throw error;
  }
}

export async function closeWound(user, patientId, woundId, body) {
  await findOpenWound(user, patientId, woundId);
  const closedAs = readChoice(body.closedAs, Object.values(WoundEnd), 'Choose whether it has healed or was a mistake');
  const { count } = await prisma.wound.updateMany({ where: { id: woundId, closedAt: null }, data: { closedAt: new Date(), closedById: user.id, closedAs } });
  if (!count) throw ApiError.conflict('This wound is already closed on the record.', { code: 'WOUND_CLOSED' });
}

export async function readWoundPhoto(user, patientId, woundId, id) {
  await findRecord(user, patientId);
  const check = await prisma.woundCheck.findFirst({ where: { id, woundId, wound: { patientId } }, select: { photoKey: true, photoType: true } });
  if (!check?.photoKey) throw ApiError.notFound('Photo not found');
  return { path: woundPhotos.pathOf(check.photoKey), mimeType: check.photoType, fileName: `wound-${id}.${check.photoKey.split('.').pop()}` };
}
