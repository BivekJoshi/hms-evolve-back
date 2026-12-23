import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanCell, readTable, splitRecords, toCsv, toLastingCsv } from '../src/utils/csvFile.js';
import { findOrder, looksNepali, readCell } from '../src/utils/sheetCell.js';

const COLUMNS = [
  { key: 'name', label: 'Name', required: true, names: ['Full name', 'नाम'] },
  { key: 'price', label: 'Price', required: true, names: ['Rate', 'मूल्य'] },
  { key: 'born', label: 'Date of birth', names: ['DOB'] },
  { key: 'bornBs', label: 'Date of birth (BS)', names: ['DOB BS'] },
];
const read = (text, columns = COLUMNS, maxLines = 100) => readTable(Buffer.isBuffer(text) ? text : Buffer.from(text), columns, { maxLines });
const values = (table) => table.records.map((record) => record.values);

test('the three separators, with quotes, line breaks and either end of line', () => {
  for (const separator of [',', ';', '\t']) {
    for (const end of ['\n', '\r\n', '\r']) {
      const text = ['Name,Price', '"Ram, ""the"" first; \t",10', '"Two\nlines",20'].map((line) => (separator === ',' ? line : line.replace(/,(?=[\dP])/g, separator))).join(end);
      const table = read(text);
      assert.equal(table.separator, separator);
      assert.deepEqual(values(table), [{ name: 'Ram, "the" first;', price: '10' }, { name: 'Two lines', price: '20' }]);
      assert.deepEqual(table.records.map((record) => record.line), [2, 3], 'the numbers of the rows in the spreadsheet');
    }
  }
});

test('UTF-8 with and without a mark, and UTF-16 as Excel’s Unicode text', () => {
  const text = 'नाम\tमूल्य\r\nसीता थापा\t१००\r\n';
  const little = Buffer.from(`\uFEFF${text}`, 'utf16le');
  const big = Buffer.from(little).swap16();
  for (const file of [Buffer.from(text), Buffer.from(`\uFEFF${text}`), little, big]) assert.deepEqual(values(read(file)), [{ name: 'सीता थापा', price: '१००' }]);
});

test('other files are refused, with how to save it rightly', () => {
  const latin = Buffer.from('Name,Price\nJos\xe9,10', 'latin1');
  for (const bytes of [Buffer.from('PK\x03\x04xl/workbook'), Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1]), Buffer.from('%PDF-1.7'), latin, Buffer.from('Name,Price\nA\0B,1'), Buffer.from([1, 2, 3, 4, 5]), Buffer.from('<html><table>')]) {
    assert.throws(() => read(bytes), (error) => error.details.code === 'WRONG_FILE' && /CSV UTF-8/.test(error.message));
  }
  for (const empty of ['', '\uFEFF', ' \n \n']) assert.throws(() => read(empty), /empty/);
});

test('headings: any order, capitals, units, stars, a title above, a line only Excel understands', () => {
  const table = read('sep=;\nPrice list 2083;;\n;;\n RATE (NPR)* ;Colour;full  NAME;;;\n5;red;A;;;\n;;;;;\n6;;B;;;');
  assert.deepEqual(values(table), [{ price: '5', name: 'A' }, { price: '6', name: 'B' }]);
  assert.deepEqual([table.headingsOn, table.ignored, table.records.map((record) => record.line)], [4, ['Colour'], [5, 7]]);
  assert.deepEqual(read('Name,Price in Rs.\nA,1').known.map((column) => column.key), ['name', 'price']);
  assert.throws(() => read('Name\nA'), /missing: Price/);
  assert.throws(() => read('Name,Full name,Price\nA,B,1'), /“Name” and “Full name” both mean Name/);
  assert.throws(() => read('A,B\n1,2'), /None of the headings/);
  // Nepali dates are never taken for English ones because a bracket was not understood.
  const dates = read('Name,Price,DOB (B.S.),Birthday (BS)\nA,1,2047-01-01,x');
  assert.deepEqual([dates.records[0].values.bornBs, dates.records[0].values.born, dates.ignored], ['2047-01-01', undefined, ['Birthday (BS)']]);
});

