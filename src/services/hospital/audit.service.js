import { isNameless, keepsDetails, namelessWords, NOT_WRITTEN, ONE_ENTRY_MINUTES, OPENINGS, OTHER_WORDS, RECORD_OPENED, RECORD_WRITTEN, REPEATING, tellsTooMuch } from '../../config/audit.js';
import prisma from '../../lib/prisma.js';
import { betweenDays, isDay, localDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { moveDay } from '../../utils/payMath.js';
import { isId } from '../../utils/readBody.js';
import { isMarkedNo } from '../../utils/search.js';
import { searchPatients } from './patient.service.js';

/** Who signed in, who changed what, and who opened which patient's record. Entries are only ever added. */

const MAX_DETAILS = 4000;
const HIDDEN = /password|requestKey/i;

/** Write one entry. If it fails the person's work still goes through, and the server's log says so. */
async function write(entry) {
  try {
    if (REPEATING.includes(entry.text)) {
      const since = new Date(Date.now() - ONE_ENTRY_MINUTES * 60 * 1000);
      const same = entry.text === RECORD_OPENED ? { patientId: entry.patientId } : { address: entry.address };
      if (await prisma.auditEntry.findFirst({ where: { userId: entry.userId, createdAt: { gt: since }, text: entry.text, ...same }, select: { id: true } })) return;
    }
    await prisma.auditEntry.create({ data: entry });
  } catch (error) {
    console.error('An audit entry could not be written:', error);
  }
}

/** Signing in, failed sign-ins and password changes, of people in a verified hospital. */
export async function writeSignIn({ userId, hospital, kind, text, ip }) {
  if (hospital?.status === 'ACTIVE') await write({ hospitalId: hospital.id, userId, kind, text, address: 'Sign in', ip });
}

const objectsIn = (answer) => Object.values(answer ?? {}).filter((value) => value && typeof value === 'object' && !Array.isArray(value));

/** Records in an address that belong to one patient. */
const OF_A_PATIENT = { admissionId: 'admission', appointmentId: 'appointment', orderId: 'labOrder', criticalId: 'criticalResult', imagingOrderId: 'imagingOrder', billId: 'bill', consultationId: 'consultation', taskId: 'staffTask', emergencyId: 'emergencyVisit', tripId: 'ambulanceTrip', certificateId: 'certificate', packageSaleId: 'packageSale' };

/** The patient a request was about: named in its address, or else in the answer (`{ patient }`, `{ bill: { patient } }`). */
async function patientOf(params, answer) {
  // The request went through, so every number in the address is this hospital's own.
  if (params.patientId) return Number(params.patientId);
  const param = Object.keys(OF_A_PATIENT).find((name) => params[name]);
  if (param) return (await prisma[OF_A_PATIENT[param]].findUnique({ where: { id: Number(params[param]) }, select: { patientId: true } }))?.patientId ?? null;
  return [answer, ...objectsIn(answer)].map((value) => value?.patient?.id).find(isId) ?? null;
}

/** The name of the price, person or ward that was changed. */
const nameIn = (answer) => objectsIn(answer).map((value) => value.name ?? value.title ?? value.plateNo).find((name) => typeof name === 'string') ?? null;

function detailsOf(path, body) {
  if (!keepsDetails(path) || !body) return undefined;
  const kept = Object.fromEntries(Object.entries(body).filter(([field, value]) => !HIDDEN.test(field) && value !== null && value !== ''));
  return Object.keys(kept).length && JSON.stringify(kept).length <= MAX_DETAILS ? kept : undefined;
}

/**
 * A request that went through. `path` is as in the router ("/services/:serviceId"), `address`
 * as it was sent. `about` is what a controller says itself (`res.locals.auditedAs`): the
 * `text`, and the `patientId` if that is not the one in the address.
 */
export async function writeRequest({ user, method, path, address, params, body, answer, ip, about }) {
  const route = `${method} ${path}`;
  const isReading = method === 'GET';
  if (NOT_WRITTEN.includes(route) || (isReading && !OPENINGS[route])) return;
  const nameless = isNameless(path);
  const patientId = nameless ? null : (about?.patientId ?? (await patientOf(params, answer)));
  const subject = nameless ? `Donor ${answer?.donor?.donorNo ?? params.donorId}` : nameIn(answer)?.slice(0, 255);
  const isNeutral = tellsTooMuch(path);
  await write({
    hospitalId: user.hospitalId,
    userId: user.id,
    kind: isReading ? 'OPENED' : 'CHANGED',
    text: (about?.text ?? namelessWords(method, path) ?? OPENINGS[route] ?? (isNeutral ? RECORD_WRITTEN : OTHER_WORDS[route]) ?? answer?.message ?? route).slice(0, 255),
    subject: patientId ? null : (subject ?? null),
    patientId,
    address: `${method} ${isNeutral ? `/records/${patientId}` : address}`.slice(0, 255),
    details: isReading ? undefined : detailsOf(path, body),
    ip,
  });
}

const KINDS = ['SIGNED_IN', 'SIGN_IN_FAILED', 'OPENED', 'CHANGED'];

/** A patient and the records that were joined to theirs: who opened those opened this patient's. */
async function withJoined(hospitalId, patientId) {
  const ids = [patientId];
  for (let next = ids; next.length; ids.push(...next)) {
    next = (await prisma.patient.findMany({ where: { hospitalId, joinedToId: { in: next }, id: { notIn: ids } }, select: { id: true } })).map(({ id }) => id);
  }
  return ids;
}

/** One period of the log, newest first. The last week unless days are given. */
export async function listAudit(user, query) {
  const today = localDay();
  const to = isDay(query.to) ? query.to : today;
  const from = isDay(query.from) && query.from <= to ? query.from : moveDay(to, -6);
  const search = query.search?.toString().trim();
  const id = (value) => (isId(Number(value)) ? Number(value) : undefined);
  const contains = { contains: search, mode: 'insensitive' };
  const where = {
    hospitalId: user.hospitalId,
    createdAt: betweenDays(from, to),
    userId: id(query.userId),
    ...(id(query.patientId) ? { patientId: { in: await withJoined(user.hospitalId, id(query.patientId)) } } : {}),
    ...(KINDS.includes(query.kind) ? { kind: query.kind } : {}),
    ...(search ? { OR: [{ text: contains }, { subject: contains }, { patient: { name: contains } }, ...(isMarkedNo(search) ? [{ patient: searchPatients({ search }) }] : []), { user: { name: contains } }] } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.auditEntry.count({ where }),
    find: (range) =>
      prisma.auditEntry.findMany({
        where, ...range,
        select: {
          id: true, kind: true, text: true, subject: true, address: true, details: true, ip: true, createdAt: true,
          user: { select: { id: true, name: true, role: true } },
          patient: { select: { id: true, patientNo: true, name: true } },
        },
        orderBy: { id: 'desc' },
      }),
  });
  return { ...page, from, to };
}
