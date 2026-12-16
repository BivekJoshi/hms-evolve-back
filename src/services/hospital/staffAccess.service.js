import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { endSessions, listSessions } from '../auth/session.service.js';
import { clearTwoStep } from '../auth/twoStep.service.js';

/** How a member of staff signs in, for their admin: a lost phone or a computer left signed in elsewhere. */

async function findStaff(hospitalId, staffId) {
  const person = await prisma.user.findFirst({ where: { id: staffId, hospitalId }, select: { id: true, name: true, email: true, lastLogin: true, twoStepOn: true } });
  if (!person) throw ApiError.notFound('Staff account not found');
  return person;
}

/** Your own is on your account page, where it asks for your password. */
async function findOther(admin, staffId) {
  if (staffId === admin.id) throw ApiError.badRequest('Use your account page for your own sign-in');
  return findStaff(admin.hospitalId, staffId);
}

export async function readAccess(hospitalId, staffId) {
  const { lastLogin, twoStepOn } = await findStaff(hospitalId, staffId);
  return { lastLogin, twoStepOn, sessions: await listSessions(staffId) };
}

export async function signOutStaff(admin, staffId) {
  const person = await findOther(admin, staffId);
  await endSessions(person.id);
  return person;
}

/** They lost their phone and their recovery codes. Their password still holds. */
export async function turnOffStaffTwoStep(admin, staffId) {
  const person = await findOther(admin, staffId);
  if (!person.twoStepOn) throw ApiError.conflict(`${person.name} signs in with a password only`);
  await clearTwoStep(person);
  return person;
}
