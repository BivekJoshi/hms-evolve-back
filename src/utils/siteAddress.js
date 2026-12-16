import { env } from '../config/env.js';

/**
 * Each hospital has an address of its own: its `slug` in front of the site's, as in
 * star.hms.example.com. Its web page, sign-in and work are all there.
 */

const MIN = 3;
const MAX = 40;
const ROOM_FOR_NUMBER = 28; // the longest name made here, so that "-12" still fits

/** Not for hospitals: ours, or too easily taken for ours. "own" is how a server for one hospital asks for its page. */
const KEPT = new Set(['www', 'api', 'app', 'admin', 'mail', 'smtp', 'ftp', 'ns1', 'ns2', 'static', 'assets', 'cdn', 'help', 'support', 'status', 'blog', 'docs', 'demo', 'test', 'staging', 'login', 'signup', 'account', 'platform', 'hospital', 'hms', 'localhost', 'own']);

/** Words nobody needs in the address: "Star Hospital Pvt. Ltd." is "star". */
const FILLER = new Set(['the', 'hospital', 'hospitals', 'clinic', 'polyclinic', 'pvt', 'private', 'ltd', 'limited', 'p']);

/** Small letters, digits and single dashes, with at least one letter. */
const isWritable = (text) => text.length >= MIN && text.length <= MAX && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(text) && /[a-z]/.test(text);

export const isSlug = (text) => isWritable(text) && !KEPT.has(text);

function joinWords(words) {
  const whole = words.join('-');
  if (whole.length <= ROOM_FOR_NUMBER) return whole;
  return whole.slice(0, ROOM_FOR_NUMBER + 1).replace(/-[^-]*$/, '').slice(0, ROOM_FOR_NUMBER);
}

/** Addresses for a hospital with this name, the best first, without end. */
export function* slugsFor(name) {
  const words = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const names = [joinWords(words.filter((word) => !FILLER.has(word))), joinWords(words)].filter(isWritable);
  yield* names.filter(isSlug);
  // A name in another script leaves nothing to write it with.
  const base = names[0] ?? 'hospital';
  for (let number = 2; ; number += 1) yield `${base}-${number}`;
}

const main = new URL(env.clientUrl);

/** The slug in a host such as "star.hms.example.com", or null when it isn't a hospital's address. */
export function slugOfHost(host, site = main.host) {
  if (!host?.endsWith(`.${site}`)) return null;
  const slug = host.slice(0, -site.length - 1);
  return isSlug(slug) ? slug : null;
}
