import { LicenceKind } from '@prisma/client';
import { keepDocument, keptDocument, licenceFiles } from '../../lib/documentFile.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import { readChoice, readDay, readPastDay, readText } from '../../utils/readBody.js';

/**
 * The licences the hospital itself needs, and when they run out. A renewal is a
 * licence of its own: the one before it is closed and stays to be seen.
 */

export const LICENCE_NOTICE_DAYS = 60;
const ENDS = ['SUSPENDED', 'CANCELLED', 'GIVEN_UP', 'MISTAKE'];
const PAST_LENGTH = 100;

const licenceSelect = {
  id: true, kind: true, number: true, authority: true, issuedOn: true, expiresOn: true, note: true, mimeType: true, createdAt: true, endedAs: true, endedAt: true, endNote: true,
  createdBy: { select: { name: true } },
  endedBy: { select: { name: true } },
};

/** `state` says how it stands today: VALID, SOON (it runs out within two months) or EXPIRED. */
function toLicence({ mimeType, createdBy, endedBy, ...licence }) {
  const today = localDay();
  const expiresOn = fromDateColumn(licence.expiresOn);
  let state = 'VALID';
  if (expiresOn && expiresOn < today) state = 'EXPIRED';
  else if (expiresOn && expiresOn <= moveDay(today, LICENCE_NOTICE_DAYS)) state = 'SOON';
  return { ...licence, issuedOn: fromDateColumn(licence.issuedOn), expiresOn, state, hasFile: Boolean(mimeType), createdBy: createdBy.name, endedBy: endedBy?.name ?? null };
}

/** Those in use, soonest to run out first, and the earlier ones. */
export async function listLicences(hospitalId) {
  const [current, past] = await Promise.all([
    prisma.hospitalLicence.findMany({ where: { hospitalId, endedAt: null }, select: licenceSelect, orderBy: [{ expiresOn: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }] }),
    prisma.hospitalLicence.findMany({ where: { hospitalId, endedAt: { not: null } }, select: licenceSelect, orderBy: { endedAt: 'desc' }, take: PAST_LENGTH }),
  ]);
  return { current: current.map(toLicence), past: past.map(toLicence) };
}

function readLicence(body) {
  const issuedOn = readPastDay(body, 'issuedOn', 'The day it was given');
  if (!issuedOn) throw ApiError.badRequest('Enter the day it was given');
  const expiresOn = body.expiresOn ? readDay(body.expiresOn, 'The last day it is valid') : null;
  if (expiresOn && expiresOn < issuedOn) throw ApiError.badRequest("It can't run out before it was given");
  return {
    number: readText(body, 'number', 'Licence number', { maxLength: 60, required: true }),
    authority: readText(body, 'authority', 'Who gave it', { maxLength: 160, required: true }),
    issuedOn: toDateColumn(issuedOn),
    expiresOn: expiresOn && toDateColumn(expiresOn),
    note: readText(body, 'note', 'Note', { maxLength: 255 }),
  };
}

/** With the scan if one was sent. `write(columns)` makes the row. */
const withFile = (user, file, write) => (file ? keepDocument(licenceFiles, user.hospitalId, file, write) : write({}));

/** Sent as a form: `{ kind, number, authority, issuedOn, expiresOn, note }` and perhaps a file. */
export async function addLicence(user, body, file) {
  const data = { kind: readChoice(body.kind, Object.values(LicenceKind), 'Choose what the licence is for'), ...readLicence(body), hospitalId: user.hospitalId, createdById: user.id };
  await withFile(user, file, (kept) => prisma.hospitalLicence.create({ data: { ...data, ...kept } }));
}

async function findLicence(hospitalId, id) {
  const licence = await prisma.hospitalLicence.findFirst({ where: { id, hospitalId }, select: { id: true, kind: true, number: true, fileKey: true, mimeType: true } });
  if (!licence) throw ApiError.notFound('Licence not found');
  return licence;
}

async function end(db, user, id, data) {
  const { count } = await db.hospitalLicence.updateMany({ where: { id, hospitalId: user.hospitalId, endedAt: null }, data: { ...data, endedAt: new Date(), endedById: user.id } });
  if (!count) throw ApiError.conflict('This licence was already renewed or closed.', { code: 'ALREADY_ENDED' });
}

/** The next one takes its place. The same fields as a new one, without the kind. */
export async function renewLicence(user, id, body, file) {
  const { kind } = await findLicence(user.hospitalId, id);
  const data = { kind, ...readLicence(body), hospitalId: user.hospitalId, createdById: user.id };
  await withFile(user, file, (kept) =>
    prisma.$transaction(async (tx) => {
      await end(tx, user, id, { endedAs: 'RENEWED' });
      await tx.hospitalLicence.create({ data: { ...data, ...kept } });
    }),
  );
}

/** Suspended, cancelled, given up, or written down by mistake: `{ endedAs, note }`. */
export async function endLicence(user, id, body) {
  const endedAs = readChoice(body.endedAs, ENDS, 'Say why it no longer counts');
  const endNote = readText(body, 'note', 'Note', { maxLength: 255 });
  await findLicence(user.hospitalId, id);
  await end(prisma, user, id, { endedAs, endNote });
}

export async function readLicenceFile(hospitalId, id) {
  const { number, fileKey, mimeType } = await findLicence(hospitalId, id);
  if (!fileKey) throw ApiError.notFound('No scan was added to this licence');
  return keptDocument(licenceFiles, { title: `Licence ${number}`, fileKey, mimeType });
}
