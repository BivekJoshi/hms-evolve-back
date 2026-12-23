import { Gender } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { moveDay } from '../../utils/payMath.js';
import { isId, readChoice, readComingDay, readPastDay, readPhone, readText, saidAnyway } from '../../utils/readBody.js';
import { toPhone } from '../../utils/search.js';
import { assertSame } from '../../utils/sentBefore.js';
import { findByNumber } from './bloodGroup.service.js';
import { readBankRules } from './bloodSetup.service.js';
import { createDonatedUnits, firstGroup, lockHospital, nextUnitNos, readDonatedUnits, toUnit, unitSelect } from './bloodUnit.service.js';

/**
 * People who give blood here. Who is fit to give is for the person taking it to judge and
 * write down; the app knows only the bars somebody set, and the days between two donations
 * if the hospital has said how many.
 */

const by = { select: { name: true } };
const openBar = () => ({ endedAt: null, OR: [{ untilDay: null }, { untilDay: { gte: toDateColumn(localDay()) } }] });
const donorSelect = {
  id: true, donorNo: true, name: true, gender: true, phone: true, dateOfBirth: true, address: true, note: true, createdAt: true,
  patient: { select: { id: true, patientNo: true, name: true } },
};
const lastDonation = { select: { donatedOn: true }, orderBy: { donatedOn: 'desc' }, take: 1 };
const isBarred = (bar) => !bar.endedAt && (!bar.untilDay || fromDateColumn(bar.untilDay) >= localDay());

const toDonor = ({ dateOfBirth, donations, bars, ...donor }) => ({
  ...donor,
  dateOfBirth: fromDateColumn(dateOfBirth),
  lastDonatedOn: fromDateColumn(donations[0]?.donatedOn),
  isBarred: bars.some(isBarred),
});

export async function listDonors(hospitalId, query) {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 80) : '';
  const number = Number(search);
  const phone = toPhone(search);
  const where = {
    hospitalId,
    ...(search ? { OR: [{ name: { contains: search, mode: 'insensitive' } }, ...(phone ? [{ phone: { contains: phone } }] : []), ...(isId(number) ? [{ donorNo: number }] : [])] } : {}),
  };
  const page = await paginate(query, {
    count: () => prisma.bloodDonor.count({ where }),
    find: (range) => prisma.bloodDonor.findMany({ where, ...range, select: { ...donorSelect, donations: lastDonation, bars: { where: openBar() } }, orderBy: { id: 'desc' } }),
  });
  return { ...page, rows: page.rows.map(toDonor) };
}

/** One donor with everything they gave, and which patient got each unit. */
export async function getDonor(hospitalId, id) {
  const donor = await prisma.bloodDonor.findFirst({
    where: { id, hospitalId },
    select: {
      ...donorSelect,
      bars: { select: { id: true, reason: true, untilDay: true, createdAt: true, endedAt: true, endNote: true, setBy: by, endedBy: by }, orderBy: { id: 'desc' } },
      donations: {
        select: {
          id: true, donatedOn: true, fitNote: true, takenBy: by,
          units: { select: { ...unitSelect, transfusion: { select: { startedAt: true, reaction: { select: { id: true } }, patient: { select: { id: true, patientNo: true, name: true } } } } }, orderBy: { id: 'asc' } },
        },
        orderBy: [{ donatedOn: 'desc' }, { id: 'desc' }],
      },
    },
  });
  if (!donor) throw ApiError.notFound('Donor not found');
  return {
    ...toDonor(donor),
    bars: donor.bars.map(({ setBy, endedBy, untilDay, ...bar }) => ({ ...bar, untilDay: fromDateColumn(untilDay), isOpen: isBarred({ ...bar, untilDay }), setBy: setBy.name, endedBy: endedBy?.name ?? null })),
    donations: donor.donations.map(({ takenBy, donatedOn, units, ...donation }) => ({
      ...donation,
      donatedOn: fromDateColumn(donatedOn),
      takenBy: takenBy.name,
      units: units.map(({ transfusion, ...unit }) => ({
        ...toUnit(unit),
        givenTo: transfusion && { ...transfusion.patient, startedAt: transfusion.startedAt, hadReaction: Boolean(transfusion.reaction) },
      })),
    })),
  };
}

async function readDonor(user, body) {
  const day = readPastDay(body, 'dateOfBirth', 'Date of birth');
  return {
    name: readText(body, 'name', 'The name', { maxLength: 255, required: true }).replace(/\s+/g, ' '),
    gender: readChoice(body.gender, Object.values(Gender), 'Choose a gender'),
    phone: readPhone(body),
    dateOfBirth: day && toDateColumn(day),
    address: readText(body, 'address', 'Address', { maxLength: 255 }),
    note: readText(body, 'note', 'Note', { maxLength: 500 }),
    patientId: body.patientNo ? (await findByNumber(user.hospitalId, body.patientNo)).id : null,
  };
}

/**
 * A person is one donor, or a bar on them could be walked around: somebody of the same name
 * is asked about if anything else is the same too, or if that donor may not give.
 */
async function assertNew(db, hospitalId, { name, phone, dateOfBirth, patientId }, body, exceptId) {
  if (saidAnyway(body, 'DONOR_EXISTS')) return;
  const others = { hospitalId, ...(exceptId ? { id: { not: exceptId } } : {}) };
  const isSame = [...(phone ? [{ phone }] : []), ...(dateOfBirth ? [{ dateOfBirth }] : []), { bars: { some: openBar() } }];
  const known = await db.bloodDonor.findFirst({
    where: { ...others, OR: [{ name: { equals: name, mode: 'insensitive' }, OR: isSame }, ...(patientId ? [{ patientId }] : [])] },
    select: { donorNo: true, name: true, bars: { where: openBar(), select: { id: true } } },
    orderBy: { id: 'desc' },
  });
  if (!known) return;
  throw ApiError.conflict(`${known.name} is already registered, as donor ${known.donorNo}${known.bars.length ? ', and may not give blood' : ''}. Is it the same person?`, { code: 'DONOR_EXISTS' });
}

