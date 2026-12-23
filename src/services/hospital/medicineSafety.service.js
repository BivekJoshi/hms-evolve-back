import { USUAL_HIGH_ALERT, USUAL_PAIRS, USUAL_TIME_CRITICAL } from '../../config/medicineSafety.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { describeMedicine, isCalled, isSameMedicine, plainName } from '../../utils/medicineMatch.js';
import { isId, readFlag, readText } from '../../utils/readBody.js';
import { fullName } from './medicine.service.js';

/**
 * What the hospital's pharmacist says about its medicines: which are high-alert, which
 * can't come late, and which pairs doctors are warned about. prescribing.service.js uses it.
 */

const MAX_PAIRS = 500;

/**
 * What the hospital's list says about medicines written as `{ medicineId?, name }`:
 * each described for comparing, with `isHighAlert` and `isTimeCritical`. A name written by hand counts as
 * the listed medicine of that name.
 */
export async function lookUp(hospitalId, lines) {
  const ids = lines.map((line) => line.medicineId).filter(Boolean);
  const listed = await prisma.medicine.findMany({
    where: { hospitalId, OR: [{ id: { in: ids } }, { contains: { not: null } }, { isHighAlert: true }, { isTimeCritical: true }] },
    select: { id: true, name: true, contains: true, isHighAlert: true, isTimeCritical: true },
  });
  return lines.map(({ medicineId, name }) => {
    const found = listed.filter((medicine) => (medicineId ? medicine.id === medicineId : isSameMedicine(medicine.name, name)));
    const contains = found.map((medicine) => medicine.contains).filter(Boolean).join(', ');
    return { ...describeMedicine({ name, contains }), isHighAlert: found.some((medicine) => medicine.isHighAlert), isTimeCritical: found.some((medicine) => medicine.isTimeCritical) };
  });
}

/** What is in a medicine someone knows by its brand, as the hospital's list says: "Flexon" → ["Ibuprofen", "Paracetamol"]. Only for the very same name. */
export async function contentsOf(hospitalId, names) {
  if (!names.length) return [];
  const listed = await prisma.medicine.findMany({ where: { hospitalId, contains: { not: null } }, select: { name: true, contains: true } });
  return names.map((name) =>
    listed.filter((medicine) => plainName(medicine.name) === plainName(name)).flatMap((medicine) => medicine.contains.split(',').map((part) => part.trim())),
  );
}

const pairSelect = { id: true, first: true, second: true, effect: true, isActive: true, createdAt: true, createdBy: { select: { name: true } } };
const isPair = (a, b) => plainName(a.first) === plainName(b.first) && plainName(a.second) === plainName(b.second);
const isSamePair = (a, b) => isPair(a, b) || isPair(a, { first: b.second, second: b.first });
const usualPairs = USUAL_PAIRS.map(([first, second, effect]) => ({ first, second, effect }));

export const activePairs = (hospitalId) => prisma.medicinePair.findMany({ where: { hospitalId, isActive: true }, select: { first: true, second: true, effect: true }, orderBy: { id: 'asc' } });

/** All the lists, and what is usual elsewhere but not on them yet. */
export async function readSafety(hospitalId) {
  const [medicines, pairs] = await Promise.all([
    prisma.medicine.findMany({ where: { hospitalId, OR: [{ isActive: true }, { isHighAlert: true }, { isTimeCritical: true }] }, select: { id: true, name: true, strength: true, form: true, contains: true, isActive: true, isHighAlert: true, isTimeCritical: true }, orderBy: [{ name: 'asc' }, { strength: 'asc' }, { id: 'asc' }] }),
    prisma.medicinePair.findMany({ where: { hospitalId }, select: pairSelect, orderBy: [{ isActive: 'desc' }, { first: 'asc' }, { second: 'asc' }] }),
  ]);
  const shown = ({ id, name, strength, form, contains, isActive }) => ({ id, name, strength, form, contains, isActive, fullName: fullName({ name, strength }) });
  const marked = (mark) => medicines.filter((medicine) => medicine[mark]).map(shown);
  const usual = (mark, names) =>
    medicines
      .filter((medicine) => medicine.isActive && !medicine[mark])
      .filter((medicine) => {
        const described = describeMedicine(medicine);
        return names.some((name) => isCalled(described, name));
      })
      .map(shown);
  return {
    highAlert: marked('isHighAlert'),
    usualHighAlert: usual('isHighAlert', USUAL_HIGH_ALERT),
    timeCritical: marked('isTimeCritical'),
    usualTimeCritical: usual('isTimeCritical', USUAL_TIME_CRITICAL),
    pairs: pairs.map(({ createdBy, ...pair }) => ({ ...pair, createdBy: createdBy.name })),
    usualPairs: usualPairs.filter((usual) => !pairs.some((pair) => isSamePair(pair, usual))),
  };
}

