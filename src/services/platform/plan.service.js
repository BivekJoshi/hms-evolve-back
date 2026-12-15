import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';

/**
 * Subscription plans. Platform admins create and edit them; hospitals pick an
 * active one in the KYB wizard (services/hospital/kyb.service.js).
 *
 * Turning a plan off stops offering it to new hospitals and leaves those
 * already on it alone. A plan with hospitals on it can't be deleted.
 */

const MAX_PRICE = 9_999_999_999.99; // DECIMAL(12, 2)
const MAX_USERS = 1_000_000;
const MAX_SORT_ORDER = 10_000;
const MAX_FEATURES = 20;
const MAX_FEATURE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2000;

const PLAN_ORDER = [{ sortOrder: 'asc' }, { priceMonthly: 'asc' }, { id: 'asc' }];

/** What a hospital choosing a plan sees. */
const offeredPlanSelect = {
  id: true,
  code: true,
  name: true,
  description: true,
  priceMonthly: true,
  priceYearly: true,
  currency: true,
  maxUsers: true,
  features: true,
};

/** Prices come out of Postgres as Decimals; the API sends plain numbers. */
const toPrice = (value) => (value === null || value === undefined ? null : Number(value));

/** A plan row as the API sends it. Works on any subset of its columns. */
export function toPlan(plan) {
  if (!plan) return null;
  const shaped = { ...plan };
  if ('priceMonthly' in plan) shaped.priceMonthly = toPrice(plan.priceMonthly);
  if ('priceYearly' in plan) shaped.priceYearly = toPrice(plan.priceYearly);
  if ('features' in plan) shaped.features = Array.isArray(plan.features) ? plan.features : [];
  return shaped;
}

// -----------------------------------------------------------------------------
// Reading the request body
// -----------------------------------------------------------------------------

const isBlank = (value) => value === null || value === undefined || value === '';

function readText(body, field, label, { maxLength, required = false }) {
  const raw = body[field];
  if (raw !== undefined && raw !== null && typeof raw !== 'string') {
    throw ApiError.badRequest(`${label} must be text`);
  }
  const value = (raw ?? '').trim();
  if (required && !value) throw ApiError.badRequest(`${label} is required`);
  if (value.length > maxLength) throw ApiError.badRequest(`${label} must be ${maxLength} characters or fewer`);
  return value || null;
}

function readPrice(raw, label) {
  const value = Number(raw);
  if (typeof raw === 'boolean' || !Number.isFinite(value)) throw ApiError.badRequest(`${label} must be a number`);
  if (value < 0) throw ApiError.badRequest(`${label} can't be negative`);
  if (value > MAX_PRICE) throw ApiError.badRequest(`${label} is too large`);
  return Math.round(value * 100) / 100;
}

function readWholeNumber(raw, label, { min, max }) {
  const value = Number(raw);
  if (typeof raw === 'boolean' || !Number.isInteger(value)) throw ApiError.badRequest(`${label} must be a whole number`);
  if (value < min || value > max) throw ApiError.badRequest(`${label} must be from ${min} to ${max}`);
  return value;
}

/** "Standard plus" or "standard-plus" → "STANDARD_PLUS". */
const toCode = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

function readFeatures(raw) {
  if (!Array.isArray(raw)) throw ApiError.badRequest('Features must be a list');
  const features = raw.map((item) => {
    if (typeof item !== 'string') throw ApiError.badRequest('Each feature must be text');
    const text = item.trim();
    if (text.length > MAX_FEATURE_LENGTH) {
      throw ApiError.badRequest(`Keep each feature under ${MAX_FEATURE_LENGTH} characters`);
    }
    return text;
  });
  const kept = features.filter(Boolean);
  if (kept.length > MAX_FEATURES) throw ApiError.badRequest(`List at most ${MAX_FEATURES} features`);
  return kept;
}

/**
 * Column values from the request body, refusing anything malformed. With
 * `partial` (an edit), fields left out of the body stay as they are.
 */
