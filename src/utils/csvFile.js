import { ApiError } from './ApiError.js';

/**
 * Files for and from a spreadsheet: text, one record a line, as Excel, LibreOffice and
 * Google Sheets write it. Each of them has its own habits, and Excel's change with the
 * computer's region, so the reader finds out what it was given instead of asking.
 */

// -----------------------------------------------------------------------------
// Writing
// -----------------------------------------------------------------------------

/** A spreadsheet reads a cell that starts with one of these as a formula; someone else may have typed it. The quote before it is taken off again by cleanCell(). */
const FORMULA = /^'*[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-\d{1,11}(\.\d+)?$/;
const quoted = (text) => (/[",;\n\r\t]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

export const csvCell = (value) => quoted(typeof value === 'string' && FORMULA.test(value) && !PLAIN_NUMBER.test(value) ? `'${value}` : String(value ?? ''));

const toText = (rows, cell) => `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;

/** Rows as a file. The mark at the start tells Excel that it is UTF-8. */
export const toCsv = (rows) => toText(rows, csvCell);

/** Text Excel would change by opening it: 014412345 loses its zero, 12-03 becomes a day in March, a long number its end. */
const CHANGED = /^(0\d+|\d{12,}|\d+E\d+|\d{1,4}[-/]\d{1,4}(-\d{1,2})?)$/i;
const A_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The same for a file that is corrected in Excel and brought in again: such text is written as ="014412345", which stays as it is. */
export const toLastingCsv = (rows) => toText(rows, (value) => (typeof value === 'string' && CHANGED.test(value) && !A_DAY.test(value) ? `"=""${value}"""` : csvCell(value)));

// -----------------------------------------------------------------------------
// Reading
// -----------------------------------------------------------------------------

const HOW = 'In Excel choose File, Save as, and then “CSV UTF-8 (Comma delimited)”. In Google Sheets choose File, Download, “Comma-separated values”.';
const refuse = (what) => {
  throw ApiError.badRequest(`${what} ${HOW}`, { code: 'WRONG_FILE' });
};

const OTHER_FILES = [
  { bytes: [0x50, 0x4b, 0x03, 0x04], what: 'This is an Excel workbook or another packed file, not a CSV file.' },
  { bytes: [0xd0, 0xcf, 0x11, 0xe0], what: 'This is an old Excel workbook, not a CSV file.' },
  { bytes: [0x25, 0x50, 0x44, 0x46], what: 'This is a PDF, not a CSV file.' },
  { bytes: [0x89, 0x50, 0x4e, 0x47], what: 'This is a picture, not a CSV file.' },
  { bytes: [0xff, 0xd8, 0xff], what: 'This is a picture, not a CSV file.' },
];

const startsWith = (buffer, bytes) => bytes.every((byte, i) => buffer[i] === byte);

/** The text in a file, or a refusal that says how to save it rightly. */
export function readTextFile(buffer) {
  const other = OTHER_FILES.find(({ bytes }) => startsWith(buffer, bytes));
  if (other) refuse(other.what);
  let encoding = 'utf-8';
  if (startsWith(buffer, [0xff, 0xfe])) encoding = 'utf-16le'; // Excel's “Unicode Text”
  else if (startsWith(buffer, [0xfe, 0xff])) encoding = 'utf-16be';
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(buffer);
  } catch {
    refuse('The letters in this file can’t be read, because it was saved in an old encoding.');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\0-\x08\x0e-\x1f]/.test(text)) refuse('This is not a file with text in it.');
  if (/^\s*(<!doctype|<html|<\?xml|\{\\rtf)/i.test(text)) refuse('This is a web page or a document, not a CSV file.');
  if (!text.trim()) throw ApiError.badRequest('This file is empty', { code: 'WRONG_FILE' });
  return text;
}

const LONGEST_CELL = 5000;
const MOST_COLUMNS = 500; // a million of them would keep the server busy for seconds

/**
 * The records of a text: `[{ line, cells }]` without the empty ones. `line` is the number
 * the row has in the spreadsheet, so a line break inside a cell doesn't count.
 */
export function splitRecords(text, separator) {
  const records = [];
  let line = 1;
  let cells = [];
  let at = 0;
  const end = text.length;
  const finish = () => {
    while (cells.length && !cells.at(-1).trim()) cells.pop(); // columns nobody filled
    if (cells.length > MOST_COLUMNS) throw ApiError.badRequest(`Line ${line} has ${cells.length.toLocaleString('en')} columns. At most ${MOST_COLUMNS} can be read.`, { code: 'WRONG_FILE' });
    if (cells.length) records.push({ line, cells });
    cells = [];
    line += 1;
  };
  while (at < end) {
    let cell = '';
    if (text[at] === '"') {
      let from = at + 1;
      for (;;) {
        const quote = text.indexOf('"', from);
        if (quote < 0) throw ApiError.badRequest(`A quotation mark (") on line ${line} is opened and never closed. Take it out, or close it.`, { code: 'WRONG_FILE' });
        cell += text.slice(from, quote);
        at = quote + 1;
        if (text[at] !== '"') break;
        cell += '"';
        from = at + 1;
      }
    }
    // Quotes inside a cell that doesn't start with one are ordinary: Needle 1.5" long.
    const from = at;
    while (at < end && text[at] !== separator && text[at] !== '\n' && text[at] !== '\r') at += 1;
    cell += text.slice(from, at);
    if (cell.length > LONGEST_CELL) throw ApiError.badRequest(`A cell on line ${line} is longer than ${LONGEST_CELL.toLocaleString('en')} letters. Most likely a quotation mark (") there is opened and never closed.`, { code: 'WRONG_FILE' });
    cells.push(cell);
    if (at >= end) break;
    if (text[at] === separator) {
      at += 1;
      if (at >= end) cells.push('');
      continue;
    }
    if (text[at] === '\r' && text[at + 1] === '\n') at += 1;
    at += 1;
    finish();
  }
  if (cells.length) finish();
  return records;
}