/** Put medicines on one of the two lists or take them off: `mark` is `isHighAlert` or `isTimeCritical`, `body` is `{ medicineIds, [mark] }`. */
export async function markMedicines(hospitalId, mark, body) {
  const { medicineIds } = body;
  if (!Array.isArray(medicineIds) || !medicineIds.length || !medicineIds.every(isId)) throw ApiError.badRequest('Choose at least one medicine');
  const value = readFlag(body[mark], mark);
  const ids = [...new Set(medicineIds)];
  const { count } = await prisma.medicine.updateMany({ where: { hospitalId, id: { in: ids } }, data: { [mark]: value } });
  if (count !== ids.length) throw ApiError.badRequest('A medicine is no longer on the list. Choose it again.');
  return readSafety(hospitalId);
}

const readEffect = (body) => readText(body, 'effect', 'What can happen', { maxLength: 255, required: true });

function readSide(body, field) {
  const name = readText(body, field, 'Each medicine or group', { maxLength: 120, required: true });
  if (plainName(name).length < 3) throw ApiError.badRequest('Write the name of a medicine or a group, such as Warfarin or NSAID');
  return name;
}

/** One pair, `{ first, second, effect }`, or with `{ usual: true }` all the usual ones that are missing. */
export async function addPair(user, body) {
  const { hospitalId } = user;
  const wanted = body.usual === true ? usualPairs : [{ first: readSide(body, 'first'), second: readSide(body, 'second'), effect: readEffect(body) }];
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR UPDATE`;
    const known = await tx.medicinePair.findMany({ where: { hospitalId }, select: { first: true, second: true } });
    const missing = wanted.filter((pair) => !known.some((other) => isSamePair(other, pair)));
    if (!missing.length) throw ApiError.conflict(body.usual === true ? 'All of them are on the list already' : 'This pair is already on the list');
    if (known.length + missing.length > MAX_PAIRS) throw ApiError.conflict(`A list has room for ${MAX_PAIRS} pairs`);
    await tx.medicinePair.createMany({ data: missing.map((pair) => ({ ...pair, hospitalId, createdById: user.id })) });
  });
  return readSafety(hospitalId);
}

/** `{ first?, second?, effect?, isActive? }` */
export async function changePair(hospitalId, id, body) {
  const pair = await prisma.medicinePair.findFirst({ where: { id, hospitalId }, select: { first: true, second: true } });
  if (!pair) throw ApiError.notFound('Pair not found');
  const data = {
    ...(body.first !== undefined ? { first: readSide(body, 'first') } : {}),
    ...(body.second !== undefined ? { second: readSide(body, 'second') } : {}),
    ...(body.effect !== undefined ? { effect: readEffect(body) } : {}),
    ...(body.isActive !== undefined ? { isActive: readFlag(body.isActive, 'isActive') } : {}),
  };
  const others = await prisma.medicinePair.findMany({ where: { hospitalId, id: { not: id } }, select: { first: true, second: true } });
  if (others.some((other) => isSamePair(other, { ...pair, ...data }))) throw ApiError.conflict('This pair is already on the list');
  await prisma.medicinePair.update({ where: { id }, data });
  return readSafety(hospitalId);
}
