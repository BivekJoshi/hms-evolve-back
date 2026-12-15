import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';

/**
 * Uploaded files live outside any public folder: <UPLOAD_DIR>/<area>/<hospitalId>/<random>.<ext>.
 * They are only ever streamed back through an authenticated route (sendPrivateFile).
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

/** A filename safe to put in a Content-Disposition header. */
const safeDownloadName = (name) => String(name || 'document').replace(/[^\w.\- ]+/g, '_').slice(0, 150);

/** Stream a file to someone already allowed to see it. Nothing on the way keeps a copy. */
export const sendPrivateFile = (res, absolutePath, { mimeType, fileName }) =>
  res.sendFile(absolutePath, {
    headers: {
      'Content-Type': mimeType,
      'Content-Disposition': `inline; filename="${safeDownloadName(fileName)}"`,
      'Cache-Control': 'private, no-store',
    },
  });
