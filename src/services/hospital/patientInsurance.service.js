import { insuranceCards, sniffDocument } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { isId, readDay, readId, readPercent, readText } from '../../utils/readBody.js';
import { insurerSelect, listInsurers, toInsurer } from './insurer.service.js';
import { getPatient } from './patient.service.js';

/**
 * What a patient is insured with. A patient can have more than one insurer, but
 * each only once. Every change answers with all of it, so the screen needs no
 * second request.
 */

const insuranceSelect = {
  id: true,
  memberNo: true,
  validFrom: true,
  validUntil: true,
  patientPercent: true,
  cardKey: true,
  createdAt: true,
  addedBy: { select: { name: true } },
  insurer: { select: insurerSelect },
};

/** Whether it can be used today. */
function stateOf({ insurer, validFrom, validUntil }) {
  const today = localDay();
  if (!insurer.isActive) return 'INSURER_OFF';
  if (validUntil && validUntil < today) return 'EXPIRED';
  return validFrom && validFrom > today ? 'NOT_STARTED' : 'VALID';
}

function toInsurance({ cardKey, addedBy, patientPercent, ...row }) {
  const insurance = {
    ...row,
    validFrom: fromDateColumn(row.validFrom),
    validUntil: fromDateColumn(row.validUntil),
    insurer: toInsurer(row.insurer),
  };
  const own = patientPercent && Number(patientPercent);
  return {
    ...insurance,
    ownPercent: own,
    /** What this patient pays of a bill the hospital claims; null when they always pay it all first. */
    patientPercent: insurance.insurer.claimedBy === 'PATIENT' ? null : (own ?? insurance.insurer.patientPercent),
    hasCard: Boolean(cardKey),
    addedBy: addedBy.name,
    state: stateOf(insurance),
  };
}

/** The patient, their insurance, and the insurers there are to choose from. */
export async function openInsurance(hospitalId, patientId) {
  const [patient, rows, insurers] = await Promise.all([
    getPatient(hospitalId, patientId),
    prisma.patientInsurance.findMany({ where: { hospitalId, patientId, removedAt: null }, select: insuranceSelect, orderBy: { id: 'asc' } }),
    listInsurers(hospitalId, { activeOnly: true }),
  ]);
  return { patient, insurances: rows.map(toInsurance), insurers };
}

/**
 * The discounts this patient's insurance gives today: `[{ id, insurer, memberNo,
 * discountPercent }]`. The admin set them on the insurer, so anyone who takes
 * payments may apply one.
 */
export async function insuranceDiscounts(hospitalId, patientId) {
  if (!isId(patientId)) return [];
  const rows = await prisma.patientInsurance.findMany({
    where: { hospitalId, patientId, removedAt: null, insurer: { isActive: true, discountPercent: { gt: 0 } } },
    select: insuranceSelect,
    orderBy: { id: 'asc' },
  });
  return rows
    .map(toInsurance)
    .filter((insurance) => insurance.state === 'VALID')
    .map(({ id, memberNo, insurer }) => ({ id, memberNo, insurer: insurer.name, discountPercent: insurer.discountPercent }));
}

function readTerms(body) {
  const day = (field, label) => (body[field] ? readDay(body[field], label) : null);
  const validFrom = day('validFrom', 'The first day');
  const validUntil = day('validUntil', 'The last day');
  if (validFrom && validUntil && validUntil < validFrom) throw ApiError.badRequest('The last day is before the first day');
  if (validUntil && validUntil < localDay()) throw ApiError.badRequest('This insurance has already ended. Ask the patient for a newer card.');
  const { ownPercent } = body;
  return {
    memberNo: readText(body, 'memberNo', 'Member number', { maxLength: 60, required: true }),
    validFrom: validFrom && toDateColumn(validFrom),
    validUntil: validUntil && toDateColumn(validUntil),
    patientPercent: ownPercent === undefined || ownPercent === null || ownPercent === '' ? null : readPercent(ownPercent, "This patient's share"),
  };
}

export async function addInsurance(user, patientId, body) {
  const { hospitalId } = user;
  await getPatient(hospitalId, patientId);
  const insurerId = readId(body.insurerId, 'Choose an insurer');
  const insurer = await prisma.insurer.findFirst({ where: { id: insurerId, hospitalId, isActive: true }, select: { name: true } });
  if (!insurer) throw ApiError.badRequest('Choose an insurer from the list');
  try {
    await prisma.patientInsurance.create({ data: { ...readTerms(body), hospitalId, patientId, insurerId, addedById: user.id } });
  } catch (error) {
    if (error.code !== 'P2002') throw error;
    throw ApiError.conflict(`This patient already has ${insurer.name} on record. Edit it instead.`, { code: 'ALREADY_INSURED' });
  }
  return openInsurance(hospitalId, patientId);
}

/** One that is still on record, or "not found". */
async function findInsurance(hospitalId, patientId, id) {
  const row = await prisma.patientInsurance.findFirst({
    where: { id, hospitalId, patientId, removedAt: null },
    select: { id: true, cardKey: true, cardMimeType: true },
  });
  if (!row) throw ApiError.notFound('Insurance not found');
  return row;
}

/** The insurer itself can't be changed: another insurer is another card. */
export async function updateInsurance(user, patientId, id, body) {
  await findInsurance(user.hospitalId, patientId, id);
  await prisma.patientInsurance.update({ where: { id }, data: readTerms(body) });
  return openInsurance(user.hospitalId, patientId);
}

export async function removeInsurance(user, patientId, id) {
  await findInsurance(user.hospitalId, patientId, id);
  await prisma.patientInsurance.updateMany({ where: { id, removedAt: null }, data: { removedAt: new Date(), removedById: user.id } });
  return openInsurance(user.hospitalId, patientId);
}

/** A photo or scan of the card. A new one takes the place of the old. */
export async function saveCard(user, patientId, id, file) {
  const { cardKey: oldKey } = await findInsurance(user.hospitalId, patientId, id);
  if (!file) throw ApiError.badRequest('Choose a photo of the card');
  const detected = sniffDocument(file.buffer);
  if (!detected) throw ApiError.badRequest('Upload a PDF, JPG or PNG file');

  const cardKey = await insuranceCards.save(user.hospitalId, file.buffer, detected.ext);
  // Of two uploads at once, one wins and the other's file is not left behind.
  const { count } = await prisma.patientInsurance.updateMany({ where: { id, cardKey: oldKey, removedAt: null }, data: { cardKey, cardMimeType: detected.mime } });
  if (!count) {
    await insuranceCards.remove(cardKey);
    throw ApiError.conflict('This card has just been changed. Look at it before uploading again.', { code: 'CHANGED' });
  }
  if (oldKey) await insuranceCards.remove(oldKey);
  return openInsurance(user.hospitalId, patientId);
}

/** Where the card's photo is, for someone who may see this patient. */
export async function findCard(hospitalId, patientId, id) {
  const { cardKey, cardMimeType } = await findInsurance(hospitalId, patientId, id);
  if (!cardKey) throw ApiError.notFound('There is no photo of this card');
  return { path: insuranceCards.pathOf(cardKey), mimeType: cardMimeType, fileName: `insurance-card-${id}.${cardKey.split('.').pop()}` };
}
