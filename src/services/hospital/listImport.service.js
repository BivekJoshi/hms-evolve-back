import { LISTS, MAX_LINES, WHY } from '../../config/listColumns.js';
import { env } from '../../config/env.js';
import prisma from '../../lib/prisma.js';
import { ApiError } from '../../utils/ApiError.js';
import { cleanCell, headingKey, readTable, toCsv, toLastingCsv } from '../../utils/csvFile.js';
import { fromDateColumn, localDay } from '../../utils/localTime.js';
import { paginate } from '../../utils/pagination.js';
import { readText } from '../../utils/readBody.js';
import { findOrder, looksEnglish, looksNepali, readCell } from '../../utils/sheetCell.js';
import { LIST_KINDS } from './listKinds.service.js';

/**
 * Bringing in a list a hospital has already, from a file of a spreadsheet, and taking the
 * same lists out. First the file is only checked. Then it is sent again, checked again
 * and saved in one transaction, all of it or nothing. What is there already is left out
 * and never changed. The file itself is not kept.
 */

const PREVIEW = 5;
const MOST_SHOWN = 1000; // problems on the page; the file with the lines left out has them all
const SAVING = { timeout: 120_000, maxWait: 15_000 };

const number = (count) => count.toLocaleString('en');
const lines = (count) => `${number(count)} ${count === 1 ? 'line' : 'lines'}`;

// -----------------------------------------------------------------------------
// The lists, and what was brought in
// -----------------------------------------------------------------------------

/** Each list with its columns and how many the hospital has. */
export async function describeLists(hospitalId) {
  const lists = await Promise.all(
    Object.entries(LISTS).map(async ([key, { title, columns }]) => ({
      key,
      title,
      count: await LIST_KINDS[key].count(hospitalId),
      columns: columns.map(({ label, required = false }) => ({ label, required })),
    })),
  );
  return { lists, maxLines: MAX_LINES, maxMegabytes: env.uploads.maxFileMb };
}

const importSelect = { id: true, list: true, fileName: true, added: true, there: true, leftOut: true, createdAt: true, createdBy: { select: { name: true } } };
const titleOf = (kind) => Object.values(LISTS).find((list) => list.kind === kind).title;
const toImport = ({ createdBy, list, ...row }) => ({ ...row, title: titleOf(list), createdBy: createdBy.name });

export function listImports(hospitalId, query) {
  const where = { hospitalId };
  return paginate(query, {
    count: () => prisma.listImport.count({ where }),
    find: async (range) => (await prisma.listImport.findMany({ where, ...range, select: importSelect, orderBy: { id: 'desc' } })).map(toImport),
  });
}

// -----------------------------------------------------------------------------
// Reading a file
// -----------------------------------------------------------------------------

/** A value as it stands in a file: the reader understands it again. */
function writeCell({ type, choices }, value) {
  if (value === null || value === undefined || value === '') return '';
  if (type === 'choice') return choices[value][0];
  if (type === 'flag') return value ? 'Yes' : 'No';
  return value instanceof Date ? fromDateColumn(value) : value;
}

/** One line of a file. `body` is what the cells mean, `data` what will be saved. */
class Line {
  constructor({ line, cells, values }) {
    Object.assign(this, { line, cells, values, body: {}, data: {}, problems: [], isThere: false, why: null });
  }
  isWrong = (column) => this.problems.some((problem) => problem.column === column);
  wrong = (column, message) => {
    this.problems.push({ column, message });
    return null;
  };
  there = (why) => {
    this.isThere = true;
    this.why = why;
  };
}

const ORDERS = [
  { value: 'DMY', label: 'The day comes first: day/month/year' },
  { value: 'MDY', label: 'The month comes first: month/day/year' },
];
const CALENDARS = [
  { value: 'BS', label: 'Nepali dates (BS)' },
  { value: 'AD', label: 'English dates (AD)' },
];
const AGES = [
  { value: 'NO', label: 'Leave the date of birth empty' },
  { value: 'YES', label: 'Write the 1st of January of the year they were born in' },
];

/**
 * What can't be known from the file alone, with the answers so far: `[{ key, text, options,
 * value }]`. One without a `value` has to be answered first. The order of days is shown even
 * where the file tells it, because one mistyped date could have told it wrongly.
 */
