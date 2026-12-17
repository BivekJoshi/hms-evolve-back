import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * Uploaded files live outside any public folder: <UPLOAD_DIR>/<area>/<hospitalId>/<random>.<ext>.
 * They are only ever streamed back through an authenticated route (sendPrivateFile),
 * except what is on a hospital's own web page (sendPublicFile).
 */

// Identify a file by its first bytes, not by the name or the type the browser
// claims, so a renamed executable can't pass as a PDF.
const SIGNATURES = [
  { mime: 'application/pdf', ext: 'pdf', bytes: [0x25, 0x50, 0x44, 0x46] },
  { mime: 'image/png', ext: 'png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/jpeg', ext: 'jpg', bytes: [0xff, 0xd8, 0xff] },
];

/** `{ mime, ext }` for a PDF, PNG or JPEG; null for anything else. */
export function sniffDocument(buffer) {
  if (!buffer?.length) return null;
  const match = SIGNATURES.find(({ bytes }) => bytes.every((byte, i) => buffer[i] === byte));
  return match ? { mime: match.mime, ext: match.ext } : null;
}

/** The files of one area. A storage key is a path relative to its folder. */
function fileStore(area) {
  const root = path.resolve(env.uploads.dir, area);

  /** Absolute path for a storage key. Refuses anything that would escape the folder. */
  const pathOf = (storageKey) => {
    const absolute = path.resolve(root, storageKey);
    if (!absolute.startsWith(root + path.sep)) throw new Error('Invalid storage key');
    return absolute;
  };

  return {
    pathOf,
    /** Write the file and return its storage key. */
    async save(hospitalId, buffer, ext) {
      const folder = path.join(root, String(hospitalId));
      await fs.mkdir(folder, { recursive: true });
      const fileName = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
      await fs.writeFile(path.join(folder, fileName), buffer);
      return `${hospitalId}/${fileName}`;
    },
    async remove(storageKey) {
      try {
        await fs.unlink(pathOf(storageKey));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    },
  };
}

export const kybFiles = fileStore('kyb');
export const insuranceCards = fileStore('insurance-cards');
export const patientPapers = fileStore('patient-papers');
export const woundPhotos = fileStore('wound-photos');
export const staffPapers = fileStore('staff-papers');
export const licenceFiles = fileStore('licences');
export const logoFiles = fileStore('logos');
export const patientPhotos = fileStore('patient-photos');
export const coverFiles = fileStore('website-covers');
export const siteFiles = fileStore('website-files');

/**
 * Keep an uploaded file together with the row that tells of it: `write({ fileKey,
 * mimeType, fileSize })` makes the row, and if it fails the file goes again.
 */
export async function keepDocument(store, hospitalId, file, write) {
  if (!file) throw ApiError.badRequest('Choose a file');
  const detected = sniffDocument(file.buffer);
  if (!detected) throw ApiError.badRequest('Upload a PDF, JPG or PNG file');
  const fileKey = await store.save(hospitalId, file.buffer, detected.ext);
  try {
    return await write({ fileKey, mimeType: detected.mime, fileSize: file.buffer.length });
  } catch (error) {
    await store.remove(fileKey);
    throw error;
  }
}

/** Where a kept file is, for sending it, and the name it is saved under: a computer opens it by the ending. */
export function keptDocument(store, { title, fileKey, mimeType }) {
  const ending = `.${fileKey.split('.').pop()}`;
  return { path: store.pathOf(fileKey), mimeType, fileName: title.toLowerCase().endsWith(ending) ? title : `${title}${ending}` };
}

/** Shown in the browser; saved under its own name, in Nepali as well. Browsers that can't read that take the plain one. */
function shownAs(name) {
  const own = String(name || 'document').slice(0, 150).toWellFormed();
  const encoded = encodeURIComponent(own).replace(/['()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);
  return `inline; filename="${own.replace(/[^\w.\- ]+/g, '_')}"; filename*=UTF-8''${encoded}`;
}

/** Stream a file to someone already allowed to see it. Nothing on the way keeps a copy. */
export const sendPrivateFile = (res, absolutePath, { mimeType, fileName }) =>
  res.sendFile(absolutePath, {
    headers: {
      'Content-Type': mimeType,
      'Content-Disposition': shownAs(fileName),
      'Cache-Control': 'private, no-store',
    },
  });

/** Stream a file that is on a public page. Its address changes with the file, so browsers may keep it for a day. */
export const sendPublicFile = (res, absolutePath, { mimeType, fileName }) =>
  res.sendFile(absolutePath, {
    headers: {
      'Content-Type': mimeType,
      'Content-Disposition': fileName ? shownAs(fileName) : 'inline',
      'Cache-Control': 'public, max-age=86400',
    },
  });
