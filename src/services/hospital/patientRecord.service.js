import { OPEN_WARNINGS } from '../../config/patientRecord.js';
import prisma from '../../lib/prisma.js';
import { patientSelect } from '../../lib/selects.js';
import { fromDateColumn } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { toPatientNo } from '../../utils/search.js';
import { staysOf } from './admissionView.service.js';
import { visibleTo } from './appointment.service.js';
import { readLetterhead } from './letterhead.service.js';
import { toPatient } from './patient.service.js';
import { readFamily } from './maternityView.service.js';
import { findRecord, papersOf, patientsOf, worksWith } from './patientAccess.service.js';
import { decisionSelect, readProblems, readWarnings, toDecision } from './patientAlerts.service.js';
import { stillToBook } from './patientBooking.service.js';
import { readDoctorsElsewhere } from './patientDoctor.service.js';
import { readNow } from './patientNow.service.js';
import { filterPatients, readLastSeenFilter } from './patientFilter.service.js';
import { pageByLastSeen, readLastSeen } from './patientLastSeen.service.js';
import { referralSelect, toReferral } from './referral.service.js';
import { readAllergies, readHistory } from './visit.service.js';

/**
 * Everything about one patient that isn't tied to a single visit, read together
 * so that the page needs one request. Who sees what:
 *
 * - the front desk and the admin: every patient, with contacts, visits and the
 *   papers that aren't medical;
 * - nurses: patients with a visit or in a bed, with what keeps them safe;
 * - doctors: their own patients, those in a bed and those referred to them, with
 *   all of it.
 */

const RECENT = 20;

/**
 * Newest first, or narrowed by when they were last here (patientFilter.service.js),
 * the latest first. A number is also part of many phone numbers, so the patient who
 * has exactly that number leads the list.
 */
export async function listRecords(user, query) {
  const where = { AND: [patientsOf(user), filterPatients(user, query)] };
  const patientNo = toPatientNo(query.search);
  const exact = patientNo ? await prisma.patient.findFirst({ where: { AND: [where, { patientNo }] }, select: patientSelect }) : null;
  const findNewest = (range, others = {}) =>
    prisma.patient.findMany({ where: { AND: [where, others] }, ...range, select: patientSelect, orderBy: { id: 'desc' } });

  const findPage = async () => {
    const lastSeen = readLastSeenFilter(query);
    if (lastSeen) {
      const candidates = await prisma.patient.findMany({ where, select: { id: true } });
      const page = await pageByLastSeen(user, candidates.map((patient) => patient.id), lastSeen, query, exact?.id);
      const found = await prisma.patient.findMany({ where: { id: { in: page.rows } }, select: patientSelect });
      return { ...page, rows: page.rows.map((id) => found.find((patient) => patient.id === id)) };
    }
    return paginate(query, {
      count: () => prisma.patient.count({ where }),
      find: async ({ skip, take }) => {
        if (!exact) return findNewest({ skip, take });
        const others = { id: { not: exact.id } };
        return skip ? findNewest({ skip: skip - 1, take }, others) : [exact, ...(await findNewest({ take: take - 1 }, others))];
      },
    });
  };

  const page = await findPage();
  const seen = await readLastSeen(user, page.rows.map((patient) => patient.id));
  return { ...page, rows: page.rows.map((patient) => ({ ...toPatient(patient), lastSeen: seen.get(patient.id) ?? null })) };
}

const by = { select: { name: true } };
const byId = { select: { id: true, name: true } };

const readContacts = (patientId) =>
  prisma.patientContact.findMany({
    where: { patientId, removedAt: null },
    select: { id: true, name: true, relation: true, phone: true, address: true, callFirst: true },
    orderBy: [{ callFirst: 'desc' }, { id: 'asc' }],
  });

async function readPapers(user, patientId) {
  const papers = await prisma.patientPaper.findMany({
    where: { ...papersOf(user), patientId },
    select: { id: true, kind: true, title: true, day: true, mimeType: true, fileSize: true, createdAt: true, addedBy: byId },
    orderBy: { id: 'desc' },
  });
  return papers.map(({ addedBy, ...paper }) => ({ ...paper, day: fromDateColumn(paper.day), addedBy: addedBy.name, isMine: addedBy.id === user.id }));
}

/** Appointments and stays, as far as this person may see them. */
async function readVisits(user, patientId) {
  const [appointments, stays] = await Promise.all([
    prisma.appointment.findMany({
      where: { AND: [visibleTo(user), { patientId }] },
      select: { id: true, startsAt: true, status: true, isWalkIn: true, doctor: { select: { name: true, doctorProfile: { select: { specialty: true } } } } },
      orderBy: { startsAt: 'desc' },
      take: RECENT,
    }),
    prisma.admission.findMany({
      where: { AND: [staysOf(user), { patientId, status: { not: 'CANCELLED' } }] },
      select: { id: true, admissionNo: true, status: true, createdAt: true, admittedAt: true, dischargedAt: true, doctor: by },
      orderBy: { id: 'desc' },
      take: RECENT,
    }),
  ]);
  return {
    appointments: appointments.map(({ doctor, ...appointment }) => ({ ...appointment, doctor: doctor.name, specialty: doctor.doctorProfile?.specialty ?? null })),
    stays: stays.map(({ doctor, ...stay }) => ({ ...stay, doctor: doctor.name })),
  };
}

