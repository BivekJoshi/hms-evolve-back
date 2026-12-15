import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';

/**
 * KYB files live outside any public folder: <UPLOAD_DIR>/kyb/<hospitalId>/<random>.<ext>.
 * They are only ever streamed back through an authenticated route.
 */
const KYB_ROOT = path.resolve(env.uploads.dir, 'kyb');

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

/** Write the file and return its storage key (path relative to the KYB root). */
export async function saveDocumentFile(hospitalId, buffer, ext) {
  const folder = path.join(KYB_ROOT, String(hospitalId));
  await fs.mkdir(folder, { recursive: true });
  const fileName = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  await fs.writeFile(path.join(folder, fileName), buffer);
  return `${hospitalId}/${fileName}`;
}

/** Absolute path for a storage key. Refuses anything that would escape the KYB root. */
export function documentPath(storageKey) {
  const absolute = path.resolve(KYB_ROOT, storageKey);
  if (!absolute.startsWith(KYB_ROOT + path.sep)) throw new Error('Invalid storage key');
  return absolute;
}

export async function removeDocumentFile(storageKey) {
  try {
    await fs.unlink(documentPath(storageKey));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/** A filename safe to put in a Content-Disposition header. */
export const safeDownloadName = (name) =>
  String(name || 'document').replace(/[^\w.\- ]+/g, '_').slice(0, 150);
