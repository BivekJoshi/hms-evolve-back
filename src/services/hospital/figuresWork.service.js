import prisma from '../../lib/prisma.js';
import { inMonth, sexCells, SEX_COLUMNS, sum } from '../../utils/figureTables.js';

/** The monthly figures of the laboratory, radiology, the blood bank and vaccinations. */

const IMAGING_KINDS = [['XRAY', 'X-ray'], ['ULTRASOUND', 'Ultrasound'], ['CT', 'CT scan'], ['MRI', 'MRI'], ['MAMMOGRAM', 'Mammogram'], ['ECHO', 'Echocardiogram'], ['OTHER', 'Other']];

/** `[{ name, rows, count }]`, the most frequent first. */
const byName = (rows) =>
  [...Map.groupBy(rows, (row) => row.id)].map(([, found]) => ({ name: found[0].name, rows: found, count: sum(found) })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

export async function testFigures(hospitalId, month) {
  const [tests, examinations] = await Promise.all([
    prisma.$queryRaw`
      SELECT t.id, t.name, p.gender::text AS sex, COUNT(*)::int AS count,
             COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM send_out_tests x JOIN send_outs s ON s.id = x.send_out_id WHERE x.order_test_id = o.id AND s.status <> 'CANCELLED'))::int AS sent
      FROM lab_reports r JOIN lab_order_tests o ON o.id = r.order_test_id JOIN lab_orders l ON l.id = o.order_id JOIN lab_tests t ON t.id = o.test_id JOIN patients p ON p.id = l.patient_id
      WHERE l.hospital_id = ${hospitalId} AND r.version = 1 AND ${inMonth('r.created_at', month)}
      GROUP BY t.id, 3`,
    prisma.$queryRaw`
      SELECT t.id, t.name, s.kind::text AS kind, p.gender::text AS sex, COUNT(*)::int AS count
      FROM imaging_order_studies s JOIN imaging_orders o ON o.id = s.order_id JOIN imaging_studies t ON t.id = s.study_id JOIN patients p ON p.id = o.patient_id
      WHERE o.hospital_id = ${hospitalId} AND ${inMonth('s.taken_at', month)}
      GROUP BY t.id, 3, 4`,
  ]);
  return {
    key: 'tests',
    title: 'Laboratory tests and examinations',
    tables: [
      {
        title: 'Laboratory tests', lead: 'Test', columns: [...SEX_COLUMNS, 'Done by another laboratory'], empty: 'No laboratory test was done this month.',
        rows: tests.length ? [...byName(tests).map(({ name, rows }) => ({ name, cells: [...sexCells(rows), sum(rows, 'sent')] })), { name: 'All tests', cells: [...sexCells(tests), sum(tests, 'sent')], kind: 'TOTAL' }] : [],
        note: 'A test counts once, on the day its first result was entered. Corrected results and checks of the machines are not counted again. Those done by another laboratory are part of all.',
      },
      {
        title: 'Examinations', lead: 'Kind, examination', columns: SEX_COLUMNS,
        rows: [
          ...IMAGING_KINDS.flatMap(([kind, name]) => {
            const found = examinations.filter((row) => row.kind === kind);
            return [{ name, cells: sexCells(found), kind: 'GROUP' }, ...byName(found).map((study) => ({ name: study.name, cells: sexCells(study.rows), kind: 'SUB' }))];
          }),
          { name: 'All examinations', cells: sexCells(examinations), kind: 'TOTAL' },
        ],
        note: 'An examination counts on the day the pictures were taken, even if the report came later.',
      },
    ],
  };
}

const COMPONENTS = [['WHOLE_BLOOD', 'Whole blood'], ['RED_CELLS', 'Red cells'], ['PLASMA', 'Plasma'], ['PLATELETS', 'Platelets'], ['CRYO', 'Cryoprecipitate']];
const UNITS = ['given_here', 'brought', 'given', 'thrown', 'reactions'];

export async function bloodFigures(hospitalId, month) {
  const { from, to } = month;
  const [units, donations] = await Promise.all([
    prisma.$queryRaw`
      SELECT u.component::text AS component, COUNT(*) FILTER (WHERE d.donated_on BETWEEN ${from}::date AND ${to}::date)::int AS given_here,
             COUNT(*) FILTER (WHERE u.donation_id IS NULL AND ${inMonth('u.created_at', month)})::int AS brought,
             COUNT(*) FILTER (WHERE ${inMonth('t.started_at', month)})::int AS given,
             COUNT(*) FILTER (WHERE u.status = 'DISCARDED' AND ${inMonth('u.closed_at', month)})::int AS thrown,
             COUNT(r.id) FILTER (WHERE ${inMonth('t.started_at', month)})::int AS reactions
      FROM blood_units u LEFT JOIN blood_donations d ON d.id = u.donation_id LEFT JOIN transfusions t ON t.unit_id = u.id LEFT JOIN transfusion_reactions r ON r.transfusion_id = t.id
      WHERE u.hospital_id = ${hospitalId} GROUP BY 1`,
    prisma.bloodDonation.count({ where: { hospitalId, donatedOn: { gte: new Date(from), lte: new Date(to) } } }),
  ]);
  const cells = (rows) => UNITS.map((field) => sum(rows, field));
  return {
    key: 'blood',
    title: 'Blood',
    tables: [
      {
        lead: 'Units of', columns: ['Collected here', 'From other blood banks', 'Given to patients', 'Thrown away', 'Given, with a reaction'],
        rows: [...COMPONENTS.map(([component, name]) => ({ name, cells: cells(units.filter((row) => row.component === component)) })), { name: 'All units', cells: cells(units), kind: 'TOTAL' }],
        note: `${donations === 1 ? '1 person gave blood' : `${donations} donations were taken`} this month; one donation can make several units. A unit counts as collected on the day of the donation, as given when the transfusion was started, and as thrown away on the day that was written down. Units given out and brought back are not given.`,
      },
    ],
  };
}

const MOST_DOSES = 5;

export async function vaccinationFigures(hospitalId, { from, to }) {
  const rows = await prisma.$queryRaw`
    SELECT lower(trim(vaccine)) AS id, MODE() WITHIN GROUP (ORDER BY trim(vaccine)) AS name, CASE WHEN dose_no > ${MOST_DOSES}::int THEN ${MOST_DOSES}::int ELSE dose_no END AS dose, COUNT(*)::int AS count
    FROM vaccinations WHERE hospital_id = ${hospitalId} AND given_here AND removed_at IS NULL AND given_on BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1, 3`;
  const doses = [...Array.from({ length: MOST_DOSES }, (_, i) => i + 1), null];
  const cells = (found) => [...doses.map((dose) => sum(found.filter((row) => row.dose === dose))), sum(found)];
  return {
    key: 'vaccinations',
    title: 'Vaccinations given here',
    tables: [
      {
        lead: 'Vaccine', columns: [...doses.map((dose) => (dose === null ? 'Dose not written' : dose === MOST_DOSES ? `Dose ${dose} and later` : `Dose ${dose}`)), 'All'], empty: 'No vaccination was given here this month.',
        rows: rows.length ? [...byName(rows).map((vaccine) => ({ name: vaccine.name, cells: cells(vaccine.rows) })), { name: 'All vaccinations', cells: cells(rows), kind: 'TOTAL' }] : [],
        note: 'By the day it was given. What was copied from a patient’s card, given elsewhere, or taken off the record as a mistake is left out.',
      },
    ],
  };
}