function readPlanBody(body, { partial }) {
  const data = {};
  const has = (field) => body[field] !== undefined;

  if (!partial || has('name')) {
    data.name = readText(body, 'name', 'Plan name', { maxLength: 120, required: true });
  }

  if (has('code') || !partial) {
    // A new plan without a code gets one from its name.
    const code = toCode(isBlank(body.code) && !partial ? data.name : body.code);
    if (!code) throw ApiError.badRequest('Plan code must contain letters or numbers');
    if (code.length > 50) throw ApiError.badRequest('Plan code must be 50 characters or fewer');
    data.code = code;
  }

  if (has('description')) {
    data.description = readText(body, 'description', 'Description', { maxLength: MAX_DESCRIPTION_LENGTH });
  }

  if (!partial || has('priceMonthly')) {
    if (isBlank(body.priceMonthly)) throw ApiError.badRequest('Monthly price is required');
    data.priceMonthly = readPrice(body.priceMonthly, 'Monthly price');
  }

  if (has('priceYearly')) {
    data.priceYearly = isBlank(body.priceYearly) ? null : readPrice(body.priceYearly, 'Yearly price');
  }

  if (has('currency')) {
    const currency = String(body.currency ?? '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw ApiError.badRequest('Currency must be a 3-letter code, such as NPR');
    data.currency = currency;
  }

  if (has('maxUsers')) {
    data.maxUsers = isBlank(body.maxUsers)
      ? null
      : readWholeNumber(body.maxUsers, 'Staff accounts', { min: 1, max: MAX_USERS });
  }

  if (has('features')) data.features = readFeatures(body.features);

  if (has('isActive')) {
    if (typeof body.isActive !== 'boolean') throw ApiError.badRequest('isActive must be true or false');
    data.isActive = body.isActive;
  }

  if (has('sortOrder') && !isBlank(body.sortOrder)) {
    data.sortOrder = readWholeNumber(body.sortOrder, 'Display order', { min: 0, max: MAX_SORT_ORDER });
  }

  return data;
}

async function assertCodeFree(code, exceptId) {
  const existing = await prisma.plan.findUnique({ where: { code }, select: { id: true } });
  if (existing && existing.id !== exceptId) {
    throw ApiError.conflict(`Another plan already uses the code ${code}`);
  }
}

async function findPlan(planId) {
  const plan = await prisma.plan.findUnique({ where: { id: Number(planId) || 0 } });
  if (!plan) throw ApiError.notFound('Plan not found');
  return plan;
}

// -----------------------------------------------------------------------------
// Offered plans (hospitals)
// -----------------------------------------------------------------------------

/** The plans a hospital can choose from, cheapest tier first. */
export async function listOfferedPlans() {
  const plans = await prisma.plan.findMany({
    where: { isActive: true },
    orderBy: PLAN_ORDER,
    select: offeredPlanSelect,
  });
  return plans.map(toPlan);
}

// -----------------------------------------------------------------------------
// Platform admin
// -----------------------------------------------------------------------------

/** Every plan, offered or not, with how many hospitals are on it and how many of those are live. */
export async function listAdminPlans() {
  const [plans, active] = await Promise.all([
    prisma.plan.findMany({
      orderBy: PLAN_ORDER,
      include: { _count: { select: { hospitals: true } } },
    }),
    prisma.hospital.groupBy({
      by: ['planId'],
      where: { status: 'ACTIVE', planId: { not: null } },
      _count: { _all: true },
    }),
  ]);
  const activeByPlan = new Map(active.map((row) => [row.planId, row._count._all]));

  return plans.map(({ _count, ...plan }) => ({
    ...toPlan(plan),
    hospitalCount: _count.hospitals,
    activeHospitalCount: activeByPlan.get(plan.id) ?? 0,
  }));
}

export async function createPlan(body = {}) {
  const data = readPlanBody(body, { partial: false });
  await assertCodeFree(data.code);
  return toPlan(await prisma.plan.create({ data }));
}

export async function updatePlan(planId, body = {}) {
  const plan = await findPlan(planId);
  const data = readPlanBody(body, { partial: true });
  if (!Object.keys(data).length) throw ApiError.badRequest('Nothing to update');
  if (data.code) await assertCodeFree(data.code, plan.id);

  return toPlan(await prisma.plan.update({ where: { id: plan.id }, data }));
}

export async function deletePlan(planId) {
  const plan = await findPlan(planId);
  const inUse = await prisma.hospital.count({ where: { planId: plan.id } });
  if (inUse) {
    throw ApiError.badRequest(
      `${inUse} ${inUse === 1 ? 'hospital is' : 'hospitals are'} on this plan. Turn it off instead, so no one new can choose it.`,
      { code: 'PLAN_IN_USE' },
    );
  }
  await prisma.plan.delete({ where: { id: plan.id } });
  return plan;
}