/** For the front desk: whom to book the patient with, without saying why. */
const readToBook = (patientId) =>
  prisma.referral.findMany({ where: { patientId, ...stillToBook }, select: { id: true, isUrgent: true, toDoctor: byId }, orderBy: [{ isUrgent: 'desc' }, { id: 'asc' }] });

const toDeath = ({ recordedBy, ...death }) => ({ ...death, recordedBy: recordedBy.name });

async function readVaccinations(patientId) {
  const rows = await prisma.vaccination.findMany({
    where: { patientId, removedAt: null },
    select: { id: true, vaccine: true, doseNo: true, givenOn: true, givenHere: true, batchNo: true, site: true, nextDueOn: true, note: true, addedBy: by },
    orderBy: [{ givenOn: 'desc' }, { id: 'desc' }],
  });
  // A dose is due until the same vaccine was given again later.
  const lastGiven = new Map();
  for (const { vaccine, givenOn } of rows) {
    const name = vaccine.toLowerCase();
    if (!lastGiven.has(name)) lastGiven.set(name, givenOn);
  }
  return rows.map(({ addedBy, ...row }) => ({
    ...row,
    givenOn: fromDateColumn(row.givenOn),
    nextDueOn: lastGiven.get(row.vaccine.toLowerCase()) > row.givenOn ? null : fromDateColumn(row.nextDueOn),
    addedBy: addedBy.name,
  }));
}

async function readWounds(patientId) {
  const wounds = await prisma.wound.findMany({
    where: { patientId, OR: [{ closedAs: null }, { closedAs: 'HEALED' }] },
    select: {
      id: true, kind: true, place: true, since: true, createdAt: true, closedAt: true, addedBy: by, closedBy: by,
      checks: {
        select: {
          id: true, length: true, width: true, depth: true, stage: true, fluid: true, looks: true, dressing: true, nextOn: true, photoKey: true, createdAt: true, checkedBy: by,
        },
        orderBy: { id: 'desc' },
      },
    },
    orderBy: [{ closedAt: { sort: 'desc', nulls: 'first' } }, { id: 'desc' }],
  });
  return wounds.map(({ addedBy, closedBy, checks, ...wound }) => ({
    ...wound,
    since: fromDateColumn(wound.since),
    addedBy: addedBy.name,
    closedBy: closedBy?.name ?? null,
    checks: checks.map(({ checkedBy, photoKey, ...check }) => ({ ...check, nextOn: fromDateColumn(check.nextOn), hasPhoto: Boolean(photoKey), checkedBy: checkedBy.name })),
  }));
}

async function readConsents(patientId) {
  const consents = await prisma.consent.findMany({
    where: { patientId },
    select: {
      id: true, kind: true, detail: true, isGiven: true, givenBy: true, relation: true, untilDay: true, createdAt: true, withdrawnAt: true, withdrawReason: true, takenBy: by, withdrawnBy: by,
    },
    orderBy: { id: 'desc' },
  });
  return consents.map(({ takenBy, withdrawnBy, ...consent }) => ({
    ...consent,
    untilDay: fromDateColumn(consent.untilDay),
    takenBy: takenBy.name,
    withdrawnBy: withdrawnBy?.name ?? null,
  }));
}

/** What keeps the patient safe: for nurses and doctors. */
async function readHealth(user, patientId) {
  const [allergies, decisions, vaccinations, wounds, consents, doctorsElsewhere, death, family] = await Promise.all([
    readAllergies(patientId),
    prisma.resuscitation.findMany({ where: { patientId }, select: decisionSelect, orderBy: { id: 'desc' } }),
    readVaccinations(patientId),
    readWounds(patientId),
    readConsents(patientId),
    readDoctorsElsewhere(patientId),
    prisma.death.findFirst({
      where: { patientId, cancelledAt: null },
      select: { id: true, diedAt: true, place: true, cause: true, isPoliceCase: true, toldTo: true, note: true, createdAt: true, recordedBy: by },
    }),
    readFamily(user, patientId),
  ]);
  return { ...allergies, ...family, resuscitations: decisions.map(toDecision), vaccinations, wounds, consents, doctorsElsewhere, death: death && toDeath(death) };
}

/** The doctors' part. */
async function readNotes(user, patientId) {
  const [problems, referrals, history] = await Promise.all([
    readProblems(patientId),
    prisma.referral.findMany({ where: { patientId }, select: referralSelect, orderBy: { id: 'desc' } }),
    readHistory(user.hospitalId, patientId, {}),
  ]);
  return { problems, referrals: referrals.map((referral) => toReferral(user, referral)), ...history };
}

export async function openRecord(user, patientId) {
  const patient = await findRecord(user, patientId);
  const { isDesk, isMedical, isDoctor } = worksWith(user);
  const [hospital, now, contacts, papers, visits, warnings, toBook, health, notes] = await Promise.all([
    readLetterhead(user.hospitalId), // for what is printed
    readNow(user, patientId, { isMedical }),
    readContacts(patientId),
    readPapers(user, patientId),
    readVisits(user, patientId),
    readWarnings(patientId, isMedical ? null : OPEN_WARNINGS),
    isDesk ? readToBook(patientId) : undefined,
    isMedical ? readHealth(user, patientId) : null,
    isDoctor ? readNotes(user, patientId) : null,
  ]);
  return { patient, hospital, now, contacts, papers, ...visits, warnings, toBook, health, notes };
}
