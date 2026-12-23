import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { VISIT_AGES } from '../../config/ageGroups.js';
import { ageColumns, ageOn, dayOf, inMonth, moment, sexCells, sexRows, SEX_COLUMNS, sum } from '../../utils/figureTables.js';
import { PRIORITIES } from './emergencySetup.service.js';

/** The monthly figures of outpatients, the emergency department, and who was sent elsewhere. */

/**
 * The visits of outpatients who were really seen: the doctor began to write, or somebody
 * said that it is over. An emergency visit has an appointment too, but is counted there.
 * `which` narrows them down.
 */
export const seenVisits = (hospitalId, which) => Prisma.sql`
  SELECT a.id, a.patient_id, a.doctor_id, a.department_id, a.checked_in_at, ${dayOf('a.checked_in_at')} AS day
  FROM appointments a
  WHERE a.hospital_id = ${hospitalId} AND ${which}
    AND (a.status = 'COMPLETED' OR (a.status = 'CHECKED_IN' AND EXISTS (SELECT 1 FROM consultations c WHERE c.appointment_id = a.id)))
    AND NOT EXISTS (SELECT 1 FROM emergency_visits e WHERE e.appointment_id = a.id)`;

/** The month's visits, `n` counting those of one patient. New: never a visit, a stay or treated in an emergency before. */
const countedVisits = (hospitalId, month) => Prisma.sql`
  visits AS MATERIALIZED (
    SELECT v.*, ROW_NUMBER() OVER (PARTITION BY v.patient_id ORDER BY v.checked_in_at, v.id) AS n
    FROM (${seenVisits(hospitalId, inMonth('a.checked_in_at', month))}) v
  ),
  counted AS MATERIALIZED (
    SELECT v.*, v.n = 1
      AND NOT EXISTS (${seenVisits(hospitalId, Prisma.sql`a.patient_id = v.patient_id AND a.checked_in_at < ${moment(month.gte)}`)})
      AND NOT EXISTS (SELECT 1 FROM emergency_visits e WHERE e.patient_id = v.patient_id AND e.arrived_at < v.checked_in_at AND e.outcome IS DISTINCT FROM 'LEFT_UNSEEN')
      AND NOT EXISTS (SELECT 1 FROM admissions s WHERE s.patient_id = v.patient_id AND s.status IN ('ADMITTED', 'DISCHARGED') AND s.admitted_at < v.checked_in_at) AS is_new
    FROM visits v
  )`;

export async function outpatientFigures(hospitalId, month) {
  const [people, places] = await Promise.all([
    prisma.$queryRaw`
      WITH ${countedVisits(hospitalId, month)}
      SELECT p.gender::text AS sex, ${ageOn('v.day', 'p.date_of_birth', VISIT_AGES)} AS age,
             COUNT(*) FILTER (WHERE v.is_new)::int AS new, COUNT(*) FILTER (WHERE v.n = 1)::int AS persons, COUNT(*)::int AS visits
      FROM counted v JOIN patients p ON p.id = v.patient_id GROUP BY 1, 2`,
    prisma.$queryRaw`
      WITH ${countedVisits(hospitalId, month)}
      SELECT v.department_id AS "departmentId", d.name AS department, u.name AS doctor, GROUPING(v.doctor_id) = 1 AS "isAll",
             COUNT(*) FILTER (WHERE v.is_new)::int AS new, COUNT(DISTINCT v.patient_id)::int AS persons, COUNT(*)::int AS visits
      FROM counted v LEFT JOIN departments d ON d.id = v.department_id JOIN users u ON u.id = v.doctor_id
      GROUP BY GROUPING SETS ((v.department_id, d.name), (v.department_id, d.name, v.doctor_id, u.name))
      ORDER BY d.name NULLS LAST, v.department_id, "isAll" DESC, u.name, v.doctor_id`,
  ]);
  const cells = (row) => [row.new, row.persons, row.visits];
  return {
    key: 'outpatients',
    title: 'Outpatients',
    tables: [
      {
        title: 'By age and sex',
        lead: 'Sex',
        columns: ageColumns(VISIT_AGES),
        rows: [
          ...sexRows('New patients', people, VISIT_AGES, { field: 'new' }),
          ...sexRows('Patients seen, new ones included', people, VISIT_AGES, { field: 'persons' }),
          ...sexRows('Visits', people, VISIT_AGES, { field: 'visits' }),
        ],
        note: 'A visit counts on the day the patient checked in, once a doctor has seen them. Cancelled visits, people who didn’t come or were still waiting, and the emergency department are left out. New is who was never seen here before, as outpatient, in the emergency department or on a ward. A patient with several visits is one patient, with the age at the first of the month.',
      },
      {
        title: 'By department and doctor',
        lead: 'Department, doctor',
        columns: ['New patients', 'Patients', 'Visits'],
        rows: [
          ...places.map((row) => (row.isAll ? { name: row.department ?? 'No department', cells: cells(row), kind: 'GROUP' } : { name: row.doctor, cells: cells(row), kind: 'SUB' })),
          { name: 'Whole hospital', cells: ['new', 'persons', 'visits'].map((field) => sum(people, field)), kind: 'TOTAL' },
        ],
        note: 'A visit that was moved counts with the doctor who had it in the end. Who saw two doctors is a patient of both, so the patients of the doctors can add up to more than all.',
      },
    ],
  };
}