const EXCEL_ERROR = /^#(N\/A|REF!|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!|#+)$/i;
export const isSheetError = (text) => EXCEL_ERROR.test(text);

/** What somebody sees in the cell: on one line, without the marks csvCell() and Excel put around text. */
export function cleanCell(raw) {
  const text = (raw ?? '').replace(/[\u200b\u2060\ufeff]/g, '').replace(/\s+/g, ' ').trim();
  const [, exact] = /^="([^"]*)"$/.exec(text) ?? [];
  if (exact !== undefined) return exact.trim();
  return /^'+[=+\-@]/.test(text) ? text.slice(1) : text;
}

/** A heading as it is compared: no capitals, spaces, stars or dots. Marks above and below Nepali letters stay. */
export const headingKey = (text) => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

const UNIT_AT_END = /[\s.(]+(in\s+)?(npr|nrs|rs|रु|रू)[\s.)]*$/iu;
const IN_BRACKETS = /[([](?!\s*(b\.?\s*s|bikram|nepali|वि))[^)\]]*[)\]]/giu; // “(BS)” changes what a date means

/** The ways a heading may be meant: as it stands, without what is in brackets, without its currency. */
function headingKeys(cell) {
  const text = cleanCell(cell).slice(0, 200);
  return [text, text.replace(IN_BRACKETS, ' '), text.replace(UNIT_AT_END, '')].map(headingKey).filter(Boolean);
}

const SEPARATORS = [',', ';', '\t'];
const LOOK_FOR_HEADINGS = 20; // lines: above them may stand a title and a date

/**
 * Read a file whose columns are described by `columns`: `[{ key, label, names, required }]`.
 * Gives `{ headings, headingsOn, ignored, records, separator }`, where a record is
 * `{ line, cells, values }` and `values` has the text of each known column.
 */
export function readTable(buffer, columns, { maxLines }) {
  let text = readTextFile(buffer);
  const [declared, told] = /^sep=(.)\r?\n/i.exec(text) ?? []; // a line only Excel understands
  if (declared) text = text.slice(declared.length);

  const byName = new Map(columns.flatMap((column) => [column.label, ...(column.names ?? [])].map((name) => [headingKey(name), column])));
  const columnOf = (cell) => headingKeys(cell).map((name) => byName.get(name)).find(Boolean) ?? null;

  let best = null;
  let failure = null;
  for (const separator of told ? [told] : SEPARATORS) {
    let records;
    try {
      records = splitRecords(text, separator);
    } catch (error) {
      failure ??= error; // a quotation mark in the wrong place may only be wrong for this separator
      continue;
    }
    for (const [index, record] of records.slice(0, LOOK_FOR_HEADINGS).entries()) {
      const found = record.cells.map(columnOf);
      const known = new Set(found.filter(Boolean)).size;
      if (known > (best?.known ?? 0)) best = { separator, records, index, found, known };
    }
  }
  if (!best) {
    if (failure) throw failure;
    throw ApiError.badRequest(`None of the headings were found. The first lines need a line with: ${columns.filter((column) => column.required).map((column) => column.label).join(', ')}. The empty file has them all.`, { code: 'NO_HEADINGS' });
  }

  const { separator, index, found } = best;
  const all = best.records;
  const headings = all[index].cells;
  for (const column of columns) {
    const places = found.flatMap((item, place) => (item === column ? [place] : []));
    if (places.length > 1) {
      throw ApiError.badRequest(`The columns ${places.map((place) => `“${cleanCell(headings[place]).slice(0, 60)}”`).join(' and ')} both mean ${column.label}. Keep one, or give the other another heading.`, { code: 'TWICE' });
    }
  }
  const missing = columns.filter((column) => column.required && !found.includes(column));
  if (missing.length) {
    throw ApiError.badRequest(`${missing.length === 1 ? 'A column is' : 'These columns are'} missing: ${missing.map((column) => column.label).join(', ')}. The headings were read from line ${all[index].line + (declared ? 1 : 0)}.`, { code: 'NO_HEADINGS' });
  }
  const rows = all.slice(index + 1);
  if (rows.length > maxLines) {
    throw ApiError.badRequest(`This file has ${rows.length.toLocaleString('en')} lines. At most ${maxLines.toLocaleString('en')} fit at once: split it into several files, each with the headings.`, { code: 'TOO_LONG' });
  }
  const shift = declared ? 1 : 0;
  return {
    separator,
    headings,
    headingsOn: all[index].line + shift,
    known: columns.filter((column) => found.includes(column)),
    ignored: headings.filter((heading, place) => !found[place] && cleanCell(heading)).map((heading) => cleanCell(heading).slice(0, 60)),
    records: rows.map(({ line, cells }) => ({ line: line + shift, cells, values: Object.fromEntries(found.flatMap((column, place) => (column ? [[column.key, cleanCell(cells[place])]] : []))) })),
  };
}
