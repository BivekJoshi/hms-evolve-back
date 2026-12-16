import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';
import { findRecord } from './patientAccess.service.js';

/**
 * The patient's doctors who don't work here. For nurses and doctors only: which
 * specialist someone sees says what they are ill with.
 */

const readDoctor = (body) => ({
  name: readText(body, 'name', 'Name', { maxLength: 160, required: true }),
  treats: readText(body, 'treats', 'What they treat', { maxLength: 120, required: true }),
  place: readText(body, 'place', 'Hospital or clinic', { maxLength: 160 }),
  phone: readText(body, 'phone', 'Phone number', { maxLength: 50 }),
});

export const readDoctorsElsewhere = (patientId) =>
  prisma.patientDoctor.findMany({ where: { patientId, removedAt: null }, select: { id: true, name: true, treats: true, place: true, phone: true }, orderBy: { id: 'asc' } });

/** Change one that is still on the record, or say it is not there. */
async function change(user, patientId, id, data) {
  const { count } = await prisma.patientDoctor.updateMany({ where: { id, patientId, hospitalId: user.hospitalId, removedAt: null }, data });
  if (!count) throw ApiError.notFound('Doctor not found');
}

export async function addDoctorElsewhere(user, patientId, body) {
  await findRecord(user, patientId);
  await prisma.patientDoctor.create({ data: { ...readDoctor(body), hospitalId: user.hospitalId, patientId, addedById: user.id } });
}

export async function updateDoctorElsewhere(user, patientId, id, body) {
  await findRecord(user, patientId);
  await change(user, patientId, id, readDoctor(body));
}

export async function removeDoctorElsewhere(user, patientId, id) {
  await findRecord(user, patientId);
  await change(user, patientId, id, { removedAt: new Date(), removedById: user.id });
}
