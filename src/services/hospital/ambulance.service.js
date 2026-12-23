import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readFlag, readPhone, readText } from '../../utils/readBody.js';

/** The hospital's ambulances, and which of them can go out now. A short list, so it isn't paged. */

/** A trip that has an ambulance keeps it until it is back. */
export const isOut = { backAt: null, cancelledAt: null };

const ambulanceSelect = {
  id: true, plateNo: true, driverName: true, driverPhone: true, note: true, isInService: true,
  trips: { where: isOut, select: { id: true, pickUp: true, destination: true, leftAt: true, reachedAt: true }, take: 1 },
};

/** `state`: FREE, OUT (with its `trip`) or OFF, not in service. */
function toAmbulance({ trips: [trip], ...ambulance }) {
  let state = ambulance.isInService ? 'FREE' : 'OFF';
  if (trip) state = 'OUT';
  return { ...ambulance, state, trip: trip ?? null };
}

export async function listAmbulances(hospitalId) {
  const rows = await prisma.ambulance.findMany({ where: { hospitalId }, select: ambulanceSelect, orderBy: [{ isInService: 'desc' }, { plateNo: 'asc' }] });
  return rows.map(toAmbulance);
}

const readOne = async (hospitalId, id) => toAmbulance(await prisma.ambulance.findFirst({ where: { id, hospitalId }, select: ambulanceSelect }));

const readAmbulance = (body) => ({
  plateNo: readText(body, 'plateNo', 'The number plate', { maxLength: 40, required: true }).replace(/\s+/g, ' '),
  driverName: readText(body, 'driverName', 'The driver', { maxLength: 120 }),
  driverPhone: readPhone({ phone: body.driverPhone }),
  note: readText(body, 'note', 'The note', { maxLength: 255 }),
});

async function onePlate(write) {
  try {
    return await write();
  } catch (error) {
    throw error.code === 'P2002' ? ApiError.conflict('An ambulance with this number plate is on the list already') : error;
  }
}

async function change(hospitalId, id, data) {
  const { count } = await onePlate(() => prisma.ambulance.updateMany({ where: { id, hospitalId }, data }));
  if (!count) throw ApiError.notFound('Ambulance not found');
  return readOne(hospitalId, id);
}

export async function addAmbulance(hospitalId, body) {
  const { id } = await onePlate(() => prisma.ambulance.create({ data: { ...readAmbulance(body), hospitalId }, select: { id: true } }));
  return readOne(hospitalId, id);
}

export const changeAmbulance = async (hospitalId, id, body) => change(hospitalId, id, readAmbulance(body));

/** One that is out comes back first in any case; from then on it can't be chosen. */
export const setInService = async (hospitalId, id, body) => change(hospitalId, id, { isInService: readFlag(body.isInService, 'In service') });
