import { ApiError } from './ApiError.js';

/**
 * bcrypt reads only the first 72 *bytes* of a password and silently ignores the
 * rest, so anything longer is refused rather than accepted half-checked.
 * Bytes, not characters: a Devanagari letter is three bytes.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_BYTES = 72;

export const passwordTooLong = (password) =>
  Buffer.byteLength(String(password ?? ''), 'utf8') > PASSWORD_MAX_BYTES;

export function assertPasswordRules(password, label = 'The password') {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    throw ApiError.badRequest(`${label} must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
  if (passwordTooLong(password)) {
    throw ApiError.badRequest(
      `${label} is too long. Use at most ${PASSWORD_MAX_BYTES} English letters, numbers and symbols; ` +
        'Nepali letters take more room, so a Nepali password has to be shorter',
    );
  }
}
