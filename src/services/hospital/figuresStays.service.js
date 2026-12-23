import prisma from '../../lib/prisma.js';
import { STAY_AGES } from '../../config/ageGroups.js';
import { ageColumns, ageOn, dayOf, inMonth, moment, sexCells, sexRows, SEX_COLUMNS, sum } from '../../utils/figureTables.js';
import { localDay } from '../../utils/localTime.js';
import { moveDay } from '../../utils/payMath.js';
import { bedReport } from './report.service.js';

/** The monthly figures of the wards, of deaths and of operations. */

const HOURS = 48;

const LEFT_AS = [
  ['HOME', 'Went home'], ['REFERRED', 'Sent to another hospital'], ['AGAINST_ADVICE', 'Left against advice'], ['LEFT', 'Left without telling anyone'],
  ['DIED_SOON', `Died within ${HOURS} hours of admission`], ['DIED_LATER', `Died ${HOURS} hours or more after admission`], ['UNKNOWN', 'Not written down'],
];

/** Who came, stayed and left, and their nights in the month up to yesterday. */
const readStays = (hospitalId, month) => {
  const { from, to, gte, lt } = month;
  const today = localDay();
  const until = to < today ? moveDay(to, 1) : today; // the day after the last night that is over
  return prisma.$queryRaw`
    WITH stays AS (
      SELECT p.gender::text AS sex, a.admitted_at, a.discharged_at, ${dayOf('a.admitted_at')} AS first, ${dayOf('a.discharged_at')} AS last
      FROM admissions a JOIN patients p ON p.id = a.patient_id
      WHERE a.hospital_id = ${hospitalId} AND a.status IN ('ADMITTED', 'DISCHARGED') AND a.admitted_at < ${moment(lt)} AND (a.discharged_at IS NULL OR a.discharged_at >= ${moment(gte)})
    )
    SELECT sex, COUNT(*) FILTER (WHERE admitted_at < ${moment(gte)})::int AS before, COUNT(*) FILTER (WHERE admitted_at >= ${moment(gte)})::int AS admitted,
           COUNT(*) FILTER (WHERE discharged_at < ${moment(lt)})::int AS left, COUNT(*) FILTER (WHERE discharged_at IS NULL OR discharged_at >= ${moment(lt)})::int AS after,
           SUM(GREATEST(0, LEAST(last, ${until}::date) - GREATEST(first, ${from}::date)))::int AS nights,
           COALESCE(SUM(last - first) FILTER (WHERE discharged_at < ${moment(lt)}), 0)::int AS "nightsOfLeft"
    FROM stays GROUP BY sex`;
};

/** A stay that ended with a death which was taken back later has no known end. */
export const readLeft = (hospitalId, month) => prisma.$queryRaw`
  SELECT p.gender::text AS sex, ${ageOn(`(${dayOf('a.discharged_at').sql})`, 'p.date_of_birth', STAY_AGES)} AS age,
         CASE WHEN a.outcome = 'DIED' THEN CASE WHEN d.died_at < a.admitted_at + make_interval(hours => ${HOURS}::int) THEN 'DIED_SOON' WHEN d.died_at IS NOT NULL THEN 'DIED_LATER' ELSE 'UNKNOWN' END
              ELSE COALESCE(a.outcome::text, 'UNKNOWN') END AS outcome,
         COUNT(*)::int AS count
  FROM admissions a JOIN patients p ON p.id = a.patient_id
  LEFT JOIN LATERAL (SELECT died_at FROM deaths WHERE patient_id = a.patient_id AND cancelled_at IS NULL ORDER BY id DESC LIMIT 1) d ON TRUE
  WHERE a.hospital_id = ${hospitalId} AND a.status = 'DISCHARGED' AND ${inMonth('a.discharged_at', month)}
  GROUP BY 1, 2, 3`;

/** The beds as they are set up now, without those that came after the month, and how full they were. */
async function readBeds(hospitalId, { from, lt, through }) {
  const [beds, report] = await Promise.all([
    prisma.bed.count({ where: { isActive: true, createdAt: { lt }, ward: { hospitalId, isActive: true } } }),
    through && bedReport(hospitalId, { from, to: through }),
  ]);
  return { beds, percent: report?.totals.fullPercent ?? null };
}

