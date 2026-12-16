import { WarningLimitKind } from '@prisma/client';
import { permissionsOf } from '../../config/permissions.js';
import prisma from '../../lib/prisma.js';
import { localDay, toDateColumn } from '../../utils/localTime.js';
import { readWholeNumber } from '../../utils/readBody.js';

/**
 * Limits the admin sets, such as "nobody waits longer than 45 minutes". Whoever can do
 * something about it sees on the dashboard when one is passed. They are looked at when
 * the dashboard asks; nothing is kept and nobody is written to.
 */

const FIELDS = {
  WAIT_MINUTES: { label: 'The wait', min: 5, max: 600 },
  WAITING_COUNT: { label: 'The number of patients', min: 1, max: 1000 },
  BEDS_PERCENT: { label: 'The share of beds', min: 1, max: 99 },
  LAB_MINUTES: { label: 'The time for a result', min: 5, max: 10000 },
};

/** Who can help, besides the admin. */
const FOR = { WAIT_MINUTES: 'appointment:check-in', WAITING_COUNT: 'appointment:check-in', BEDS_PERCENT: 'admission:manage', LAB_MINUTES: 'lab:work' };

const minutesSince = (moment, now) => Math.floor((now - moment) / 60000);

/** `{ WAIT_MINUTES: 45, WAITING_COUNT: null, … }` */
export async function listLimits(hospitalId) {
  const rows = await prisma.warningLimit.findMany({ where: { hospitalId }, select: { kind: true, above: true } });
  return Object.fromEntries(Object.keys(WarningLimitKind).map((kind) => [kind, rows.find((row) => row.kind === kind)?.above ?? null]));
}

/** All of them together. An empty one is no limit. */
export async function saveLimits(hospitalId, body) {
  const wanted = Object.entries(FIELDS)
    .filter(([kind]) => body[kind] !== undefined && body[kind] !== null && body[kind] !== '')
    .map(([kind, { label, min, max }]) => ({ hospitalId, kind, above: readWholeNumber(body[kind], label, { min, max }) }));
  await prisma.$transaction([prisma.warningLimit.deleteMany({ where: { hospitalId } }), prisma.warningLimit.createMany({ data: wanted })]);
  return listLimits(hospitalId);
}

/** Checked in today and not yet with the doctor. Someone who came early waits from the time of their appointment. */
async function readWaiting(hospitalId, now) {
  const waiting = await prisma.appointment.findMany({
    where: { hospitalId, status: 'CHECKED_IN', tokenDay: toDateColumn(localDay(now)), calledAt: null, consultation: null },
    select: { checkedInAt: true, startsAt: true, isWalkIn: true },
  });
  return waiting.map(({ checkedInAt, startsAt, isWalkIn }) => minutesSince(isWalkIn || checkedInAt > startsAt ? checkedInAt : startsAt, now)).filter((minutes) => minutes >= 0);
}

async function readBedsPercent(hospitalId) {
  const open = { isActive: true, ward: { hospitalId, isActive: true } };
  const [beds, taken] = await Promise.all([prisma.bed.count({ where: open }), prisma.bed.count({ where: { ...open, stays: { some: { endedAt: null } } } })]);
  return beds ? Math.round((taken / beds) * 100) : 0;
}

/** How long the lab has had the samples of each order that isn't ready. Those sent to another lab don't count. */
async function readLabWork(hospitalId, now) {
  const orders = await prisma.labOrder.findMany({
    where: { hospitalId, status: { notIn: ['DONE', 'CANCELLED'] }, samples: { some: { rejectedAt: null } }, sendOuts: { none: { status: 'SENT' } } },
    select: { samples: { where: { rejectedAt: null }, select: { takenAt: true }, orderBy: { takenAt: 'asc' }, take: 1 } },
  });
  return orders.map(({ samples: [sample] }) => minutesSince(sample.takenAt, now));
}

/** Several things that each took some minutes: how many took too long, and the longest. */
function tooLong(all, above) {
  const late = all.filter((minutes) => minutes > above);
  return late.length > 0 && { count: late.length, value: Math.max(...late) };
}

/** Which limits are passed now, of those this person can do something about: `[{ kind, above, value, count }]`. */
export async function readWarnings(user, now = new Date()) {
  const allowed = permissionsOf(user.role);
  const limits = await prisma.warningLimit.findMany({ where: { hospitalId: user.hospitalId }, select: { kind: true, above: true }, orderBy: { kind: 'asc' } });
  const mine = limits.filter(({ kind }) => allowed.includes('limit:manage') || allowed.includes(FOR[kind]));
  const isAsked = (...kinds) => mine.some(({ kind }) => kinds.includes(kind));
  const [waiting, beds, lab] = await Promise.all([
    isAsked('WAIT_MINUTES', 'WAITING_COUNT') && readWaiting(user.hospitalId, now),
    isAsked('BEDS_PERCENT') && readBedsPercent(user.hospitalId),
    isAsked('LAB_MINUTES') && readLabWork(user.hospitalId, now),
  ]);
  const check = {
    WAIT_MINUTES: (above) => tooLong(waiting, above),
    WAITING_COUNT: (above) => waiting.length > above && { value: waiting.length },
    BEDS_PERCENT: (above) => beds > above && { value: beds },
    LAB_MINUTES: (above) => tooLong(lab, above),
  };
  return mine.flatMap(({ kind, above }) => {
    const passed = check[kind](above);
    return passed ? [{ kind, above, ...passed }] : [];
  });
}
