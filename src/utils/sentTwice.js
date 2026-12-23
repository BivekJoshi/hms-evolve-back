import { ApiError } from './ApiError.js';

const plain = (value) => {
  if (value instanceof Date) return value.getTime();
  return value && typeof value === 'object' ? Number(value) : (value ?? null); // a decimal of the database
};

export const isSame = (saved, sent) => Object.entries(sent).every(([field, value]) => plain(saved?.[field]) === plain(value));

/**
 * For a form that arrives again under the same `requestKey`. The same words were already
 * saved, and that is the answer. Other words are not: whoever corrected them after a lost
 * answer must not be told that they are saved.
 */
export function assertSameAgain(saved, sent) {
  if (!isSame(saved, sent)) {
    throw ApiError.conflict('This was already saved, with other values. Close the form and look at what is written now.', { code: 'SAVED_BEFORE' });
  }
}