function findQuestions(table, answers) {
  const questions = [];
  const ask = (key, text, options, found = null) => questions.push({ key, text, options, value: options.some((option) => option.value === answers[key]) ? answers[key] : found });
  for (const column of table.known.filter(({ type }) => type === 'day' || type === 'nepaliDay')) {
    const texts = table.records.map((record) => record.values[column.key]).filter(Boolean);
    if (column.key === 'dateOfBirth' && looksNepali(texts)) {
      ask('calendar', `Many days under “${column.label}” are still to come, such as ${texts.find((text) => looksNepali([text, text]))}. Which calendar are they in?`, CALENDARS);
    }
    // “जन्म मिति” alone says no calendar, and English days of children would be read as those of old people.
    if (column.type === 'nepaliDay' && looksEnglish(texts)) {
      ask(`calendar.${column.key}`, `The days under “${column.label}” look like English ones, such as ${texts[0]}. Which calendar are they in?`, CALENDARS);
    }
    const found = findOrder(texts);
    if (found) {
      const example = found.example ?? texts.find((text) => findOrder([text]));
      ask(`order.${column.key}`, `Under “${column.label}” stand dates like ${example}.${found.isMixed ? ' Some of them fit only one order, some only the other: those of the other order will be wrong.' : ''} What comes first?`, ORDERS, found.order === 'ASK' ? null : found.order);
    }
  }
  if (table.known.some(({ type }) => type === 'age')) {
    const births = table.known.filter(({ type }) => type === 'day' || type === 'nepaliDay').map(({ key }) => key);
    const count = table.records.filter(({ values }) => values.age && !births.some((key) => values[key])).length;
    if (count) ask('age', `${lines(count)} ${count === 1 ? 'has' : 'have'} an age and no date of birth. The app keeps a date of birth, and works out the age from it.`, AGES, 'NO');
  }
  return questions;
}

const isExample = (key, { values }) => LISTS[key].examples.some((example) => headingKey(example.name) === headingKey(values.name ?? ''));

/** Every line of the file, checked by itself. */
function readLines(key, table, answers) {
  const { columns } = LISTS[key];
  const kind = LIST_KINDS[key];
  const isAsked = ({ type }) => type !== 'age' || answers.age === 'YES';
  const typeOf = (column) => {
    if (column.key === 'dateOfBirth' && answers.calendar === 'BS') return { ...column, type: 'nepaliDay' };
    return answers[`calendar.${column.key}`] === 'AD' ? { ...column, type: 'day' } : column;
  };
  const read = columns.filter(isAsked).map((column) => ({ ...typeOf(column), order: answers[`order.${column.key}`] }));
  const firsts = new Map();
  return table.records.filter((record) => !isExample(key, record)).map((record) => {
    const line = new Line(record);
    for (const column of read) {
      try {
        line.body[column.key] = readCell(column, record.values[column.key], { separator: table.separator });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        line.wrong(column.key, error.message);
      }
    }
    const thing = kind.sameThing?.(line.body);
    const first = thing && firsts.get(thing);
    if (first) for (const column of kind.inherits) if (!record.values[column]) line.body[column] = first.body[column];
    for (const { key: column, label, required } of columns) if (required && (line.body[column] ?? '') === '' && !line.isWrong(column)) line.wrong(column, `${label} is missing`);
    kind.read(line, answers);
    if (thing && !first && !line.problems.length) firsts.set(thing, line);
    return line;
  });
}

const parseAnswers = (raw) => {
  try {
    const answers = JSON.parse(raw || '{}');
    return answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {};
  } catch {
    throw ApiError.badRequest('The answers could not be read');
  }
};

/** Read a file as far as that goes without the database. */
function openFile(key, file, body) {
  if (!file) throw ApiError.badRequest('Choose a file');
  const table = readTable(file.buffer, LISTS[key].columns, { maxLines: MAX_LINES });
  const questions = findQuestions(table, parseAnswers(body.answers));
  const isOpen = questions.some((question) => !question.value);
  const answers = Object.fromEntries(questions.map((question) => [question.key, question.value]));
  const read = isOpen ? [] : readLines(key, table, answers);
  if (!isOpen && !read.length) throw ApiError.badRequest('There is nothing in this file but the headings and our examples.', { code: 'NOTHING_IN_IT' });
  return { key, table, questions, isOpen, lines: read, examples: table.records.length - read.length };
}

/** Compare the lines with what the hospital has. */
async function placeLines(db, hospitalId, { key, lines: read }, isSaving = false) {
  const kind = LIST_KINDS[key];
  const right = read.filter((line) => !line.problems.length);
  const known = await kind.load(db, hospitalId, right, isSaving);
  if (kind.placeAll) kind.placeAll(read, known);
  else kind.place(right, known);
  return { fresh: read.filter((line) => !line.isThere && !line.problems.length), there: read.filter((line) => line.isThere), wrong: read.filter((line) => line.problems.length) };
}

/** The wrong lines as they came, and why each was left out. Corrected there, the file can be brought in. */
function leftOutFile({ key, table }, wrong) {
  if (!wrong.length) return null;
  const labels = new Map(LISTS[key].columns.map((column) => [column.key, column.label]));
  const places = table.headings.flatMap((heading, place) => (headingKey(heading) === headingKey(WHY) ? [] : [place]));
  return toLastingCsv([
    [...places.map((place) => cleanCell(table.headings[place])), WHY],
    ...wrong.map((line) => [...places.map((place) => cleanCell(line.cells[place])), line.problems.map(({ column, message }) => `${labels.get(column)}: ${message}`).join(' / ')]),
  ]);
}