const oneDecimal = (value) => Math.round(value * 10) / 10;

export async function inpatientFigures(hospitalId, month, left) {
  const [stays, { beds, percent }] = await Promise.all([readStays(hospitalId, month), readBeds(hospitalId, month)]);
  const onlyAll = (value) => [null, null, null, value];
  const [nights, gone] = ['nightsOfLeft', 'left'].map((field) => sexCells(stays, field));
  return {
    key: 'inpatients',
    title: 'Inpatients',
    tables: [
      {
        title: 'Beds and stays',
        lead: 'What',
        columns: SEX_COLUMNS,
        rows: [
          { name: 'Beds', cells: onlyAll(beds) },
          { name: 'In a bed when the month began', cells: sexCells(stays, 'before') },
          { name: 'Admitted', cells: sexCells(stays, 'admitted') },
          { name: 'Left', cells: gone },
          { name: month.isRunning ? 'In a bed now' : 'In a bed when the month ended', cells: sexCells(stays, 'after') },
          { name: 'Days in bed', cells: sexCells(stays, 'nights') },
          { name: 'Average stay of those who left, in days', cells: gone.map((count, i) => (count ? oneDecimal(nights[i] / count) : null)) },
          { name: 'Beds in use, percent', cells: onlyAll(percent) },
        ],
        note: 'A day in bed is a night: whoever is in a bed at midnight counts for the day that ends. Who came and left on one day has none. The average counts the same way; the report on beds also counts the day of leaving, so its average is one day longer. Beds that are out of use today are left out, of the percent too. Admissions that were cancelled are left out.',
      },
      {
        title: 'How they left, by age and sex',
        lead: 'How they left',
        columns: ageColumns(STAY_AGES),
        rows: [...LEFT_AS.flatMap(([outcome, name]) => sexRows(name, left.filter((row) => row.outcome === outcome), STAY_AGES)), ...sexRows('All who left', left, STAY_AGES)],
        note: 'A stay counts on the day it ended with the final bill, with the age on that day. After a death that can be a day later, also in the next month. A stay whose death was taken back afterwards stands under not written down.',
      },
    ],
  };
}

// -----------------------------------------------------------------------------
// Deaths
// -----------------------------------------------------------------------------

const DEATHS = [
  ['NEWBORN_WEEK', 'Newborns up to 7 days old'], ['NEWBORN_MONTH', 'Newborns 8 to 28 days old'], ['MOTHER', 'Women in pregnancy or within 42 days after it'],
  ['OPERATION', 'Within 30 days after an operation'], ['OTHER', 'Others'],
];

/**
 * A pregnancy lasts from 280 days before the day the baby is due. One nobody has ended in the
 * record is over 50 days after that at the latest, or a death years later would be hers.
 * One that is followed elsewhere goes on.
 */
const readDeaths = (hospitalId, month) => prisma.$queryRaw`
  WITH gone AS (
    SELECT d.patient_id, d.place::text AS place, ${dayOf('d.died_at')} AS day, p.gender::text AS sex, p.date_of_birth AS born
    FROM deaths d JOIN patients p ON p.id = d.patient_id
    WHERE d.hospital_id = ${hospitalId} AND d.cancelled_at IS NULL AND ${inMonth('d.died_at', month)}
  )
  SELECT sex, place,
         CASE WHEN day - born BETWEEN 0 AND 7 THEN 'NEWBORN_WEEK'
              WHEN day - born BETWEEN 8 AND 28 THEN 'NEWBORN_MONTH'
              WHEN sex <> 'MALE' AND EXISTS (
                SELECT 1 FROM pregnancies g WHERE g.patient_id = gone.patient_id AND g.ended_as IS DISTINCT FROM 'MISTAKE'
                  AND day >= COALESCE(g.due_on, ${dayOf('g.created_at')}) - 280
                  AND day <= CASE WHEN g.ended_on IS NULL OR g.ended_as = 'MOVED' THEN COALESCE(g.due_on, ${dayOf('g.created_at')} + 280) + 50 ELSE g.ended_on + 42 END
              ) THEN 'MOTHER'
              WHEN EXISTS (
                SELECT 1 FROM surgeries s JOIN admissions a ON a.id = s.admission_id
                WHERE a.patient_id = gone.patient_id AND s.status <> 'CANCELLED' AND s.begun_at IS NOT NULL AND day - ${dayOf('s.begun_at')} BETWEEN 0 AND 30
              ) THEN 'OPERATION'
              ELSE 'OTHER' END AS who,
         COUNT(*)::int AS count
  FROM gone GROUP BY 1, 2, 3`;

