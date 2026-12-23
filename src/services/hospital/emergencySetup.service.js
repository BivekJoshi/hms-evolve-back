import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readPrice, readWholeNumber } from '../../utils/readBody.js';

/**
 * How this hospital runs its emergency department. The target minutes are its own: until
 * somebody enters them nobody counts as overdue.
 */

export const PRIORITIES = [1, 2, 3, 4, 5];
const MAX_PLACES = 100;

export const toSetup = (row) => ({
  minutes: Object.fromEntries(PRIORITIES.map((priority) => [priority, row?.[`minutes${priority}`] ?? null])),
  fee: row?.fee === null || row?.fee === undefined ? null : Number(row.fee),
  places: row?.places ?? [],
});

export const readSetup = async (hospitalId, db = prisma) => toSetup(await db.emergencySetup.findUnique({ where: { hospitalId } }));

const isBlank = (value) => value === undefined || value === null || value === '';

function readPlaces(raw = []) {
  if (!Array.isArray(raw) || raw.length > MAX_PLACES) throw ApiError.badRequest(`Enter at most ${MAX_PLACES} places`);
  const places = raw.map((place) => (typeof place === 'string' ? place.trim() : '')).filter(Boolean);
  if (places.some((place) => place.length > 80)) throw ApiError.badRequest('The name of a place must be 80 characters or fewer');
  return [...new Set(places)];
}

/** All of it together: `{ minutes: { 1: 0, 2: 10 }, fee, places }`. What is empty is not set. */
export async function saveSetup(hospitalId, body) {
  const minutes = PRIORITIES.map((priority) => {
    const typed = body.minutes?.[priority];
    return isBlank(typed) ? null : readWholeNumber(typed, `The minutes for priority ${priority}`, { min: 0, max: 1440 });
  });
  const known = minutes.filter((value) => value !== null);
  if (known.some((value, i) => i && value < known[i - 1])) throw ApiError.badRequest('A more urgent priority can not wait longer than a less urgent one');
  const data = {
    ...Object.fromEntries(PRIORITIES.map((priority, i) => [`minutes${priority}`, minutes[i]])),
    fee: isBlank(body.fee) ? null : readPrice(body.fee, 'The fee'),
    places: readPlaces(body.places),
  };
  return toSetup(await prisma.emergencySetup.upsert({ where: { hospitalId }, create: { ...data, hospitalId }, update: data }));
}