/** Check a file. Nothing is saved. */
export async function checkList(user, key, file, body) {
  const opened = openFile(key, file, body);
  const { table, questions, isOpen, examples } = opened;
  const about = {
    fileName: file.originalname,
    questions,
    isOpen,
    headingsOn: table.headingsOn,
    ignored: table.ignored.filter((heading) => headingKey(heading) !== headingKey(WHY)),
    lines: table.records.length,
  };
  if (isOpen) return about;

  const { fresh, there, wrong } = await placeLines(prisma, user.hospitalId, opened);
  const { columns } = LISTS[key];
  const labels = new Map(columns.map((column) => [column.key, column.label]));
  const values = fresh.slice(0, PREVIEW).map((line) => ({ line: line.line, values: { ...line.data, ...line.part, ...line.stock, ...(line.part && { name: line.data.name, partName: line.part.name }) } }));
  const shown = columns.filter((column) => values.some((row) => writeCell(column, row.values[column.key]) !== ''));
  return {
    ...about,
    examples,
    fresh: fresh.length,
    there: there.length,
    wrong: wrong.length,
    makes: fresh.length ? LIST_KINDS[key].makes(fresh) : [],
    preview: { columns: shown.map((column) => column.label), rows: values.map(({ line, values: row }) => ({ line, cells: shown.map((column) => String(writeCell(column, row[column.key]))) })) },
    thereLines: there.slice(0, MOST_SHOWN).map(({ line, why }) => ({ line, message: why })),
    problems: wrong.slice(0, MOST_SHOWN).flatMap((line) => line.problems.map(({ column, message }) => ({ line: line.line, column: labels.get(column), message }))),
    leftOutFile: leftOutFile(opened, wrong),
  };
}

// -----------------------------------------------------------------------------
// Saving it
// -----------------------------------------------------------------------------

/**
 * Bring a list in: `{ answers, leaveOut, requestKey }` with the file. The same one sent
 * twice counts once. Two people with one list wait for each other, so the second finds
 * what the first has brought. Gives `{ row, isNew, leftOutFile }`.
 */
export async function bringIn(user, key, file, body) {
  const { hospitalId } = user;
  const requestKey = readText(body, 'requestKey', 'The request key', { maxLength: 64, required: true });
  const findDone = async (db) => {
    const row = await db.listImport.findUnique({ where: { hospitalId_requestKey: { hospitalId, requestKey } }, select: importSelect });
    return row && { row: toImport(row), isNew: false, leftOutFile: null };
  };
  const before = await findDone(prisma);
  if (before) return before;

  const save = () => {
    const opened = openFile(key, file, body);
    if (opened.isOpen) throw ApiError.badRequest('Answer the question about the file first', { code: 'QUESTION' });
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(${hospitalId}::int, hashtext(${`list ${key}`}))`;
      const done = await findDone(tx);
      if (done) return done;
      const { fresh, there, wrong } = await placeLines(tx, hospitalId, opened, true);
      if (wrong.length && body.leaveOut !== 'true') throw ApiError.conflict(`${lines(wrong.length)} of this file ${wrong.length === 1 ? 'is' : 'are'} wrong. Correct ${wrong.length === 1 ? 'it' : 'them'}, or say that ${wrong.length === 1 ? 'it is' : 'they are'} to be left out.`, { code: 'WRONG_LINES' });
      if (!fresh.length) throw ApiError.conflict('Nothing in this file is new, so nothing was saved.', { code: 'NOTHING_NEW' });
      await LIST_KINDS[key].write(tx, user, fresh);
      const row = await tx.listImport.create({
        data: { hospitalId, list: LISTS[key].kind, fileName: (file.originalname || 'file').slice(0, 255).toWellFormed(), added: fresh.length, there: there.length, leftOut: wrong.length, requestKey, createdById: user.id },
        select: importSelect,
      });
      return { row: toImport(row), isNew: true, leftOutFile: leftOutFile(opened, wrong) };
    }, SAVING);
  };
  try {
    return await save();
  } catch (error) {
    // Somebody added one of them by hand at the same moment. Now it is there, and is left out.
    if (error.code !== 'P2002') throw error;
    return save();
  }
}

// -----------------------------------------------------------------------------
// Files to take away
// -----------------------------------------------------------------------------

const toFile = (key, rows) => {
  const { columns } = LISTS[key];
  return toCsv([columns.map((column) => column.label), ...rows.map((row) => columns.map((column) => writeCell(column, row[column.key])))]);
};

/** The headings and two examples, which are never brought in. */
export const emptyFile = (key) => ({ name: `${key}-empty.csv`, text: toFile(key, LISTS[key].examples) });

/** The list as it is now, in the columns the reader knows. */
export async function takeOut(hospitalId, key) {
  const rows = await LIST_KINDS[key].rows(hospitalId);
  return { name: `${key}-${localDay()}.csv`, text: toFile(key, rows), count: rows.length };
}

/** For the audit log: the list and how many lines, never what stands in them or the name of the file. */
export const sayTakenOut = (key, { count }) => `Took out a list as a file: ${LISTS[key].title}, ${lines(count)}`;
export const sayBroughtIn = (key, { row, isNew }) => `${isNew ? 'Brought in a list from a file' : 'Sent a list again, which was in already'}: ${LISTS[key].title}, ${lines(row.added)} added, ${number(row.there + row.leftOut)} left out`;
