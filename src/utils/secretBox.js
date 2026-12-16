import crypto from 'node:crypto';
import { env } from '../config/env.js';

/**
 * Small secrets the database keeps, so that a copy of the database alone gives none
 * of them away. The keys come from JWT_SECRET: after changing that, nothing kept
 * before can be read.
 */
const keyFor = (purpose) => Buffer.from(crypto.hkdfSync('sha256', env.auth.jwtSecret, '', `hms-evolve ${purpose}`, 32));
const boxKey = keyFor('secrets');
const hashKey = keyFor('codes');

/** Encrypt a text that is needed again. */
export function seal(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', boxKey, iv);
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), sealed].map((part) => part.toString('base64url')).join('.');
}

/** What was sealed, or null if it can't be read with the key there is now. */
export function unseal(box) {
  try {
    const [iv, tag, sealed] = box.split('.').map((part) => Buffer.from(part, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', boxKey, iv, { authTagLength: 16 }).setAuthTag(tag);
    return Buffer.concat([decipher.update(sealed), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** A hash to recognise a short code by. Without the key its short codes can't be tried out. */
export const keyedHash = (text) => crypto.createHmac('sha256', hashKey).update(text).digest('hex');
