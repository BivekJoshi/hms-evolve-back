import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { readFlag, readText } from '../../utils/readBody.js';

/** A hospital's departments. A short list, so it isn't paged. */

const departmentSelect = { id: true, name: true, isActive: true, _count: { select: { doctors: true } } };

const toDepartment = ({ _count, ...department }) => ({ ...department, doctorCount: _count.doctors });

export async function listDepartments(hospitalId) {
  const rows = await prisma.department.findMany({
    where: { hospitalId },
    select: departmentSelect,
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });
  return rows.map(toDepartment);
}

async function readName(hospitalId, body, exceptId) {
  const name = readText(body, 'name', 'Department name', { maxLength: 120, required: true });
  const taken = await prisma.department.findFirst({
    where: { hospitalId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (taken) throw ApiError.conflict('There is already a department with this name');
  return name;
}

export async function createDepartment(hospitalId, body) {
  const name = await readName(hospitalId, body);
  return toDepartment(await prisma.department.create({ data: { hospitalId, name }, select: departmentSelect }));
}

export async function updateDepartment(hospitalId, departmentId, body) {
  const department = await prisma.department.findFirst({ where: { id: departmentId, hospitalId }, select: { id: true } });
  if (!department) throw ApiError.notFound('Department not found');

  const data = {};
  if (body.name !== undefined) data.name = await readName(hospitalId, body, departmentId);
  if (body.isActive !== undefined) data.isActive = readFlag(body.isActive, 'isActive');
  return toDepartment(await prisma.department.update({ where: { id: departmentId }, data, select: departmentSelect }));
}
