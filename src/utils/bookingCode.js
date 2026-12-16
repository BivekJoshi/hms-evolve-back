import { randomInt } from 'node:crypto';

/**
 * The code on a ticket: eight characters that can be read out and typed back
 * without mistakes, so no 0/O, 1/I/L or U. It only finds a booking; staff must
 * be signed in and allowed to look one up.
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 8;

const randomCode = (length) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export const newBookingCode = () => randomCode(LENGTH);

/** In the address of the waiting-room screen: long enough that nobody finds one by trying. */
export const newBoardCode = () => randomCode(20);

/** What was typed or scanned, as stored: "k7qm-4xpa" -> "K7QM4XPA". Null when it can't be a code. */
export function cleanBookingCode(raw) {
  const code = String(raw ?? '').replace(/[\s-]/g, '').toUpperCase();
  return code.length === LENGTH && [...code].every((letter) => ALPHABET.includes(letter)) ? code : null;
}