const PRIORITY_NAMES = { 1: 'At once', 2: 'Very urgent', 3: 'Urgent', 4: 'Less urgent', 5: 'Can wait' };
const EMERGENCY_ENDS = [
  ['HOME', 'Went home'], ['ADMITTED', 'Admitted'], ['REFERRED', 'Sent to another hospital'], ['AGAINST_ADVICE', 'Left against advice'],
  ['LEFT_UNSEEN', 'Left without being seen'], ['DIED', 'Died'], [null, 'Not ended yet'],
];

/** One row for each arrival's sex, age, first priority and end, with how many. */
export const readArrivals = (hospitalId, month) => prisma.$queryRaw`
  SELECT p.gender::text AS sex, ${ageOn(`(${dayOf('v.arrived_at').sql})`, 'p.date_of_birth', VISIT_AGES)} AS age, t.priority, v.outcome::text AS outcome, v.came_by::text AS "cameBy", COUNT(*)::int AS count
  FROM emergency_visits v JOIN patients p ON p.id = v.patient_id
  LEFT JOIN LATERAL (SELECT priority FROM emergency_triages WHERE visit_id = v.id ORDER BY id LIMIT 1) t ON TRUE
  WHERE v.hospital_id = ${hospitalId} AND ${inMonth('v.arrived_at', month)}
  GROUP BY 1, 2, 3, 4, 5`;

export function emergencyFigures(arrivals) {
  const total = { name: 'All', cells: sexCells(arrivals), kind: 'TOTAL' };
  const bySex = (field, value) => sexCells(arrivals.filter((row) => row[field] === value));
  return {
    key: 'emergency',
    title: 'Emergency',
    tables: [
      { title: 'Arrivals by age and sex', lead: 'Sex', columns: ageColumns(VISIT_AGES), rows: sexRows('Arrivals', arrivals, VISIT_AGES), note: 'Every arrival counts on the day it was, also of people who left before a doctor saw them. Who came twice counts twice. An unknown patient stands under age unknown, until a birthday is written down.' },
      {
        title: 'By urgency', lead: 'Urgency', columns: SEX_COLUMNS,
        rows: [...PRIORITIES.map((priority) => ({ name: `${priority}. ${PRIORITY_NAMES[priority]}`, cells: bySex('priority', priority) })), { name: 'Never judged', cells: bySex('priority', null) }, total],
        note: 'As it was judged at the first look, not later.',
      },
      { title: 'How it ended', lead: 'End', columns: SEX_COLUMNS, rows: [...EMERGENCY_ENDS.map(([outcome, name]) => ({ name, cells: bySex('outcome', outcome) })), total], note: 'Ends that were taken back are left out. Who was admitted also counts with the inpatients, once they had a bed.' },
    ],
  };
}

/** Letters to other places for people who were neither in the emergency department nor on a ward that day: those count by how they left. */
const readLetters = (hospitalId, month) => prisma.$queryRaw`
  SELECT p.gender::text AS sex, COUNT(DISTINCT (r.patient_id, ${dayOf('r.created_at')}))::int AS count
  FROM referrals r JOIN patients p ON p.id = r.patient_id
  WHERE r.hospital_id = ${hospitalId} AND r.to_place IS NOT NULL AND r.status <> 'CANCELLED' AND ${inMonth('r.created_at', month)}
    AND NOT EXISTS (
      SELECT 1 FROM emergency_visits e WHERE e.patient_id = r.patient_id AND ${dayOf('r.created_at')} BETWEEN ${dayOf('e.arrived_at')} AND ${dayOf('COALESCE(e.ended_at, r.created_at)')}
    )
    AND NOT EXISTS (
      SELECT 1 FROM admissions s WHERE s.patient_id = r.patient_id AND s.status IN ('ADMITTED', 'DISCHARGED')
        AND ${dayOf('r.created_at')} BETWEEN ${dayOf('s.admitted_at')} AND ${dayOf('COALESCE(s.discharged_at, r.created_at)')}
    )
  GROUP BY 1`;

/** `left`: the stays that ended, `{ sex, outcome, count }`. */
export async function referralFigures(hospitalId, month, { arrivals, left }) {
  const letters = await readLetters(hospitalId, month);
  const [emergency, wards] = [arrivals, left].map((rows) => rows.filter((row) => row.outcome === 'REFERRED'));
  return {
    key: 'referrals',
    title: 'Sent to other hospitals, and by them',
    tables: [
      {
        lead: 'From', columns: SEX_COLUMNS,
        rows: [
          { name: 'Outpatients', cells: sexCells(letters) },
          { name: 'Emergency', cells: sexCells(emergency) },
          { name: 'Wards', cells: sexCells(wards) },
          { name: 'All sent elsewhere', cells: sexCells([...letters, ...emergency, ...wards]), kind: 'TOTAL' },
          { name: 'Arrived in the emergency department, sent by another hospital', cells: sexCells(arrivals.filter((row) => row.cameBy === 'REFERRED')), kind: 'APART' },
        ],
        note: 'Outpatients count by the referral letter, once a day, unless it was cancelled. The emergency department and the wards count by how the patient left, as in their own tables, not by letters. Outpatients who came with a letter from elsewhere are not on record.',
      },
    ],
  };
}
