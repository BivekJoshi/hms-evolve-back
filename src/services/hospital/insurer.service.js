import { ClaimedBy, InsurerKind } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readChoice, readFlag, readPercent, readText } from '../../utils/readBody.js';

/**
 * The insurers a hospital works with, and how each one works. The hospital's
 * admin sets them up, because the rules differ and keep changing. A short list,
 * so it isn't paged.
 */

export const insurerSelect = {
  id: true,
  name: true,
  kind: true,
  claimedBy: true,
  patientPercent: true,
  discountPercent: true,
  phone: true,
  note: true,
  isActive: true,
};

export const toInsurer = (insurer) => ({
  ...insurer,
  patientPercent: insurer.patientPercent && Number(insurer.patientPercent),
  discountPercent: Number(insurer.discountPercent),
});

export async function listInsurers(hospitalId, { activeOnly = false } = {}) {
  const insurers = await prisma.insurer.findMany({
    where: { hospitalId, ...(activeOnly ? { isActive: true } : {}) },
    select: insurerSelect,
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });
  return insurers.map(toInsurer);
}

async function readName(hospitalId, body, exceptId) {
  const name = readText(body, 'name', 'Insurer name', { maxLength: 160, required: true });
  const taken = await prisma.insurer.findFirst({
    where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('This insurer is already on the list');
  return name;
}

/** Name and terms together: the patient's share only means something with how it is claimed. */
async function readInsurer(hospitalId, body, exceptId) {
  const claimedBy = readChoice(body.claimedBy, Object.values(ClaimedBy), 'Choose who claims the money');
  return {
    kind: readChoice(body.kind, Object.values(InsurerKind), 'Choose what kind of insurance it is'),
    claimedBy,
    patientPercent: claimedBy === 'PATIENT' ? null : readPercent(body.patientPercent, "The patient's share"),
    discountPercent: readPercent(body.discountPercent || 0, 'The discount'),
    phone: readText(body, 'phone', 'Phone number', { maxLength: 50 }),
    note: readText(body, 'note', 'The note', { maxLength: 500 }),
    name: await readName(hospitalId, body, exceptId),
  };
}

export async function createInsurer(hospitalId, body) {
  const data = { ...(await readInsurer(hospitalId, body)), hospitalId };
  return toInsurer(await prisma.insurer.create({ data, select: insurerSelect }));
}

async function change(hospitalId, insurerId, readData) {
  const insurer = await prisma.insurer.findFirst({ where: { id: insurerId, hospitalId }, select: { id: true } });
  if (!insurer) throw ApiError.notFound('Insurer not found');
  return toInsurer(await prisma.insurer.update({ where: { id: insurerId }, data: await readData(), select: insurerSelect }));
}

export const updateInsurer = (hospitalId, insurerId, body) => change(hospitalId, insurerId, () => readInsurer(hospitalId, body, insurerId));

/** Turned off, it is no longer offered. Patients who have it keep it on record. */
export const switchInsurer = (hospitalId, insurerId, body) =>
  change(hospitalId, insurerId, () => ({ isActive: readFlag(body.isActive, 'isActive') }));
