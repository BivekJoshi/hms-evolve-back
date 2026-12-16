import { keepDocument, patientPhotos, sniffDocument } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { findRecord } from './patientAccess.service.js';

/**
 * A patient's face, so that whoever gives a medicine sees that it is the right person.
 * Everyone who may open the record sees it and may change it. Only the latest is kept.
 */

const MAX_PHOTO_MB = 2;

/** Point the patient at another photo, or at none, and then throw the old file away. */
async function changePhoto(patientId, data) {
  const old = await prisma.$transaction(async (tx) => {
    const [patient] = await tx.$queryRaw`SELECT photo_key AS "photoKey" FROM patients WHERE id = ${patientId} FOR UPDATE`;
    await tx.patient.update({ where: { id: patientId }, data });
    return patient.photoKey;
  });
  if (old) await patientPhotos.remove(old);
}

export async function savePhoto(user, patientId, body, file) {
  await findRecord(user, patientId);
  if (!file) throw ApiError.badRequest('Take or choose a photo');
  if (!['image/png', 'image/jpeg'].includes(sniffDocument(file.buffer)?.mime)) throw ApiError.badRequest('Choose a JPG or PNG picture');
  if (file.buffer.length > MAX_PHOTO_MB * 1024 * 1024) throw ApiError.badRequest(`Choose a picture under ${MAX_PHOTO_MB} MB`);
  await keepDocument(patientPhotos, user.hospitalId, file, ({ fileKey, mimeType }) => changePhoto(patientId, { photoKey: fileKey, photoType: mimeType, photoAt: new Date() }));
}

export async function removePhoto(user, patientId) {
  await findRecord(user, patientId);
  await changePhoto(patientId, { photoKey: null, photoType: null, photoAt: null });
}

export async function readPhoto(user, patientId) {
  await findRecord(user, patientId);
  const { photoKey, photoType } = await prisma.patient.findUnique({ where: { id: patientId }, select: { photoKey: true, photoType: true } });
  if (!photoKey) throw ApiError.notFound('There is no photo');
  return { path: patientPhotos.pathOf(photoKey), mimeType: photoType, fileName: `photo.${photoKey.split('.').pop()}` };
}
