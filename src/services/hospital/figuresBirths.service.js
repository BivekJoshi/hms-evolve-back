import prisma from '../../lib/prisma.js';
import { MOTHER_AGES } from '../../config/ageGroups.js';
import { ageCells, ageColumns, ageOn, dayOf, inMonth, sexCells, SEX_COLUMNS, sum } from '../../utils/figureTables.js';

/** The monthly figures of births. */

const WAYS = [
  ['NORMAL', 'Normal'], ['VACUUM', 'Vacuum'], ['FORCEPS', 'Forceps'], ['BREECH', 'Breech'], ['CAESAREAN_PLANNED', 'Caesarean, planned'], ['CAESAREAN_URGENT', 'Caesarean, urgent'], ['OTHER', 'Other'],
];
const WEEKS = [['W0', 'Under 22 weeks'], ['W22', '22 to 27 weeks'], ['W28', '28 to 36 weeks'], ['W37', '37 to 41 weeks'], ['W42', '42 weeks and more'], [null, 'Weeks unknown']];
const CHILDREN = [['FIRST', 'Her first birth'], ['SECOND', 'Second to fourth'], ['LATER', 'Fifth or later'], [null, 'Not on record']];
const WEIGHTS = [['LOW', 'Under 2500 g'], ['FULL', '2500 g and over'], [null, 'Not weighed']];

/** A birth counts by its first baby, so that twins around midnight stay together. The week is worked out as in utils/pregnancy.js. */
const readBirths = (hospitalId, month) => prisma.$queryRaw`
  WITH born AS (
    SELECT b.id, b.way::text AS way, p.date_of_birth, ${dayOf('b.born_at')} AS day, 280 - (g.due_on - ${dayOf('b.born_at')}) AS days, f.births_before,
           (SELECT COUNT(*) FROM babies c WHERE c.birth_id = b.id)::int AS babies, (SELECT COUNT(*) FROM babies c WHERE c.birth_id = b.id AND c.is_alive)::int AS alive
    FROM births b JOIN pregnancies g ON g.id = b.pregnancy_id JOIN patients p ON p.id = g.patient_id
    LEFT JOIN LATERAL (SELECT births_before FROM pregnancy_facts WHERE pregnancy_id = g.id ORDER BY id DESC LIMIT 1) f ON TRUE
    WHERE b.hospital_id = ${hospitalId} AND b.cancelled_at IS NULL AND ${inMonth('b.born_at', month)}
  )
  SELECT way, ${ageOn('day', 'date_of_birth', MOTHER_AGES)} AS age,
         CASE WHEN days < 0 THEN NULL WHEN days < 22 * 7 THEN 'W0' WHEN days < 28 * 7 THEN 'W22' WHEN days < 37 * 7 THEN 'W28' WHEN days < 42 * 7 THEN 'W37' WHEN days >= 42 * 7 THEN 'W42' END AS weeks,
         CASE WHEN births_before = 0 THEN 'FIRST' WHEN births_before < 4 THEN 'SECOND' WHEN births_before >= 4 THEN 'LATER' END AS child,
         LEAST(babies, 3) AS size, COUNT(*)::int AS count, SUM(alive)::int AS alive, SUM(babies - alive)::int AS dead
  FROM born GROUP BY 1, 2, 3, 4, 5`;

const readBabies = (hospitalId, month) => prisma.$queryRaw`
  SELECT c.sex::text AS sex, c.is_alive AS "isAlive", CASE WHEN c.weight < 2500 THEN 'LOW' WHEN c.weight >= 2500 THEN 'FULL' END AS weight, COUNT(*)::int AS count
  FROM babies c JOIN births b ON b.id = c.birth_id
  WHERE b.hospital_id = ${hospitalId} AND b.cancelled_at IS NULL AND ${inMonth('b.born_at', month)}
  GROUP BY 1, 2, 3`;

export async function birthFigures(hospitalId, month) {
  const [births, babies] = await Promise.all([readBirths(hospitalId, month), readBabies(hospitalId, month)]);
  const mothers = (title, field, groups) => [
    { name: title, kind: 'GROUP' },
    ...groups.map(([value, name]) => ({ name, cells: ageCells(births.filter((row) => row[field] === value), MOTHER_AGES), kind: 'SUB' })),
  ];
  const [alive, dead] = [true, false].map((isAlive) => babies.filter((row) => row.isAlive === isAlive));
  const weighed = (title, rows) => [
    { name: title, cells: sexCells(rows), kind: 'GROUP' },
    ...WEIGHTS.map(([value, name]) => ({ name, cells: sexCells(rows.filter((row) => row.weight === value)), kind: 'SUB' })),
  ];
  const together = (rows) => [sum(rows), sum(rows, 'alive'), sum(rows, 'dead')];
  return {
    key: 'births',
    title: 'Births',
    tables: [
      {
        title: 'Mothers, by age',
        lead: 'Birth', columns: ageColumns(MOTHER_AGES),
        rows: [...mothers('How the baby was born', 'way', WAYS), ...mothers('Weeks of pregnancy', 'weeks', WEEKS), ...mothers('Which birth of hers', 'child', CHILDREN), { name: 'All mothers', cells: ageCells(births, MOTHER_AGES), kind: 'TOTAL' }],
        note: 'Births in this hospital, on the day the first baby was born; twins are one birth. One that was corrected counts once, as it is now, and one that was cancelled not at all. Weeks go by the due date on record, and which birth it is by the births before it.',
      },
      {
        title: 'Babies, by sex and weight',
        lead: 'Baby', columns: SEX_COLUMNS,
        rows: [...weighed('Born alive', alive), ...weighed('Born dead', dead), { name: 'All babies', cells: sexCells(babies), kind: 'TOTAL' }],
        note: 'The weight at birth. A baby who died afterwards was born alive, and is with the deaths too if it was registered as a patient.',
      },
      {
        title: 'More than one child',
        lead: 'Birth of', columns: ['Births', 'Babies born alive', 'Babies born dead'],
        rows: [...[[1, 'One baby'], [2, 'Twins'], [3, 'Three or more']].map(([size, name]) => ({ name, cells: together(births.filter((row) => row.size === size)) })), { name: 'All', cells: together(births), kind: 'TOTAL' }],
        note: 'By how many babies were born together, those born dead too. All of them count on the day the first one was born.',
      },
    ],
  };
}