export async function deathFigures(hospitalId, month) {
  const deaths = await readDeaths(hospitalId, month);
  const here = deaths.filter((row) => row.place === 'HERE');
  const at = (place) => sexCells(deaths.filter((row) => row.place === place));
  return {
    key: 'deaths',
    title: 'Deaths',
    tables: [
      {
        lead: 'Who', columns: SEX_COLUMNS,
        rows: [
          ...DEATHS.map(([who, name]) => ({ name, cells: sexCells(here.filter((row) => row.who === who)) })),
          { name: 'All who died here', cells: sexCells(here), kind: 'TOTAL' },
          { name: 'Dead on arrival', cells: at('ON_ARRIVAL'), kind: 'APART' },
          { name: 'Died elsewhere, written in the record here', cells: at('ELSEWHERE'), kind: 'APART' },
        ],
        note: 'A death counts on the day it happened, and everybody once: in the first line that fits, from the top. Deaths that were taken back are left out. Babies born dead are with the births.',
      },
    ],
  };
}

// -----------------------------------------------------------------------------
// Operations
// -----------------------------------------------------------------------------

export async function operationFigures(hospitalId, month) {
  const [done, cancelled] = await Promise.all([
    prisma.$queryRaw`
      SELECT lower(regexp_replace(trim(s.operation), '[[:space:]]+', ' ', 'g')) AS key, MODE() WITHIN GROUP (ORDER BY regexp_replace(trim(s.operation), '[[:space:]]+', ' ', 'g')) AS name,
             p.gender::text AS sex, s.is_emergency AS "isUrgent", COUNT(*)::int AS count
      FROM surgeries s JOIN admissions a ON a.id = s.admission_id JOIN patients p ON p.id = a.patient_id
      WHERE s.hospital_id = ${hospitalId} AND s.status <> 'CANCELLED' AND ${inMonth('s.begun_at', month)}
      GROUP BY 1, 3, 4`,
    prisma.$queryRaw`
      SELECT p.gender::text AS sex, COUNT(*)::int AS count
      FROM surgeries s JOIN admissions a ON a.id = s.admission_id JOIN patients p ON p.id = a.patient_id
      WHERE s.hospital_id = ${hospitalId} AND s.status = 'CANCELLED' AND ${inMonth('s.starts_at', month)}
      GROUP BY 1`,
  ]);
  const [planned, urgent] = [false, true].map((isUrgent) => done.filter((row) => row.isUrgent === isUrgent));
  const names = [...Map.groupBy(done, (row) => row.key)].map(([key, rows]) => ({ key, name: rows[0].name, rows, count: sum(rows) })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  return {
    key: 'operations',
    title: 'Operations',
    tables: [
      {
        lead: 'Kind', columns: SEX_COLUMNS,
        rows: [
          { name: 'Planned', cells: sexCells(planned) },
          { name: 'Urgent', cells: sexCells(urgent) },
          { name: 'All operations', cells: sexCells(done), kind: 'TOTAL' },
          { name: 'Cancelled', cells: sexCells(cancelled), kind: 'APART' },
        ],
        note: 'An operation counts on the day it began. The report on operating rooms counts it on the day it was planned for, so one around midnight can stand in another month there. A cancelled one counts on the day it was planned for.',
      },
      {
        title: 'By operation', lead: 'Operation', columns: ['Planned', 'Urgent', ...SEX_COLUMNS], empty: 'No operation this month.',
        rows: names.length ? [...names.map(({ name, rows }) => ({ name, cells: [sum(rows.filter((row) => !row.isUrgent)), sum(rows.filter((row) => row.isUrgent)), ...sexCells(rows)] })), { name: 'All', cells: [sum(planned), sum(urgent), ...sexCells(done)], kind: 'TOTAL' }] : [],
        note: 'By the name it was planned under. The same operation written in two ways stands here twice.',
      },
    ],
  };
}
