import bcryptjs from 'bcryptjs';

const SALT_ROUNDS = 10;

// Compared against when there is no such account, so a wrong email takes as long
// as a wrong password and response timing doesn't reveal who has an account.
const DUMMY_HASH = bcryptjs.hashSync('hms-evolve-timing-placeholder', SALT_ROUNDS);

export const hashPassword = (password) => bcryptjs.hash(password, SALT_ROUNDS);

/** Whether the password matches. Pass no hash when the account doesn't exist: always false. */
export async function passwordMatches(password, hash) {
  const matches = await bcryptjs.compare(password, hash || DUMMY_HASH);
  return matches && Boolean(hash);
}