test('too long, and a quotation mark that is never closed', () => {
  const many = (count) => `Name,Price\n${'A,1\n'.repeat(count)}`;
  assert.equal(read(many(100)).records.length, 100);
  assert.throws(() => read(many(101)), /101 lines. At most 100/);
  assert.throws(() => read('Name,Price\n"A,1\nB,2\n'), /line 2 is opened and never closed/);
  assert.deepEqual(splitRecords('Needle 1.5" long,3', ',')[0].cells, ['Needle 1.5" long', '3']);
  assert.equal(read('Name,Price').records.length, 0);
});

test('what is written is read again, and nothing in it runs as a formula', () => {
  const cells = ['=1+1', '+977 98', '@now', '-2+3', "'=x", "'quoted'", 'a "b", c;\td', '9841000000', '014412345', '123456789012345', '12-03', '2E5', '1990-04-05', '-2.5', '', 'नमस्ते'];
  for (const write of [toCsv, toLastingCsv]) {
    const text = write([['Name', 'Price'], ...cells.map((cell) => [cell, 1])]);
    const [, ...rows] = splitRecords(text.replace('\uFEFF', ''), ',');
    assert.deepEqual(rows.map((row) => cleanCell(row.cells[0])), cells.map((cell) => cell.replace(/\s+/g, ' ')));
    for (const [cell] of rows.map((row) => row.cells)) assert.ok(!/^[=+@\t]|^-(?!\d+(\.\d+)?$)/.test(cell) || /^="[\dE/-]+"$/i.test(cell), cell);
  }
  assert.match(toCsv([['9841000000', -2.5, '-2.5']]), /^\uFEFF9841000000,-2.5,-2.5\r\n$/);
  assert.match(toLastingCsv([['014412345']]), /"=""014412345"""/);
});

const cell = (type, text, more = {}) => readCell({ type, ...more }, text, { separator: ',', ...more });
const refused = (type, text, message, more) => assert.throws(() => cell(type, text, more), (error) => error.statusCode === 400 && message.test(error.message), `${type} ${text}`);

test('numbers as people and regions write them', () => {
  const good = { '1200': 1200, 'Rs. 1,200/-': 1200, '1,20,000.50': 120000.5, 'NPR 5': 5, '१२५': 125, '1.234.567': 1234567, '1.234,50': 1234.5, '12,5': 12.5, '-3.5': -3.5, '1 200': 1200, '0.125': 0.125, 'रु ५००': 500, '1.200': 1.2, '-': '', '10.': 10 };
  for (const [text, number] of Object.entries(good)) assert.equal(cell('number', text), number, text);
  for (const text of ['abc', '1,2,3', '12 tabs', '(5)', '1.2.3', '5%', '1,23,4']) refused('number', text, /is not a number/);
  refused('number', '1.2E+05', /shortened/);
  // Where semicolons stand between the columns, a comma is the decimal mark and 1.200 may be 1200.
  const region = { separator: ';' };
  assert.equal(cell('number', '12,50', region), 12.5);
  assert.equal(cell('number', '1.200,50', region), 1200.5);
  refused('number', '1.200', /can be 1200/, region);
  refused('number', '1,200', /can be 1200/, region);
});

test('phone and card numbers', () => {
  assert.equal(cell('phone', '9841000000'), '9841000000');
  assert.equal(cell('phone', '9841000000.0'), '9841000000');
  refused('phone', '9.841E+09', /Excel shortened this number/);
  refused('phone', '014412345 / 9.841E+09', /Excel shortened/);
  for (const nothing of ['-', 'N/A', '0', 'none', '—']) assert.equal(cell('code', nothing), '', nothing);
  refused('code', '#N/A', /The spreadsheet wrote an error/);
});

test('words for a choice, yes and no, and blood groups', () => {
  const choices = { MALE: ['Male', 'M', 'पुरुष'], FEMALE: ['Female', 'F', 'महिला'] };
  for (const text of ['male', 'M', ' MALE.', 'पुरुष']) assert.equal(cell('choice', text, { choices }), 'MALE', text);
  refused('choice', 'x', /“x” is not known. Write one of: Male, Female/, { choices });
  assert.deepEqual(['Yes', 'n', '1', 'होइन'].map((text) => cell('flag', text)), [true, false, true, false]);
  refused('flag', 'maybe', /neither Yes nor No/);
  for (const [text, group] of Object.entries({ 'o+': 'O+', 'AB -ve': 'AB-', 'B positive': 'B+', '0+': 'O+', 'A Rh(-)': 'A-', 'O pos': 'O+', 'A NEG': 'A-', 'Unknown': '' })) assert.equal(cell('bloodGroup', text), group, text);
  refused('bloodGroup', 'C+', /not a blood group/);
  refused('bloodGroup', 'O', /not a blood group/);
});

