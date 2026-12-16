import { keepDocument, logoFiles, sniffDocument } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';

/**
 * The top of anything printed: the hospital's name, address and logo, and a line the
 * admin may add. Name and address come from the hospital's verification.
 */

const MAX_LOGO_MB = 1;

/** Read this as the `hospital` of a record that is printed, and give it to toLetterhead. */
export const letterheadSelect = { name: true, phone: true, letterLine: true, logoAt: true, kyb: { select: { panVat: true, street: true, city: true } } };

export const toLetterhead = ({ name, phone, letterLine, logoAt, kyb }) => ({
  name,
  phone,
  address: [kyb?.street, kyb?.city].filter(Boolean).join(', ') || null,
  panVat: kyb?.panVat ?? null,
  line: letterLine,
  logoAt,
});

export async function readLetterhead(hospitalId) {
  return toLetterhead(await prisma.hospital.findUnique({ where: { id: hospitalId }, select: letterheadSelect }));
}

/** `{ phone, line }` */
export async function saveLetterhead(hospitalId, body) {
  const data = {
    phone: readText(body, 'phone', 'Phone number', { maxLength: 50 }),
    letterLine: readText(body, 'line', 'The line under the address', { maxLength: 255 }),
  };
  return toLetterhead(await prisma.hospital.update({ where: { id: hospitalId }, data, select: letterheadSelect }));
}

/** Point the hospital at another logo, or at none, and then throw the old file away. */
async function changeLogo(hospitalId, logo) {
  const { logoKey } = await prisma.hospital.findUnique({ where: { id: hospitalId }, select: { logoKey: true } });
  const hospital = await prisma.hospital.update({ where: { id: hospitalId }, data: logo, select: letterheadSelect });
  if (logoKey) await logoFiles.remove(logoKey);
  return toLetterhead(hospital);
}

export async function saveLogo(hospitalId, file) {
  if (file && !['image/png', 'image/jpeg'].includes(sniffDocument(file.buffer)?.mime)) throw ApiError.badRequest('Choose a PNG or JPG picture');
  if (file && file.buffer.length > MAX_LOGO_MB * 1024 * 1024) throw ApiError.badRequest(`Choose a picture under ${MAX_LOGO_MB} MB. A logo needs no more.`);
  return keepDocument(logoFiles, hospitalId, file, ({ fileKey, mimeType }) => changeLogo(hospitalId, { logoKey: fileKey, logoType: mimeType, logoAt: new Date() }));
}

export const removeLogo = (hospitalId) => changeLogo(hospitalId, { logoKey: null, logoType: null, logoAt: null });

export async function findLogo(hospitalId) {
  const { logoKey, logoType } = await prisma.hospital.findUnique({ where: { id: hospitalId }, select: { logoKey: true, logoType: true } });
  if (!logoKey) throw ApiError.notFound('There is no logo');
  return { path: logoFiles.pathOf(logoKey), mimeType: logoType, fileName: `logo.${logoKey.split('.').pop()}` };
}
