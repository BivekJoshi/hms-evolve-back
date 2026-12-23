import prisma from '../../lib/prisma.js';
import { patientSelect, vitalsSelect } from '../../lib/selects.js';
import { fromDateColumn, localDay, toDateColumn } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import { paginate } from '../../utils/pagination.js';
import { weekOn } from '../../utils/pregnancy.js';
import { searchPatients, toPatient } from './patient.service.js';
import { findRecord, newbornSince, patientsOf, whichCanOpen } from './patientAccess.service.js';
import { toVitals } from './visit.service.js';

/** Pregnancies, births and newborns, as nurses and doctors read them. Writing is in maternity.service.js. */

const SOON_DAYS = 30;
const by = { select: { name: true } };
const crossedOut = { cancelledAt: true, cancelReason: true, cancelledBy: by };
const child = { select: { id: true, patientNo: true, name: true } };

/** A pregnancy that is still there: not one written down by mistake. */
export const isReal = { OR: [{ endedAs: null }, { endedAs: { not: 'MISTAKE' } }] };

const babySelect = {
  id: true, babyNo: true, bornAt: true, sex: true, isAlive: true, weight: true, length: true, headSize: true, apgar1: true, apgar5: true, apgar10: true, condition: true, patient: { select: { ...child.select, diedAt: true } },
};
const noteSelect = { id: true, babyNo: true, kind: true, weight: true, text: true, createdAt: true, writtenBy: by };

const pregnancySelect = {
  id: true, dueOn: true, nextCheckOn: true, endedOn: true, endedAs: true, createdAt: true, startedBy: by,
  facts: { include: { writtenBy: by }, omit: { hospitalId: true, pregnancyId: true, writtenById: true }, orderBy: { id: 'desc' } },
  checks: { select: { id: true, vitalsId: true, fundalHeight: true, heartbeat: true, heartbeat2: true, position: true, note: true, nextOn: true, createdAt: true, checkedBy: by, ...crossedOut }, orderBy: { id: 'desc' } },
  labour: {
    select: {
      id: true, takenAt: true, dilatation: true, contractions: true, contractionSeconds: true, heartbeat: true, heartbeat2: true, pulse: true, systolic: true, diastolic: true,
      waters: true, note: true, createdAt: true, recordedBy: by, ...crossedOut,
    },
    orderBy: [{ takenAt: 'asc' }, { id: 'asc' }],
  },
  births: {
    select: {
      id: true, correctsId: true, bornAt: true, way: true, deliveredBy: true, bloodLossMl: true, complications: true, createdAt: true, recordedBy: by, ...crossedOut,
      babies: { select: babySelect, orderBy: { babyNo: 'asc' } },
    },
    orderBy: { id: 'desc' },
  },
  babyNotes: { select: noteSelect, orderBy: { id: 'desc' } },
  endings: { select: { id: true, endedAs: true, day: true, note: true, createdAt: true, endedBy: by, ...crossedOut }, orderBy: { id: 'desc' } },
};

/** People as their names, and the numbers of the database as plain ones. */
const NAMES = ['writtenBy', 'checkedBy', 'recordedBy', 'endedBy', 'cancelledBy', 'startedBy'];
const DAYS = ['lastPeriodOn', 'scanDueOn', 'scanOn', 'nextOn', 'day'];
const DECIMALS = ['fundalHeight', 'length', 'headSize'];
function plain(row) {
  const shown = { ...row };
  for (const name of NAMES) if (name in row) shown[name] = row[name]?.name ?? null;
  for (const name of DAYS) if (name in row) shown[name] = fromDateColumn(row[name]);
  for (const name of DECIMALS) if (name in row) shown[name] = row[name] && Number(row[name]);
  return shown;
}