export async function addDonor(user, body) {
  const { hospitalId } = user;
  const data = await readDonor(user, body);
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64 });
  return prisma.$transaction(async (tx) => {
    await lockHospital(tx, hospitalId);
    const sent = requestKey ? await tx.bloodDonor.findFirst({ where: { hospitalId, requestKey } }) : null;
    if (sent) {
      assertSame(sent, data, `as donor ${sent.donorNo}`);
      return sent.id;
    }
    const { lastDonorNo } = await tx.hospital.update({ where: { id: user.hospitalId }, data: { lastDonorNo: { increment: 1 } }, select: { lastDonorNo: true } });
    await assertNew(tx, user.hospitalId, data, body);
    return (await tx.bloodDonor.create({ data: { ...data, requestKey, hospitalId: user.hospitalId, donorNo: lastDonorNo, addedById: user.id }, select: { id: true } })).id;
  });
}

const findDonor = async (db, hospitalId, id) => {
  if (!(await db.bloodDonor.count({ where: { id, hospitalId } }))) throw ApiError.notFound('Donor not found');
};

export async function changeDonor(user, id, body) {
  await findDonor(prisma, user.hospitalId, id);
  const data = await readDonor(user, body);
  await assertNew(prisma, user.hospitalId, data, body, id);
  await prisma.bloodDonor.update({ where: { id }, data });
  return id;
}

export async function barDonor(user, id, body) {
  await findDonor(prisma, user.hospitalId, id);
  const untilDay = readComingDay(body, 'untilDay', 'Until when');
  const bar = { donorId: id, reason: readText(body, 'reason', 'Why', { maxLength: 255, required: true }), untilDay: untilDay && toDateColumn(untilDay) };
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM blood_donors WHERE id = ${id} FOR NO KEY UPDATE`;
    if (await tx.bloodDonorBar.count({ where: { ...bar, endedAt: null } })) return; // sent twice
    await tx.bloodDonorBar.create({ data: { ...bar, setById: user.id } });
  });
  return id;
}

export async function freeDonor(user, id, barId, body) {
  await findDonor(prisma, user.hospitalId, id);
  const endNote = readText(body, 'note', 'Why they may give again', { maxLength: 500, required: true });
  const { count } = await prisma.bloodDonorBar.updateMany({ where: { id: barId, donorId: id, endedAt: null }, data: { endedAt: new Date(), endedById: user.id, endNote } });
  if (!count) throw ApiError.notFound('This was not found, or is already ended');
  return id;
}

/** A donation and the units made from it: `{ donatedOn, fitNote, bloodGroup, units: [{ component, volumeMl, expiresOn, place }], requestKey }`. */
export async function addDonation(user, id, body) {
  const { hospitalId } = user;
  await findDonor(prisma, hospitalId, id);
  const donatedOn = readPastDay(body, 'donatedOn', 'The day') ?? localDay();
  const fitNote = readText(body, 'fitNote', 'What was asked and measured before', { maxLength: 500, required: true });
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const units = await readDonatedUnits(user, body, donatedOn);
  await prisma.$transaction(async (tx) => {
    await lockHospital(tx, hospitalId);
    const sent = await tx.bloodDonation.findFirst({ where: { hospitalId, requestKey }, select: { donatedOn: true, units: { select: { unitNo: true, component: true, volumeMl: true, expiresAt: true, tests: firstGroup }, orderBy: { id: 'asc' } } } });
    if (sent) {
      const say = (list) => list.map(({ component, volumeMl, expiresAt }) => `${component} ${volumeMl} ${expiresAt.getTime()}`).join();
      const { tests } = sent.units[0];
      assertSame({ donatedOn: sent.donatedOn, bloodGroup: tests[0]?.bloodGroup, units: say(sent.units) }, { donatedOn: toDateColumn(donatedOn), bloodGroup: units[0].bloodGroup, units: say(units) }, `as unit ${sent.units.map(({ unitNo }) => unitNo).join(', ')}`);
      return;
    }
    const firstNo = await nextUnitNos(tx, hospitalId, units.length);
    await tx.$queryRaw`SELECT id FROM blood_donors WHERE id = ${id} FOR NO KEY UPDATE`;
    const bar = await tx.bloodDonorBar.findFirst({ where: { donorId: id, ...openBar() }, select: { reason: true } });
    if (bar) throw ApiError.conflict(`No blood may be taken from this donor: ${bar.reason}`, { code: 'BARRED' });
    const { donorRestDays } = await readBankRules(hospitalId, tx);
    // One written down late may lie between two others.
    const near = donorRestDays && (await tx.bloodDonation.findFirst({
      where: { donorId: id, donatedOn: { gt: toDateColumn(moveDay(donatedOn, -donorRestDays)), lt: toDateColumn(moveDay(donatedOn, donorRestDays)) } },
      select: { donatedOn: true },
      orderBy: { donatedOn: 'desc' },
    }));
    if (near) {
      throw ApiError.conflict(`This donor gave on ${fromDateColumn(near.donatedOn)}. The hospital waits ${donorRestDays} days between two donations.`, { code: 'TOO_SOON' });
    }
    const donation = await tx.bloodDonation.create({ data: { hospitalId, donorId: id, donatedOn: toDateColumn(donatedOn), fitNote, takenById: user.id, requestKey }, select: { id: true } });
    await createDonatedUnits(tx, user, donation.id, units, firstNo);
  });
  return id;
}
