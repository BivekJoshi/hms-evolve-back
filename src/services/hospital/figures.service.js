import { localDay } from '../../utils/localTime.js';
import { readMonth, sayBoth } from '../../utils/figuresMonth.js';
import { toFile } from './account.service.js';
import { birthFigures } from './figuresBirths.service.js';
import { diagnosisFigures } from './figuresDiagnoses.service.js';
import { deathFigures, inpatientFigures, operationFigures, readLeft } from './figuresStays.service.js';
import { emergencyFigures, outpatientFigures, readArrivals, referralFigures } from './figuresVisits.service.js';
import { bloodFigures, testFigures, vaccinationFigures } from './figuresWork.service.js';

/**
 * The hospital's figures of one whole month, for its monthly report to the health authorities.
 * Counted from the records each time, never stored: a correction made later changes them.
 * They name doctors and departments, and no patients. Every query counts in the database.
 * `remarks` are about this month, `notes` about every month.
 */

const NOTES = [
  'A 0 means that nothing was written down in this system. What was only written on paper is not counted.',
  'Small numbers can point to one person. Give these figures only to those who need them for their work.',
];
const BY_HAND =
  'This system does not record the following. If the form asks for it, fill it in by hand: treatment that was free or cheaper, by group; whether those who went home were cured; plaster casts; whether an operation was major or minor; ECG, endoscopy and the like, unless they are on the list of examinations; post-mortems; outpatients who came with a letter from elsewhere; patients by caste, ethnic group or disability.';

export async function monthlyFigures(hospital, query) {
  const { id } = hospital;
  const { gte, lt, through, ...month } = readMonth(query);
  const days = { ...month, gte, lt, through };
  const [arrivals, left] = await Promise.all([readArrivals(id, days), readLeft(id, days)]);
  const sections = await Promise.all([
    outpatientFigures(id, days),
    emergencyFigures(arrivals),
    inpatientFigures(id, days, left),
    diagnosisFigures(id, days),
    birthFigures(id, days),
    deathFigures(id, days),
    operationFigures(id, days),
    testFigures(id, days),
    bloodFigures(id, days),
    vaccinationFigures(id, days),
    referralFigures(id, days, { arrivals, left }),
  ]);
  const began = localDay(hospital.createdAt);
  const remarks = [
    month.isRunning && 'This month is not over yet: the figures still change.',
    began > month.from && `This hospital began with this system on ${sayBoth(began)}. ${began > month.to ? 'That is after this month' : 'What came before it that month is missing here'}.`,
  ].filter(Boolean);
  return { month, remarks, sections, notes: NOTES, byHand: BY_HAND };
}

/** The same as a file for a spreadsheet: every table below the other. */
export async function figuresFile(hospital, query) {
  const { month, remarks, sections, notes, byHand } = await monthlyFigures(hospital, query);
  const rows = [
    ['Monthly figures', hospital.name],
    ['Month', month.label],
    ['From', sayBoth(month.from)],
    ['To', sayBoth(month.to)],
    ['Written on', sayBoth(localDay())],
    ...[...remarks, ...notes].map((line) => [line]),
    ...sections.flatMap((section) =>
      section.tables.flatMap(({ title, lead, columns, rows: lines, note, empty }) => [
        [],
        [[section.title, title].filter(Boolean).join(': ')],
        ...(lines.length ? [['', lead, ...columns], ...lines.reduce(underGroup, { group: '', lines: [] }).lines] : [[empty]]),
        ...(note ? [[note]] : []),
      ]),
    ),
    [],
    [byHand],
  ];
  return { ...toFile('monthly-figures', month, rows), month };
}

/** In a file nothing is indented: the heading a row belongs to stands in front of it. */
function underGroup({ group, lines }, { name, kind, cells }) {
  if (kind === 'GROUP') return { group: name, lines: cells ? [...lines, [name, 'All', ...cells]] : lines };
  const isBelow = kind === 'SUB' || (kind === 'TOTAL' && name === 'All' && group && lines.at(-1)?.[0] === group);
  return { group: isBelow ? group : '', lines: [...lines, [isBelow ? group : '', name, ...cells]] };
}
