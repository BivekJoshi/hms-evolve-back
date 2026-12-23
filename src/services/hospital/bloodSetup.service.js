import { BloodComponent } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { BLOOD_GROUPS, COMPONENT_NAMES } from '../../utils/bloodMatch.js';
import { readChoice, readFlag, readId, readText, readWholeNumber } from '../../utils/readBody.js';
import { listSources } from './bloodUnit.service.js';
import { listServices } from './priceList.service.js';

/**
 * How the blood bank works in this hospital: the tests every unit needs, how long each
 * component keeps, how much should be there and what is charged. All of it is the
 * hospital's to say. What it has not said is not assumed anywhere.
 */

const COMPONENTS = Object.values(BloodComponent);
const NOTHING_SET = { shelfLifeDays: null, warnDays: null, minimums: {}, serviceId: null };

/** `Map(component → { shelfLifeDays, warnDays, minimums, serviceId })`, every component in it. */
export async function readComponentSettings(hospitalId, db = prisma) {
  const rows = await db.bloodComponentSetting.findMany({ where: { hospitalId }, select: { component: true, shelfLifeDays: true, warnDays: true, minimums: true, serviceId: true } });
  const set = new Map(rows.map(({ component, ...setting }) => [component, setting]));
  return new Map(COMPONENTS.map((component) => [component, set.get(component) ?? NOTHING_SET]));
}

export const readBankRules = (hospitalId, db = prisma) => db.hospital.findUnique({ where: { id: hospitalId }, select: { donorRestDays: true, matchHours: true } });

export async function getSetup(hospitalId) {
  const [settings, rules, tests, services, sources] = await Promise.all([
    readComponentSettings(hospitalId),
    readBankRules(hospitalId),
    prisma.bloodScreeningTest.findMany({ where: { hospitalId }, select: { id: true, name: true, isActive: true }, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] }),
    listServices(hospitalId, { activeOnly: true }),
    listSources(hospitalId),
  ]);
  return { components: [...settings].map(([component, setting]) => ({ component, ...setting })), ...rules, tests, services, sources };
}

const readOptional = (raw, label, limits) => (raw === undefined || raw === null || raw === '' ? null : readWholeNumber(raw, label, limits));

/** Fields left out stay as they are, so that two people changing different things don't undo each other. */
const onlySent = (body, data) => Object.fromEntries(Object.entries(data).filter(([field]) => body[field] !== undefined));

export async function saveRules(hospitalId, body) {
  const data = onlySent(body, {
    donorRestDays: readOptional(body.donorRestDays, 'Days between two donations', { min: 1, max: 1000 }),
    matchHours: readOptional(body.matchHours, 'Hours a match holds', { min: 1, max: 1000 }),
  });
  await prisma.hospital.update({ where: { id: hospitalId }, data });
}

function readMinimums(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('Enter the smallest stock for each group');
  const entries = BLOOD_GROUPS.map((group) => [group, readOptional(raw[group], `The smallest stock of ${group}`, { min: 0, max: 1000 })]);
  return Object.fromEntries(entries.filter(([, count]) => count));
}

export async function saveComponent(hospitalId, body) {
  const component = readChoice(body.component, COMPONENTS, 'Choose a component');
  const serviceId = body.serviceId ? readId(body.serviceId, 'Choose a price') : null;
  if (serviceId && !(await prisma.service.count({ where: { id: serviceId, hospitalId, isActive: true } }))) throw ApiError.badRequest('This is no longer on the price list');
  const data = onlySent(body, {
    shelfLifeDays: readOptional(body.shelfLifeDays, 'Days it keeps', { min: 1, max: 5000 }),
    warnDays: readOptional(body.warnDays, 'Days to warn before', { min: 1, max: 365 }),
    minimums: readMinimums(body.minimums),
    serviceId,
  });
  await prisma.bloodComponentSetting.upsert({ where: { hospitalId_component: { hospitalId, component } }, create: { ...data, hospitalId, component }, update: data });
  return `Settings for ${COMPONENT_NAMES[component]} saved`;
}

export async function addScreeningTest(hospitalId, body) {
  const name = readText(body, 'name', 'The test', { maxLength: 80, required: true });
  const known = await prisma.bloodScreeningTest.findFirst({ where: { hospitalId, name: { equals: name, mode: 'insensitive' } }, select: { id: true } });
  const taken = () => ApiError.conflict('This test is already on the list', { code: 'TEST_EXISTS' });
  if (known) throw taken();
  try {
    await prisma.bloodScreeningTest.create({ data: { hospitalId, name } });
  } catch (error) {
    throw error.code === 'P2002' ? taken() : error; // two people at once
  }
  return `${name} is needed for every unit now`;
}

/** On or off. Units already cleared stay cleared; those still being tested go by the list as it is now. */
export async function turnScreeningTest(hospitalId, id, body) {
  const isActive = readFlag(body.isActive, 'isActive');
  const test = await prisma.bloodScreeningTest.findFirst({ where: { id, hospitalId }, select: { name: true } });
  if (!test) throw ApiError.notFound('Test not found');
  await prisma.bloodScreeningTest.update({ where: { id }, data: { isActive } });
  return isActive ? `${test.name} is needed for every unit now` : `${test.name} is no longer needed for units`;
}