test('days in every form, and those that can’t be known', () => {
  const day = (text, order) => cell('day', text, { order });
  for (const text of ['1990-04-05', '1990/4/5', '5-Apr-1990', '5 April 1990', 'April 5, 1990', '1990-04-05 00:00:00', '1990-04-05T00:00:00.000Z', '१९९०-०४-०५']) assert.equal(day(text), '1990-04-05', text);
  assert.equal(day('4/5/1990', 'DMY'), '1990-05-04');
  assert.equal(day('4/5/1990', 'MDY'), '1990-04-05');
  assert.equal(day('4.5.1990 0:00', 'DMY'), '1990-05-04');
  refused('day', '13/25/1990', /not a real date/, { order: 'DMY' });
  refused('day', '1990-02-30', /not a real date/);
  refused('day', '5-Apr-90', /two digits/);
  refused('day', '32968', /Format the column there as a date/);
  refused('day', 'about 1990', /is not a date/);
  refused('day', '1990', /is not a date/);
  refused('day', '04/1990', /has no day/);
  // An expiry date often has only its month: the last day of it.
  const expiry = (text) => cell('day', text, { monthIsEnough: true, order: 'DMY' });
  assert.deepEqual(['May-27', '02/2028', '2027-11', '31-Dec-27', 'May 2027'].map(expiry), ['2027-05-31', '2028-02-29', '2027-11-30', '2027-12-31', '2027-05-31']);
  refused('day', '13/2027', /not a real date/, { monthIsEnough: true });
});

test('Nepali days', () => {
  assert.equal(cell('nepaliDay', '2072-01-12'), '2015-04-25');
  assert.equal(cell('nepaliDay', '१२/०१/२०७२', { order: 'DMY' }), '2015-04-25');
  refused('nepaliDay', '2072-01-32', /not a day of the Nepali calendar/);
  refused('nepaliDay', '1995-01-01', /from 2000 to 2090/);
  assert.ok(looksNepali(['2047-04-05', '2050-01-01', '1990-01-01']));
  assert.ok(!looksNepali(['1990-01-01', '2047-04-05', ...Array(50).fill('1980-01-01')]));
});

test('whether the day or the month comes first', () => {
  assert.equal(findOrder(['1990-04-05', '']), null);
  assert.equal(findOrder(['4/5/1990', '25/4/1990']).order, 'DMY');
  assert.equal(findOrder(['4/5/1990', '4/25/1990']).order, 'MDY');
  assert.equal(findOrder(['4/5/1990', '6/7/1990']).order, 'ASK');
  assert.equal(findOrder(['4/5/1990', '4/25/1990', '25/4/1990']).order, 'ASK');
  assert.equal(findOrder(['5/5/1990']), null);
});

test('an age is the first of January of a year', () => {
  const year = new Date(Date.now() + 5.75 * 3600_000).getUTCFullYear();
  assert.equal(cell('age', '35'), `${year - 35}-01-01`);
  assert.equal(cell('age', '35 yrs'), `${year - 35}-01-01`);
  assert.equal(cell('age', '३५ वर्ष'), `${year - 35}-01-01`);
  refused('age', '350', /not an age/);
  refused('age', 'adult', /not an age/);
});

test('an expiry date as on the pack, and a Nepali one that would never expire', () => {
  const expiry = { type: 'day', monthIsEnough: true };
  assert.equal(readCell(expiry, '05/27', {}), '2027-05-31');
  assert.equal(readCell(expiry, '2-28', {}), '2028-02-29');
  assert.throws(() => readCell(expiry, '27/05', {}), /not a real date/);
  assert.throws(() => readCell({ type: 'day' }, '05/90', {}), /two digits/);
  for (const text of ['2084-01-31', '2084/03']) assert.throws(() => readCell(expiry, text, {}), /Nepali date/);
});

test('a line with a million columns is refused', () => {
  assert.throws(() => read(`Name,Price,${'a,'.repeat(1_000_000)}`), /At most 500/);
  assert.equal(read(`Name,Price${','.repeat(16_000)}\nA,1${','.repeat(16_000)}`).records.length, 1, 'empty ones don\u2019t count');
});
