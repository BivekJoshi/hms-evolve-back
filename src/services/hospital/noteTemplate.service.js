import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readText } from '../../utils/readBody.js';
import { assertListed, readMedicines } from './consultation.service.js';

/**
 * Notes and prescriptions a doctor starts from. Each belongs to the doctor who wrote
 * it, who may share it with the others. Using one copies its words into the form, so
 * changing it later changes no patient's record.
 */

const NOTE_LENGTH = 5000;
const MAX_OWN = 100;

const select = { id: true, name: true, isShared: true, complaint: true, findings: true, diagnosis: true, advice: true, medicines: true, owner: { select: { id: true, name: true } } };
const toTemplate = (user) => ({ owner, ...template }) => ({ ...template, isMine: owner.id === user.id, owner: owner.name });

/** The doctor's own first, then what colleagues share. */
export async function listTemplates(user) {
  const rows = await prisma.noteTemplate.findMany({ where: { hospitalId: user.hospitalId, OR: [{ ownerId: user.id }, { isShared: true }] }, select, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  const templates = rows.map(toTemplate(user));
  return [...templates.filter((row) => row.isMine), ...templates.filter((row) => !row.isMine)];
}

async function readTemplate(user, body) {
  const note = (field, label) => readText(body, field, label, { maxLength: NOTE_LENGTH });
  const data = {
    name: readText(body, 'name', 'Name', { maxLength: 120, required: true }),
    isShared: body.isShared === true,
    complaint: note('complaint', 'The complaint'),
    findings: note('findings', 'The findings'),
    diagnosis: note('diagnosis', 'The diagnosis'),
    advice: note('advice', 'The advice'),
    medicines: readMedicines(body.medicines).map(({ position: _position, ...medicine }) => medicine),
  };
  if (!data.medicines.length && ![data.complaint, data.findings, data.diagnosis, data.advice].some(Boolean)) throw ApiError.badRequest('Write something to keep first');
  await assertListed(user.hospitalId, data.medicines);
  return data;
}

/** The same name again replaces the doctor's own one. */
export async function saveTemplate(user, body) {
  const data = await readTemplate(user, body);
  const own = { ownerId: user.id, name: { equals: data.name, mode: 'insensitive' } };
  const same = await prisma.noteTemplate.findFirst({ where: own, select: { id: true } });
  if (same && body.replace !== true) throw ApiError.conflict(`You already have a template "${data.name}". Replace it?`, { code: 'SAME_NAME' });
  if (same) await prisma.noteTemplate.update({ where: { id: same.id }, data });
  else {
    if ((await prisma.noteTemplate.count({ where: { ownerId: user.id } })) >= MAX_OWN) throw ApiError.conflict(`You have ${MAX_OWN} templates. Delete one first.`);
    await prisma.noteTemplate.create({ data: { ...data, hospitalId: user.hospitalId, ownerId: user.id } });
  }
  return listTemplates(user);
}

export async function deleteTemplate(user, id) {
  const { count } = await prisma.noteTemplate.deleteMany({ where: { id, ownerId: user.id, hospitalId: user.hospitalId } });
  if (!count) throw ApiError.notFound('Template not found');
  return listTemplates(user);
}
