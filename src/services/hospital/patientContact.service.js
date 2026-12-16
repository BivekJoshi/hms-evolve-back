import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';
import { findRecord } from './patientAccess.service.js';

/** Whom to call about a patient. Anyone who may open the record keeps them up to date. */

const readContact = (body) => ({
  name: readText(body, 'name', 'Name', { maxLength: 160, required: true }),
  relation: readText(body, 'relation', 'Relation', { maxLength: 60, required: true }),
  phone: readText(body, 'phone', 'Phone number', { maxLength: 50, required: true }),
  address: readText(body, 'address', 'Address', { maxLength: 255 }),
  callFirst: body.callFirst === true,
});

/** Only one is called first: marking another one moves the mark. */
function saveContact(patientId, contact, save) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
    if (contact.callFirst) await tx.patientContact.updateMany({ where: { patientId, callFirst: true, removedAt: null }, data: { callFirst: false } });
    return save(tx);
  });
}

const notFound = () => ApiError.notFound('Contact not found');

export async function addContact(user, patientId, body) {
  await findRecord(user, patientId);
  const contact = readContact(body);
  await saveContact(patientId, contact, (tx) => tx.patientContact.create({ data: { ...contact, hospitalId: user.hospitalId, patientId, addedById: user.id } }));
}

export async function updateContact(user, patientId, id, body) {
  await findRecord(user, patientId);
  const contact = readContact(body);
  const { count } = await saveContact(patientId, contact, (tx) => tx.patientContact.updateMany({ where: { id, patientId, removedAt: null }, data: contact }));
  if (!count) throw notFound();
}

export async function removeContact(user, patientId, id) {
  await findRecord(user, patientId);
  const { count } = await prisma.patientContact.updateMany({ where: { id, patientId, removedAt: null }, data: { removedAt: new Date(), removedById: user.id } });
  if (!count) throw notFound();
}
