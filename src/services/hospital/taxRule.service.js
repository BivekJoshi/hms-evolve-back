import { TaxScope } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readChoice, readFlag, readText } from '../../utils/readBody.js';

/**
 * The taxes a hospital adds to its bills. Its admin sets them; with no active
 * rule there is no tax. A change affects new bills only: each bill keeps a copy
 * of the taxes it was made with.
 */

const taxRuleSelect = { id: true, name: true, ratePercent: true, appliesTo: true, isActive: true };

const toTaxRule = (rule) => ({ ...rule, ratePercent: Number(rule.ratePercent) });

export async function listTaxRules(hospitalId, { activeOnly = false } = {}) {
  const rules = await prisma.taxRule.findMany({
    where: { hospitalId, ...(activeOnly ? { isActive: true } : {}) },
    select: taxRuleSelect,
    orderBy: [{ isActive: 'desc' }, { id: 'asc' }],
  });
  return rules.map(toTaxRule);
}

function readRate(raw) {
  const rate = Number(raw);
  if (raw === null || raw === '' || typeof raw === 'boolean' || !Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw ApiError.badRequest('The rate must be a percentage from 0 to 100');
  }
  return Math.round(rate * 100) / 100;
}

const readScope = (value) =>
  readChoice(value, Object.values(TaxScope), 'Choose what the tax applies to: everything, consultations or services');

async function readName(hospitalId, body, exceptId) {
  const name = readText(body, 'name', 'Tax name', { maxLength: 60, required: true });
  const taken = await prisma.taxRule.findFirst({
    where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('There is already a tax with this name');
  return name;
}

export async function createTaxRule(hospitalId, body) {
  const data = {
    hospitalId,
    ratePercent: readRate(body.ratePercent),
    appliesTo: readScope(body.appliesTo ?? 'ALL'),
    name: await readName(hospitalId, body),
  };
  return toTaxRule(await prisma.taxRule.create({ data, select: taxRuleSelect }));
}

export async function updateTaxRule(hospitalId, taxRuleId, body) {
  const rule = await prisma.taxRule.findFirst({ where: { id: taxRuleId, hospitalId }, select: { id: true } });
  if (!rule) throw ApiError.notFound('Tax rule not found');

  const data = {};
  if (body.name !== undefined) data.name = await readName(hospitalId, body, taxRuleId);
  if (body.ratePercent !== undefined) data.ratePercent = readRate(body.ratePercent);
  if (body.appliesTo !== undefined) data.appliesTo = readScope(body.appliesTo);
  if (body.isActive !== undefined) data.isActive = readFlag(body.isActive, 'isActive');
  return toTaxRule(await prisma.taxRule.update({ where: { id: taxRuleId }, data, select: taxRuleSelect }));
}
