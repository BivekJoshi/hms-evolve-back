import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { passwordMatches } from '../../utils/password.js';
import { isId } from '../../utils/readBody.js';
import { writeSignIn } from './audit.service.js';

/**
 * A second person standing beside the one who is signed in, and typing their own
 * password: for controlled medicines, and for high-alert ones on the ward. Routes
 * that ask for one carry `witnessLimiter` (middleware/rateLimit.js).
 */

/** Colleagues with one of these roles, without the person asking. */
export const listColleagues = (user, roles) =>
  prisma.user.findMany({ where: { hospitalId: user.hospitalId, isActive: true, role: { in: roles }, id: { not: user.id } }, select: { id: true, name: true, role: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] });

/** The id of the colleague in `witnessId`, `witnessPassword`. Ask before a transaction: it is slow. */
export async function askWitness(user, body, { roles, missing }) {
  if (!isId(body.witnessId) || typeof body.witnessPassword !== 'string' || !body.witnessPassword) {
    throw ApiError.badRequest(missing, { code: 'WITNESS_NEEDED' });
  }
  if (body.witnessId === user.id) throw ApiError.badRequest('The witness must be someone else', { code: 'WITNESS_NEEDED' });
  const witness = await prisma.user.findFirst({
    where: { id: body.witnessId, hospitalId: user.hospitalId, isActive: true, role: { in: roles } },
    select: { id: true, password: true, hospital: { select: { id: true, status: true } } },
  });
  if (!(await passwordMatches(body.witnessPassword, witness?.password))) {
    if (witness) await writeSignIn({ userId: witness.id, hospital: witness.hospital, kind: 'SIGN_IN_FAILED', text: 'Wrong password as a witness' });
    throw ApiError.forbidden('This password does not belong to the colleague you chose', { code: 'WRONG_WITNESS' });
  }
  return witness.id;
}
