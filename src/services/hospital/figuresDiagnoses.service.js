import { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import { STAY_AGES } from '../../config/ageGroups.js';
import { ageColumns, ageOn, dayOf, inMonth, moment, sexRows, sum } from '../../utils/figureTables.js';
import { atMinute, localDay } from '../../utils/localTime.js';
import { seenVisits } from './figuresVisits.service.js';

/**
 * Diagnoses with an ICD-10 code. The only place that has codes is the list of problems on a
 * patient's page; what a doctor writes in the notes of a visit is words. A problem isn't tied
 * to a visit, so it goes with the one during which it was written: on the day of a visit, or
 * from the first to the last day of a stay. The code is typed as E11 or, finer, as E11.9, and
 * both are the same illness: they are counted under the first three characters.
 */

/** Words that this many patients have in common can't be about one of them. The admin, who may not read diagnoses, sees them here. */
const ENOUGH_PATIENTS = 3;

/**
 * `coded`: the hospital's coded problems, but no mistakes. `episodes`: what one can belong to;
 * a stay goes before the visit it began with, so that the same diagnosis isn't counted twice.
 * An emergency visit nobody has ended reaches to the next day. `pairs`: which was written during
 * which. Nothing written before `since` matters, so years of visits need not be looked through.
 */
const parts = (hospitalId, month, since) => Prisma.sql`
  coded AS MATERIALIZED (
    SELECT id, patient_id, LEFT(code, 3) AS code, ${dayOf('created_at')} AS day
    FROM problems WHERE hospital_id = ${hospitalId} AND code IS NOT NULL AND closed_as IS DISTINCT FROM 'MISTAKE' AND created_at >= ${moment(since)}
  ),
  episodes AS MATERIALIZED (
    SELECT 1 AS rank, 'STAY' AS kind, id, patient_id, ${dayOf('admitted_at')} AS first, ${dayOf('discharged_at')} AS last, ${dayOf('discharged_at')} AS counts_on, discharged_at AS at
    FROM admissions WHERE hospital_id = ${hospitalId} AND status IN ('ADMITTED', 'DISCHARGED')
    UNION ALL
    SELECT 2, 'EMERGENCY', id, patient_id, ${dayOf('arrived_at')}, COALESCE(${dayOf('ended_at')}, ${dayOf('arrived_at')} + 1), ${dayOf('arrived_at')}, arrived_at
    FROM emergency_visits WHERE hospital_id = ${hospitalId}
    UNION ALL
    SELECT 3, 'VISIT', id, patient_id, day, day, day, checked_in_at FROM (${seenVisits(hospitalId, Prisma.sql`a.checked_in_at >= ${moment(since)} AND a.checked_in_at < ${moment(month.lt)}`)}) v
  ),
  pairs AS MATERIALIZED (
    SELECT c.id AS problem_id, c.code, e.*
    FROM coded c JOIN episodes e ON e.patient_id = c.patient_id AND c.day >= e.first AND (e.last IS NULL OR c.day <= e.last)
  )`;

/** The first moment of the day on which the longest of the stays that ended this month began, or of the month. */
async function readSince(hospitalId, { gte, lt }) {
  const { _min } = await prisma.admission.aggregate({ where: { hospitalId, status: 'DISCHARGED', dischargedAt: { gte, lt } }, _min: { admittedAt: true } });
  return _min.admittedAt && _min.admittedAt < gte ? atMinute(localDay(_min.admittedAt), 0) : gte;
}

const readDiagnoses = (hospitalId, month, since) => prisma.$queryRaw`
  WITH ${parts(hospitalId, month, since)},
  belongs AS (
    SELECT DISTINCT ON (problem_id) code, kind, id, patient_id, counts_on, at
    FROM pairs ORDER BY problem_id, rank, at DESC, id DESC
  ),
  once AS (SELECT DISTINCT code, kind, id, patient_id, counts_on FROM belongs WHERE ${inMonth('at', month)})
  SELECT o.code, o.kind = 'STAY' AS "isStay", p.gender::text AS sex, ${ageOn('o.counts_on', 'p.date_of_birth', STAY_AGES)} AS age, COUNT(*)::int AS count
  FROM once o JOIN patients p ON p.id = o.patient_id GROUP BY 1, 2, 3, 4`;

const readCovered = (hospitalId, month, since) => prisma.$queryRaw`
  WITH ${parts(hospitalId, month, since)}
  SELECT e.kind, COUNT(*)::int AS count, COUNT(x.id)::int AS coded
  FROM episodes e LEFT JOIN (SELECT DISTINCT kind, id FROM pairs) x ON x.kind = e.kind AND x.id = e.id
  WHERE ${inMonth('e.at', month)} GROUP BY 1
  UNION ALL
  SELECT 'NONE', COUNT(*)::int, 0 FROM coded c LEFT JOIN (SELECT DISTINCT problem_id FROM pairs) x ON x.problem_id = c.id
  WHERE c.day BETWEEN ${month.from}::date AND ${month.to}::date AND x.problem_id IS NULL`;

/** For each code the words most patients share, whenever they were written. */
const readWords = (hospitalId) => prisma.$queryRaw`
  SELECT DISTINCT ON (1) LEFT(code, 3) AS code, MODE() WITHIN GROUP (ORDER BY trim(name)) AS words
  FROM problems WHERE hospital_id = ${hospitalId} AND code IS NOT NULL AND closed_as IS DISTINCT FROM 'MISTAKE'
  GROUP BY 1, lower(trim(name)) HAVING COUNT(DISTINCT patient_id) >= ${ENOUGH_PATIENTS}::int
  ORDER BY 1, COUNT(DISTINCT patient_id) DESC, 2`;

const EPISODES = [['VISIT', 'Visits of outpatients'], ['EMERGENCY', 'Emergency visits'], ['STAY', 'Stays on a ward']];

function byCode(title, rows, words, empty, note) {
  const codes = [...Map.groupBy(rows, (row) => row.code)].map(([code, found]) => ({ code, found, count: sum(found) })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  return {
    title, lead: 'ICD-10 code', columns: ageColumns(STAY_AGES), empty, note,
    rows: codes.length ? [...codes.flatMap(({ code, found }) => sexRows([code, words.get(code)].filter(Boolean).join(' '), found, STAY_AGES, { onlyFound: true })), ...sexRows('All diagnoses', rows, STAY_AGES)] : [],
  };
}

export async function diagnosisFigures(hospitalId, month) {
  const since = await readSince(hospitalId, month);
  const [rows, covered, shared] = await Promise.all([readDiagnoses(hospitalId, month, since), readCovered(hospitalId, month, since), readWords(hospitalId)]);
  const words = new Map(shared.map((row) => [row.code, row.words]));
  const [inVisits, inStays] = [false, true].map((isStay) => rows.filter((row) => row.isStay === isStay));
  const cells = (found) => [sum(found, 'coded'), sum(found) - sum(found, 'coded'), sum(found)];
  const of = (kind) => covered.filter((row) => row.kind === kind);
  const outside = sum(of('NONE'));
  return {
    key: 'diagnoses',
    title: 'Diagnoses with a code',
    tables: [
      {
        title: 'How complete this is',
        lead: 'What', columns: ['With a coded diagnosis', 'Without one', 'All'],
        rows: [...EPISODES.map(([kind, name]) => ({ name, cells: cells(of(kind)) })), { name: 'All', cells: cells(covered.filter((row) => row.kind !== 'NONE')), kind: 'TOTAL' }],
        note: `The lists below know only diagnoses that a doctor wrote among the problems on the patient’s page, with an ICD-10 code, on the day of a visit or during a stay. What stands in the notes without a code is missing there, and has to be looked up.${outside ? ` ${outside} written this month with a code ${outside === 1 ? 'is' : 'are'} left out, because the patient was not here that day.` : ''}`,
      },
      byCode('In outpatient and emergency visits', inVisits, words, 'No diagnosis with a code was written in a visit this month.', 'The most frequent first, with the age on the day of the visit. E11 and E11.9 are counted together under E11. What was closed as a mistake is left out. A problem written down earlier is not counted again at each visit. The words are shown only where several patients have the same ones.'),
      byCode('In stays on a ward', inStays, words, 'No diagnosis with a code was written in a stay that ended this month.', 'A stay counts in the month it ended, with the age on that day. What was written on the day of admission counts here and not with the visit.'),
    ],
  };
}