/** The readings of some check-ups. One that was put right since counts as it is now. */
async function readVitals(patientId, ids) {
  if (!ids.length) return () => null;
  const rows = await prisma.vitalSigns.findMany({ where: { patientId, OR: [{ id: { in: ids } }, { correctsId: { not: null } }] }, select: { ...vitalsSelect, correctsId: true } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const next = new Map(rows.map((row) => [row.correctsId, row.id]));
  return (id) => {
    let last = id;
    while (next.has(last)) last = next.get(last);
    if (!byId.has(last)) return null;
    const { weight, systolic, diastolic, pulse } = toVitals(byId.get(last));
    return { weight, systolic, diastolic, pulse };
  };
}

/** `isNewborn`: whether notes about it are still written here. */
const withNotes = (babies, notes) =>
  babies.map((baby) => ({ ...plain(baby), isNewborn: baby.bornAt >= newbornSince(), notes: notes.filter((note) => note.babyNo === baby.babyNo).map(plain) }));

/**
 * The notes about the babies of one birth. They go by the baby's number and stay when the
 * birth is put right, but those of a birth that was cancelled, such as in the wrong record,
 * are about other babies than those of the birth written after it. `births`: the latest first.
 */
function notesOf(births, id, notes) {
  if (births.some((birth) => birth.correctsId === id)) return []; // with the birth that took its place
  const birth = births.find((row) => row.id === id);
  const before = births.find((row) => row.id < id && row.cancelledAt && !births.some((other) => other.correctsId === row.id));
  return notes.filter(({ createdAt }) => (!before || createdAt > before.cancelledAt) && (!birth.cancelledAt || createdAt <= birth.cancelledAt));
}

function toPregnancy({ dueOn, nextCheckOn, endedOn, facts: [facts, ...earlierFacts], checks, labour, births, babyNotes, endings, ...pregnancy }, vitalsOf, canOpen) {
  const due = fromDateColumn(dueOn);
  const ended = fromDateColumn(endedOn);
  const asPatient = (baby) => ({ ...baby, patient: baby.patient && { ...baby.patient, canOpen: canOpen.has(baby.patient.id) } });
  const showBirth = ({ babies, correctsId: _correctsId, ...birth }) => ({
    ...plain(birth),
    week: weekOn(due, localDay(birth.bornAt)),
    babies: withNotes(babies.map(asPatient), notesOf(births, birth.id, babyNotes)),
  });
  const born = births.map(showBirth);
  const ends = endings.map(plain);
  return {
    ...plain(pregnancy),
    dueOn: due,
    dueBy: facts.scanDueOn ? 'SCAN' : facts.lastPeriodOn ? 'PERIOD' : null,
    nextCheckOn: fromDateColumn(nextCheckOn),
    endedOn: ended,
    week: weekOn(due, ended ?? localDay()),
    facts: plain(facts),
    earlierFacts: earlierFacts.map(plain),
    checks: checks.map(({ vitalsId, ...check }) => ({ ...plain(check), week: weekOn(due, localDay(check.createdAt)), vitals: vitalsId && vitalsOf(vitalsId) })),
    labour: labour.map(plain),
    birth: born.find((birth) => !birth.cancelledAt) ?? null,
    earlierBirths: born.filter((birth) => birth.cancelledAt),
    ending: ends.find((ending) => !ending.cancelledAt) ?? null,
    earlierEndings: ends.filter((ending) => ending.cancelledAt),
  };
}

const own = { birth: { cancelledAt: null } };

/** A mother as shown on her child's page. A doctor may look after the baby alone. */
const asMother = async (user, mother) => ({ ...mother, canOpen: (await whichCanOpen(user, [mother.id])).has(mother.id) });

/** The patient's own birth, if it was here: for the page of a newborn. */
async function readOwnBirth(user, patientId) {
  const baby = await prisma.baby.findFirst({
    where: { patientId, hospitalId: user.hospitalId, ...own },
    select: {
      ...babySelect,
      birth: {
        select: {
          id: true, way: true, deliveredBy: true, complications: true,
          pregnancy: { select: { dueOn: true, patient: child, babyNotes: { select: noteSelect, orderBy: { id: 'desc' } }, births: { select: { id: true, correctsId: true, cancelledAt: true }, orderBy: { id: 'desc' } } } },
          _count: { select: { babies: true } },
        },
      },
    },
  });
  if (!baby) return null;
  const { birth: { id: birthId, pregnancy, _count: count, complications, ...birth }, ...details } = baby;
  const mother = await asMother(user, pregnancy.patient);
  return {
    ...withNotes([details], notesOf(pregnancy.births, birthId, pregnancy.babyNotes))[0],
    ...birth,
    complications: mother.canOpen ? complications : null, // written about her
    bornTogether: count.babies,
    week: weekOn(fromDateColumn(pregnancy.dueOn), localDay(baby.bornAt)),
    mother,
  };
}

/** The section of a patient's page: her pregnancies, the open one first, and the patient's own birth. */
export async function readMaternity(user, patientId) {
  const patient = await findRecord(user, patientId);
  const [pregnancies, born] = await Promise.all([
    prisma.pregnancy.findMany({ where: { patientId, hospitalId: user.hospitalId }, select: pregnancySelect, orderBy: [{ endedOn: { sort: 'desc', nulls: 'first' } }, { id: 'desc' }] }),
    readOwnBirth(user, patientId),
  ]);
  const babies = pregnancies.flatMap(({ births }) => births.flatMap((birth) => birth.babies));
  const [vitalsOf, canOpen] = await Promise.all([
    readVitals(patientId, pregnancies.flatMap(({ checks }) => checks.map((check) => check.vitalsId).filter(Boolean))),
    whichCanOpen(user, babies.map((baby) => baby.patient?.id).filter(Boolean)),
  ]);
  return { bloodGroup: patient.bloodGroup, pregnancies: pregnancies.map((pregnancy) => toPregnancy(pregnancy, vitalsOf, canOpen)), born };
}

/** For the top of a patient's page: whether she is pregnant now, her children born here, and a child's mother. */
export async function readFamily(user, patientId) {
  const [open, children, born] = await Promise.all([
    readOpenPregnancy(patientId),
    prisma.baby.findMany({ where: { patientId: { not: null }, birth: { cancelledAt: null, pregnancy: { patientId } } }, select: { patient: child }, orderBy: [{ birth: { bornAt: 'desc' } }, { babyNo: 'asc' }] }),
    prisma.baby.findFirst({ where: { patientId, ...own }, select: { birth: { select: { pregnancy: { select: { patient: child } } } } } }),
  ]);
  const canOpen = await whichCanOpen(user, children.map((baby) => baby.patient.id));
  return { pregnancy: open, children: children.map((baby) => ({ ...baby.patient, canOpen: canOpen.has(baby.patient.id) })), mother: born && (await asMother(user, born.birth.pregnancy.patient)) };
}

/** `{ dueOn, week }` of the pregnancy going on now, or null. For nurses and doctors. */
export async function readOpenPregnancy(patientId) {
  const open = await prisma.pregnancy.findFirst({ where: { patientId, endedOn: null }, select: { dueOn: true } });
  if (!open) return null;
  const dueOn = fromDateColumn(open.dueOn);
  return { dueOn, week: weekOn(dueOn, localDay()) };
}

const LISTS = ['FOLLOWED', 'DUE_SOON', 'OVERDUE', 'ENDED'];

/** One list of pregnancies, of the patients this person may open, with how many there are in each. */
export async function listPregnancies(user, query) {
  const today = localDay();
  const open = { endedOn: null, patient: { diedAt: null } };
  const of = {
    FOLLOWED: open,
    DUE_SOON: { ...open, dueOn: { lte: toDateColumn(moveDay(today, SOON_DAYS)) } },
    OVERDUE: { ...open, nextCheckOn: { lt: toDateColumn(today) } },
    ENDED: { endedAs: { in: ['BIRTH', 'MISCARRIAGE', 'ENDED', 'MOVED'] } },
  };
  const list = LISTS.includes(query.list) ? query.list : 'FOLLOWED';
  const mine = { hospitalId: user.hospitalId, patient: patientsOf(user) };
  const where = { AND: [mine, of[list], { patient: searchPatients(query) }] };
  const last = { sort: 'asc', nulls: 'last' };
  const orderBy = { FOLLOWED: { dueOn: last }, DUE_SOON: { dueOn: last }, OVERDUE: { nextCheckOn: last }, ENDED: { endedOn: 'desc' } }[list];
  const [page, ...counts] = await Promise.all([
    paginate(query, {
      count: () => prisma.pregnancy.count({ where }),
      find: (range) =>
        prisma.pregnancy.findMany({
          where, ...range,
          select: {
            id: true, dueOn: true, nextCheckOn: true, endedOn: true, endedAs: true, patient: { select: patientSelect },
            facts: { select: { risks: true, babies: true }, orderBy: { id: 'desc' }, take: 1 },
            checks: { where: { cancelledAt: null }, select: { createdAt: true }, orderBy: { id: 'desc' }, take: 1 },
          },
          orderBy: [orderBy, { id: 'asc' }],
        }),
    }),
    ...LISTS.map((key) => prisma.pregnancy.count({ where: { AND: [mine, of[key]] } })),
  ]);
  const rows = page.rows.map(({ patient, facts: [facts], checks: [check], ...row }) => {
    const [dueOn, nextCheckOn, endedOn] = [row.dueOn, row.nextCheckOn, row.endedOn].map(fromDateColumn);
    return { id: row.id, endedAs: row.endedAs, dueOn, nextCheckOn, endedOn, week: weekOn(dueOn, endedOn ?? today), ...facts, lastCheckAt: check?.createdAt ?? null, patient: toPatient(patient) };
  });
  return { list, ...page, rows, counts: Object.fromEntries(LISTS.map((key, i) => [key, counts[i]])) };
}
