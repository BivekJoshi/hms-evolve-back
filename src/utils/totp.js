import crypto from 'node:crypto';

/** The codes of an authenticator app (RFC 6238): six digits, new ones every 30 seconds. */

const STEP_MS = 30 * 1000;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** 160 random bits as 32 letters, which is how the apps take them. */
export const newSecret = () => Array.from(crypto.randomBytes(32), (byte) => BASE32[byte % 32]).join('');

function bytesOf(secret) {
  const bits = Array.from(secret, (letter) => BASE32.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
}

/** The code of one half minute, counted from 1970. */
export function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = crypto.createHmac('sha1', bytesOf(secret)).update(counter).digest();
  const start = hash.at(-1) & 15;
  return String((hash.readUInt32BE(start) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The half minute a code is for, or null. The ones before and after now also count, for a phone whose clock is a little off. */
export function stepOfCode(secret, code, now = Date.now()) {
  const step = Math.floor(now / STEP_MS);
  return [step, step - 1, step + 1].find((each) => codeAt(secret, each) === code) ?? null;
}
