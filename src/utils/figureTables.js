import { Prisma } from '@prisma/client';
import { AGE_UNKNOWN } from '../config/ageGroups.js';
import { OFFSET_MINUTES } from './localTime.js';

/**
 * The tables of the monthly figures. They are worded here once, so that the page, the paper
 * and the file say the same: `{ title, lead, columns, rows: [{ name, cells, kind? }] }`.
 * `lead` stands over the names. `kind` is GROUP for a heading without cells, SUB for part of
 * the row above, TOTAL, or APART for what the total leaves out. A null cell has no figure.
 */

// Pieces of a query. Except for the moments, what goes in here is written in the code.

/** A moment as the database keeps it, whatever time zone its server is set to. */
export const moment = (date) => Prisma.sql`${date.toISOString().slice(0, -1)}::timestamp`;
export const inMonth = (column, { gte, lt }) => Prisma.sql`${Prisma.raw(column)} >= ${moment(gte)} AND ${Prisma.raw(column)} < ${moment(lt)}`;
/** The day in Nepal of a column that holds a moment. */
export const dayOf = (column) => Prisma.raw(`(${column} + interval '${OFFSET_MINUTES} minutes')::date`);

/**
 * The number of the age group somebody born on `born` was in on `day`; the number after the
 * last one if that isn't known. Whoever is born on 29 February is a year older on 1 March.
 */
export const ageOn = (day, born, ages) =>
  Prisma.raw(`CASE WHEN ${born} IS NULL OR ${born} > ${day} THEN ${ages.length} ${ages.map(({ from }, i) => ({ from, i })).reverse().map(({ from, i }) => `WHEN ${born} <= (${day} - interval '${from}')::date THEN ${i}`).join(' ')} END`);

// Tables from counted rows, `{ sex, age?, count, … }`

export const SEXES = [['FEMALE', 'Female'], ['MALE', 'Male'], ['OTHER', 'Other']];
export const SEX_COLUMNS = [...SEXES.map(([, label]) => label), 'All'];
export const ageColumns = (ages) => [...ages.map((age) => age.label), AGE_UNKNOWN, 'All'];

export const sum = (rows, field = 'count') => rows.reduce((total, row) => total + row[field], 0);

/** Female, male, other, all. */
export const sexCells = (rows, field) => [...SEXES.map(([sex]) => sum(rows.filter((row) => row.sex === sex), field)), sum(rows, field)];

/** Every age group, unknown, all. */
export const ageCells = (rows, ages, field) => [...Array.from({ length: ages.length + 1 }, (_, age) => sum(rows.filter((row) => row.age === age), field)), sum(rows, field)];

/** A heading, and below it a row for each sex and one for all. With `onlyFound`, only the sexes there are. */
export const sexRows = (name, rows, ages, { field, onlyFound = false } = {}) => [
  { name, kind: 'GROUP' },
  ...SEXES.map(([sex, label]) => ({ name: label, cells: ageCells(rows.filter((row) => row.sex === sex), ages, field), kind: 'SUB' })).filter((row) => !onlyFound || row.cells.at(-1)),
  { name: 'All', cells: ageCells(rows, ages, field), kind: 'TOTAL' },
];
