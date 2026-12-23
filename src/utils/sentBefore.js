import { ApiError } from './ApiError.js';

const plain = (value) => (value instanceof Date ? value.getTime() : (value ?? null));

/**
 * The same form sent twice is saved once (its request key). Whoever changed something in it
 * before sending it again has to know that the first one counts: `sent` is what was saved,
 * `now` the fields to hold against it, `as` how to say what was saved.
 */
export function assertSame(sent, now, as) {
  if (Object.keys(now).every((field) => plain(sent[field]) === plain(now[field]))) return;
  throw ApiError.conflict(`This was already saved, ${as}. Close the form and look at it before you send anything more.`, { code: 'ALREADY_SENT' });
}
