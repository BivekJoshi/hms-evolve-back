import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readFlag, readText } from '../../utils/readBody.js';

/** The rooms operations are planned in. A short list, so it isn't paged. */

const roomSelect = { id: true, name: true, isActive: true };

export const listRooms = (hospitalId) => prisma.operatingRoom.findMany({ where: { hospitalId }, select: roomSelect, orderBy: [{ isActive: 'desc' }, { name: 'asc' }] });

async function readName(hospitalId, body, exceptId) {
  const name = readText(body, 'name', 'Name', { maxLength: 80, required: true });
  const taken = await prisma.operatingRoom.count({ where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  if (taken) throw ApiError.conflict('There is already a room with this name');
  return name;
}

export async function createRoom(hospitalId, body) {
  return prisma.operatingRoom.create({ data: { hospitalId, name: await readName(hospitalId, body) }, select: roomSelect });
}

/** Rename a room, or turn it off: what is already planned in it stays. */
export async function updateRoom(hospitalId, id, body) {
  if (!(await prisma.operatingRoom.count({ where: { id, hospitalId } }))) throw ApiError.notFound('Room not found');
  const data = body.name === undefined ? { isActive: readFlag(body.isActive, 'isActive') } : { name: await readName(hospitalId, body, id) };
  return prisma.operatingRoom.update({ where: { id }, data, select: roomSelect });
}
