import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { LISTS } from '../src/config/listColumns.js';
import prisma from '../src/lib/prisma.js';
import { cleanCell, splitRecords } from '../src/utils/csvFile.js';
import { localDay } from '../src/utils/localTime.js';
import { newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** Lists from a file and as a file (listImport.service.js). The reader itself is csvFile.test.js. */

let keys = 0;
const key = () => `bring-${++keys}`;
const form = (text, values = {}) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(values)) body.append(name, typeof value === 'object' ? JSON.stringify(value) : value);
  body.append('file', new Blob([text]), 'our list.csv');
  return body;
};
const check = async (me, list, text, answers = {}) => {
  const answer = await me.post(`/hospital/lists/${list}/check`, form(text, { answers }));
  return answer.result ?? answer;
};
const bring = (me, list, text, { answers = {}, ...values } = {}) => me.post(`/hospital/lists/${list}`, form(text, { requestKey: key(), answers, ...values }));
const good = async (answer) => {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
};
/** A file is no JSON, so it is not fetched with the browser of helpers.js. */
let base;
const getFile = async (me, path) => {
  const response = await fetch(`${base}/api/hospital/lists/${path}`, { headers: { Cookie: me.cookie } });
  return { status: response.status, type: response.headers.get('content-type'), name: response.headers.get('content-disposition'), text: Buffer.from(await response.arrayBuffer()).toString('utf8') };
};
const cellsOf = (text) => splitRecords(text.replace('\uFEFF', ''), ',').map((record) => record.cells.map(cleanCell));
const messagesOf = (result) => result.problems.map(({ line, column, message }) => `${line} ${column}: ${message}`);

const { listen } = (await import('node:http')).Server.prototype;
let admin;
let hospitalId;
let adminId;

before(async () => {
  // The address of the app under test: helpers.js keeps it to itself.
  const servers = [];
  const { Server } = await import('node:http');
  Server.prototype.listen = function (...args) {
    servers.push(this);
    return listen.apply(this, args);
  };
  await startApp();
  Server.prototype.listen = listen;
  base = `http://localhost:${servers[0].address().port}`;
  ({ admin, hospitalId, adminId } = await newHospital());
});
after(stopApp);

const PEOPLE = `नाम;Sex;Mobile No.;D.O.B.;Address;Citizenship No;Blood Group;Reg. No.;Remarks;;
Sita Thapa;F;9841000001;1990-04-25;"Bharatpur 10,
Chitwan";11-22-33;O +ve;A-1;x;;
राम गुरुङ;पुरुष;+977 9841000002;25/12/1985;;;;A-2;;;
;;;;;;;;;;
Hari Rai;x;12;1990-13-45;;;C+;;;;
Gita Lama;महिला;9.841E+09;;;;;;;;
Nobody;;;;;;;;;;
EXAMPLE Sita Thapa;Female;9800000001;1990-04-25;;;;;;;
`;

test('patients: what is right, what is wrong and where, and then only what is right', async () => {
  const result = await check(admin, 'patients', PEOPLE);
  assert.deepEqual([result.lines, result.fresh, result.there, result.wrong, result.examples, result.isOpen], [6, 2, 0, 3, 1, false]);
  assert.deepEqual(result.ignored, ['Remarks']);
  assert.deepEqual(messagesOf(result).map((text) => text.slice(0, 36)), [
    '5 Gender: “x” is not known. Write on',
    '5 Date of birth: “1990-13-45” is not',
    '5 Blood group: “C+” is not a blood g',
    '5 Phone: Enter the phone number in d',
    '6 Phone: Excel shortened this number',
    '7 Gender: Gender is missing',
  ]);
  assert.deepEqual(result.questions.map(({ key: name, value }) => [name, value]), [['order.dateOfBirth', 'DMY']]);
  assert.deepEqual(result.preview.columns, ['Name', 'Gender', 'Phone', 'Date of birth', 'Address', 'ID card number', 'Blood group', 'Old number']);
  assert.deepEqual(result.preview.rows[1].cells, ['राम गुरुङ', 'Male', '9841000002', '1985-12-25', '', '', '', 'A-2']);
  assert.equal(await prisma.patient.count({ where: { hospitalId } }), 0, 'a check saves nothing');
  assert.equal(await prisma.listImport.count({ where: { hospitalId } }), 0);

  const refused = await bring(admin, 'patients', PEOPLE);
  assert.deepEqual([refused.status, refused.code], [409, 'WRONG_LINES']);
  assert.equal(await prisma.patient.count({ where: { hospitalId } }), 0);

  const done = await good(bring(admin, 'patients', PEOPLE, { leaveOut: 'true' }));
  assert.deepEqual([done.import.added, done.import.there, done.import.leftOut, done.import.fileName, done.import.title], [2, 0, 3, 'our list.csv', 'Patients']);
  const people = await prisma.patient.findMany({ where: { hospitalId }, orderBy: { patientNo: 'asc' } });
  assert.deepEqual(people.map((person) => [person.patientNo, person.name, person.address, person.bloodGroup, person.oldNumber]), [[1, 'Sita Thapa', 'Bharatpur 10, Chitwan', 'O+', 'A-1'], [2, 'राम गुरुङ', null, null, 'A-2']]);

  // The lines left out: corrected in the file, they come in; the column that says why is not read.
  const [headings, ...left] = cellsOf(done.leftOutFile);
  assert.equal(headings.at(-1), 'Why it was left out');
  assert.equal(left.length, 3);
  assert.match(left[1].at(-1), /^Phone: Excel shortened/);
  const corrected = [headings, ...left.map((cells) => cells.map((value, i) => ({ 1: 'F', 2: `984100001${cells[0].length}`, 3: '', 6: '' })[i] ?? value))].map((cells) => cells.map((value) => `"${value.replaceAll('"', '""')}"`).join(',')).join('\n');
  const again = await check(admin, 'patients', corrected);
  assert.deepEqual([again.fresh, again.wrong, again.ignored], [3, 0, ['Remarks']]);

  // The next one at the desk gets the next number.
  assert.equal((await newPatient(admin)).patientNo, 3);
});

test('patients: nobody is registered twice, by the rules of the desk', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  const other = await newHospital();
  await newPatient(me, { name: 'Maya KC', phone: '9841000000', nationalId: '77', dateOfBirth: '1980-01-01' });
  // The same people in another hospital are nobody's business here.
  await newPatient(other.admin, { name: 'Secret Person', phone: '9841999999', nationalId: '99', dateOfBirth: '1970-01-01', oldNumber: '9' });
  const file = `Name,Gender,Phone,DOB,Citizenship,Old no
maya kc,F,9841000000,,,
Maya  KC,F,,1980-01-01,,
Somebody Else,F,,,77,
Maya KC,F,9841000009,,,
MAYA KC,F,9841000009,1991-01-01,,
Secret Person,F,9841999999,1970-01-01,99,9
Old One,M,,,,55
old one,M,9841000008,,,55
Only Name,M,,,,
Only Name,M,,,,
Only Name,F,,,,
`;
  const result = await check(me, 'patients', file);
  assert.deepEqual([result.fresh, result.there, result.wrong], [5, 6, 0]);
  assert.deepEqual(result.thereLines.map(({ line, message }) => `${line} ${message}`), [
    '2 Registered already as patient 1: same phone number',
    '3 Registered already as patient 1: same name and date of birth',
    '4 Registered already as patient 1: same ID card number',
    '6 The same person as on line 5: same phone number',
    '9 The same person as on line 8: same name and old number',
    '11 The same person as on line 10: same details, all of them',
  ]);
  assert.ok(!JSON.stringify(result.thereLines).includes('Secret'));
  await good(bring(me, 'patients', file));
  const second = await check(me, 'patients', file);
  assert.deepEqual([second.fresh, second.there], [0, 11]);
  const nothing = await bring(me, 'patients', file);
  assert.deepEqual([nothing.status, nothing.code], [409, 'NOTHING_NEW']);
  assert.equal(await prisma.patient.count({ where: { hospitalId: here } }), 6);

  // The desk has the same rule for the old number, and may go on all the same.
  const twice = await me.post('/hospital/patients', { name: 'Old One', gender: 'MALE', oldNumber: '५५' });
  assert.deepEqual([twice.status, twice.code], [409, 'SAME_OLD_NUMBER']);
  await good(me.post('/hospital/patients', { name: 'Old One', gender: 'MALE', oldNumber: '55', anyway: ['SAME_OLD_NUMBER'] }));
  // The search and the list of the desk find it.
  for (const path of ['patients?search=55', 'records?search=55']) assert.equal((await me.get(`/hospital/${path}`)).rows.filter((row) => row.oldNumber === '55').length, 2, path);
});

test('patients: days that can be read two ways, Nepali days and ages are asked about', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  const slashes = 'Name,Gender,DOB\nA A,M,4/5/1990\nB B,F,06/07/1991\n';
  const open = await check(me, 'patients', slashes);
  assert.deepEqual([open.isOpen, open.fresh, open.questions[0].value], [true, undefined, null]);
  assert.equal((await bring(me, 'patients', slashes)).code, 'QUESTION');
  assert.equal((await check(me, 'patients', slashes, { 'order.dateOfBirth': 'MDY' })).preview.rows[0].cells[2], '1990-04-05');
  assert.equal((await check(me, 'patients', slashes, { 'order.dateOfBirth': 'DMY' })).preview.rows[0].cells[2], '1990-05-04');

  // Nepali years under an English heading would otherwise turn a man of 2010 BS into a child.
  const nepali = 'Name,Gender,Date of birth\nA A,M,2047-04-05\nB B,F,2010-01-01\nC C,F,2050-01-32\n';
  const asked = await check(me, 'patients', nepali);
  assert.deepEqual([asked.isOpen, asked.questions[0].key], [true, 'calendar']);
  const answered = await check(me, 'patients', nepali, { calendar: 'BS' });
  assert.deepEqual(answered.preview.rows.map((row) => row.cells[2]), ['1990-07-20', '1953-04-13']);
  assert.match(answered.problems[0].message, /not a day of the Nepali calendar/);
  assert.match((await check(me, 'patients', nepali, { calendar: 'AD' })).problems[0].message, /still to come/);

  const both = await check(me, 'patients', 'Name,Gender,DOB,DOB (BS)\nA A,M,1990-07-20,2047-04-05\nB B,M,1990-07-21,2047-04-05\n');
  assert.deepEqual(messagesOf(both), ['3 Date of birth (BS): The two dates of birth are not the same day: this one is 1990-07-20 in the English calendar']);

  const year = Number(localDay().slice(0, 4));
  const ages = `Name,Gender,Age,DOB\nA A,M,35,\nA A,M,35,\nA A,F,35,\nB B,F,old,1990-01-01\nC C,F,old,\n`;
  const without = await check(me, 'patients', ages);
  assert.deepEqual([without.questions[0].key, without.questions[0].value, without.fresh, without.wrong], ['age', 'NO', 4, 0]);
  assert.ok(!without.preview.rows[0].cells.includes(`${year - 35}-01-01`));
  const agreed = await check(me, 'patients', ages, { age: 'YES' });
  assert.equal(agreed.preview.rows[0].cells[2], `${year - 35}-01-01`);
  assert.deepEqual([agreed.fresh, agreed.there], [2, 1], 'an age says little: only the very same line is the same person');
  assert.deepEqual(messagesOf(agreed).map((text) => text.slice(0, 6)), ['5 Age:', '6 Age:']);
  await good(bring(me, 'patients', ages, { answers: { age: 'YES' }, leaveOut: 'true' }));
  assert.equal(await prisma.patient.count({ where: { hospitalId: here, dateOfBirth: new Date(`${year - 35}-01-01`) } }), 2);
});

const trialBalance = async (me) => {
  const { report } = await good(me.get('/hospital/accounts/trial-balance'));
  return report;
};

test('medicines: several batches of one, stock value, ledger and register', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  await good(me.post('/hospital/pharmacy/medicines', { name: 'Old', strength: '', form: 'SYRUP', price: 5 }));
  await good(me.post('/hospital/pharmacy/medicines', { name: 'Off', strength: '', form: 'SYRUP', price: 5 }));
  const off = await prisma.medicine.findFirst({ where: { hospitalId: here, name: 'Off' } });
  await good(me.patch(`/hospital/pharmacy/medicines/${off.id}`, { isActive: false }));
  const file = `Medicine,Strength,Form,MRP,Price printed,Who may buy it,Batch,Expiry,Qty,Cost
Amoxicillin,500 mg,Cap,"1,012.50",Yes,,B1,May-35,1000,0.125
amoxicillin,500 MG,capsule,,,,B2,2035-06-30,3,3.3333
Amoxicillin,500 mg,Capsule,9,,,B3,2035-06-30,3,1
Amoxicillin,500 mg,Capsule,,,,B1,31/05/2035,5,1
Morphine,10 mg,Inj,50,No,Controlled,M1,2035-01-31,10,20
Morphine,10 mg,Inj,50,No,Controlled,M2,2035-02-28,5,20
Paracetamol,,Tab,2,,OTC,,,,
Paracetamol,,Tab,2,,OTC,,,,
Expired,,Tab,2,,,X,2020-01-01,5,1
NoBatch,,Tab,2,,,,,5,1
Half,,Tab,2,,,H,2035-01-01,2.5,1
Old,,Syrup,7,,,N1,2035-01-01,4,2
Off,,Syrup,7,,,N1,2035-01-01,4,2
Zero,,Drops,3,,,Z,2035-01-01,0,1
`;
  const result = await check(me, 'medicines', file);
  assert.deepEqual(messagesOf(result), [
    '4 Price: Price is not the same as on line 2, which is about the same thing',
    '5 Batch number: This batch is on line 2 as well. Write it once, with the whole quantity.',
    '10 Expiry date: This batch has already expired',
    '11 Batch number: Batch number is missing. A batch needs it.',
    '11 Expiry date: Expiry date is missing. A batch needs it.',
    '12 Quantity: Quantity must be a whole number',
    '14 Name: This is on the list, but turned off. Turn it on first.',
  ]);
  assert.deepEqual(result.thereLines, [{ line: 9, message: 'The same as line 8' }]);
  assert.deepEqual(result.makes, [{ count: 4, label: 'medicines' }, { count: 5, label: 'batches of stock', worth: 125 + 10 + 300 + 8 }]);

  await good(bring(me, 'medicines', file, { leaveOut: 'true' }));
  const old = await prisma.medicine.findFirst({ where: { hospitalId: here, name: 'Old' }, include: { batches: true } });
  assert.deepEqual([Number(old.price), old.batches.length], [5, 1], 'a new batch of what is there comes in; its price stays');
  const amoxicillin = await prisma.medicine.findFirst({ where: { hospitalId: here, name: 'Amoxicillin' }, include: { batches: { orderBy: { batchNo: 'asc' }, include: { movements: true } } } });
  assert.deepEqual([Number(amoxicillin.price), amoxicillin.pricePrinted, amoxicillin.saleRule], [1012.5, true, 'PRESCRIPTION']);
  assert.deepEqual(amoxicillin.batches.map((batch) => [batch.batchNo, batch.expiresOn.toISOString().slice(0, 10), batch.quantity, Number(batch.value), batch.movements.map((row) => [row.change, row.quantity, row.balance, Number(row.value)])]), [
    ['B1', '2035-05-31', 1000, 125, [['RECEIVED', 1000, 1000, 125]]],
    ['B2', '2035-06-30', 3, 10, [['RECEIVED', 3, 3, 10]]],
  ]);
  const register = await prisma.controlledEntry.findMany({ where: { hospitalId: here }, orderBy: { id: 'asc' }, include: { movement: { include: { batch: true } } } });
  assert.deepEqual(register.map((entry) => [entry.movement.batch.batchNo, entry.balance]), [['M1', 10], ['M2', 15]]);

  // In the books: medicines against opening balances, and both sides the same.
  const [worth] = await prisma.$queryRaw`SELECT sum(value)::float AS sum FROM stock_batches WHERE hospital_id = ${here}`;
  assert.equal(worth.sum, 443);
  const text = JSON.stringify(await trialBalance(me));
  assert.ok(text.includes('443'), text.slice(0, 600));

  // A sale and an addition by hand work with it as with any other.
  await good(me.post('/hospital/pharmacy/stock/receive', { medicineId: amoxicillin.id, batchNo: 'B1', expiresOn: '2035-05-31', quantity: 1, requestKey: key() }));
  // Line 4 is another batch of a medicine that is there now: its price is no longer looked at.
  assert.deepEqual((await check(me, 'medicines', file)).preview.rows.map((row) => row.line), [4]);
});

test('prices, examinations and suppliers', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  await good(me.post('/hospital/services', { name: 'Dressing', price: 100 }));
  const prices = await check(me, 'services', 'Service\tRate (NPR)\ndressing\t500\nECG\t"1,500"\necg\t1500\nECG\t1600\nPlaster\t-5\nCast\t\n');
  assert.deepEqual([prices.fresh, prices.there, prices.wrong], [1, 2, 3]);
  assert.deepEqual(messagesOf(prices), ['5 Name: This name is on line 3 as well, with other details. Keep one of the two.', "6 Price: Price can't be negative", '7 Price: Price is missing']);
  await good(bring(me, 'services', 'Name,Price\ndressing,500\nECG,1500'));
  assert.deepEqual((await prisma.service.findMany({ where: { hospitalId: here }, orderBy: { id: 'asc' } })).map((row) => [row.name, Number(row.price)]), [['Dressing', 100], ['ECG', 1500]], 'a price that is there is never changed');

  await good(bring(me, 'imaging-studies', 'Examination,Modality,Price,Preparation\nChest,XR,600,\nAbdomen,USG,1500,Nothing to eat\n'));
  assert.deepEqual((await me.get('/hospital/imaging/studies')).rows.map((row) => [row.name, row.kind, row.price, row.preparation]), [['Abdomen', 'ULTRASOUND', 1500, 'Nothing to eat'], ['Chest', 'XRAY', 600, null]]);

  const suppliers = await check(me, 'suppliers', 'Party Name,PAN,Email,Phone\nHimal,300000001,OFFICE@himal.test,01-4412345\nBad,3E+08,not an address,\n');
  assert.deepEqual(messagesOf(suppliers).map((text) => text.slice(0, 26)), ['3 Email: Enter a valid ema', '3 PAN or VAT number: Excel'].sort((a, b) => messagesOf(suppliers).findIndex((text) => text.startsWith(a)) - messagesOf(suppliers).findIndex((text) => text.startsWith(b))));
  await good(bring(me, 'suppliers', 'Party Name,PAN,Email\nHimal,300000001,OFFICE@himal.test\n'));
  assert.deepEqual((await me.get('/hospital/purchasing/suppliers')).rows.map((row) => [row.name, row.panVat, row.email, row.owed]), [['Himal', '300000001', 'office@himal.test', 0]]);
});

test('laboratory tests: a line for each part, wherever it stands', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  const file = `Test,Sample,Price,Part,Unit,Usual answer,Men from,Men to,Critical below,Critical above
CBC,Blood,400,Haemoglobin,g/dL,,1,2,,
Urine,Urine,100,Colour,,Yellow,,,,
cbc,,,Platelets,/uL,,"1,000","2,000",10,5
CBC,Serum,400,WBC,/uL,,1,2,,
Sugar,Blood,80,Sugar,mg/dL,,9,7,,
Urine,Urine,100,Sugar,,Nil,,,,
,Blood,1,Lost,,,,,,
`;
  const result = await check(me, 'lab-tests', file);
  assert.deepEqual([result.fresh, result.wrong], [2, 5]);
  assert.deepEqual(messagesOf(result), [
    '2 Test: Left out together with line 4, which is wrong: a test comes in with all its parts',
    '4 Critical below: The critical limits of Platelets are the wrong way round',
    '5 Test: Left out together with line 4, which is wrong: a test comes in with all its parts',
    '6 Men from: The range of Sugar for men is the wrong way round',
    '8 Test: Test is missing',
  ]);
  await good(bring(me, 'lab-tests', file, { leaveOut: 'true' }));
  const [urine] = (await me.get('/hospital/lab/tests')).rows;
  assert.deepEqual([urine.name, urine.price, urine.parts.map((part) => [part.position, part.name, part.isText, part.normalText])], ['Urine', 100, [[1, 'Colour', true, 'Yellow'], [2, 'Sugar', true, 'Nil']]]);
  assert.equal(await prisma.labTest.count({ where: { hospitalId: here } }), 1);
});

test('laboratory tests: under merged cells only the first part has the name, and none comes in alone', async () => {
  const { admin: me } = await newHospital();
  const file = 'Test,Sample,Price,Part\nCBC,Blood,400,Haemoglobin\n,,,WBC\n,,,Platelets\nUrine,Urine,10,Colour\n';
  const result = await check(me, 'lab-tests', file);
  assert.deepEqual([result.fresh, result.wrong, result.preview.rows.map((row) => row.cells[0])], [1, 3, ['Urine']]);
  assert.equal(messagesOf(result)[0], '2 Test: Left out together with line 3, which is wrong: a test comes in with all its parts');
});

test('patients: English days under a heading that is taken for Nepali are asked about', async () => {
  const { admin: me } = await newHospital();
  const file = 'नाम,लिङ्ग,जन्म मिति\nA,M,2019-05-04\nB,F,2021-02-03\n'; // children, not people of sixty
  const open = await check(me, 'patients', file);
  assert.deepEqual([open.isOpen, open.questions.map((question) => question.key)], [true, ['calendar.nepaliBirthday']]);
  const born = async (calendar) => (await check(me, 'patients', file, { 'calendar.nepaliBirthday': calendar })).preview.rows.map((row) => row.cells[2]);
  assert.deepEqual(await born('AD'), ['2019-05-04', '2021-02-03']);
  assert.equal((await born('BS'))[0], '1962-08-20');
});

test('a name typed by hand with two spaces is the same name in a file', async () => {
  const { admin: me } = await newHospital();
  await good(me.post('/hospital/services', { name: 'Chest  X-ray', price: 5 }));
  const { text } = await getFile(me, 'services/file');
  const result = await check(me, 'services', text);
  assert.deepEqual([result.fresh, result.there], [0, 1]);
});

test('the general store, with and without stock', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  const file = 'Item,Unit,Category,Qty,Batch,Expiry,Cost\nGloves,box,Medical,10,G1,2035-01-01,450.5\nGloves,,,5,,,\nSheet,piece,Linen,,,,\nBroom,piece,Cleaning,3,,,100\n';
  const done = await good(bring(me, 'store-items', file));
  assert.equal(done.import.added, 4);
  const { rows } = await me.get('/hospital/store/items');
  assert.deepEqual(rows.map((row) => [row.name, row.unit, row.usable, row.value]), [['Broom', 'piece', 3, 300], ['Gloves', 'box', 15, 4505], ['Sheet', 'piece', 0, 0]]);
  assert.deepEqual([(await check(me, 'store-items', file)).fresh, (await check(me, 'store-items', file)).there], [0, 4]);
  assert.ok(JSON.stringify(await trialBalance(me)).includes('4805'));
  assert.equal(await prisma.storeMovement.count({ where: { hospitalId: here, change: 'RECEIVED' } }), 3);
});

test('what is taken out of one hospital and brought into another is the same list', async () => {
  const from = await newHospital();
  const to = await newHospital();
  const lists = {
    patients: 'Name,Gender,Phone,DOB,Address,ID card,Blood group,Email,Old number\n"Thapa, ""Sita""",F,"014412345, 9841000001",1940-04-25,=1+1,0012,AB-,a@b.test,007\nराम,M,+91 98765 43210,,,,,,-5\n',
    medicines: 'Name,Strength,Form,Price,Price printed,Who may buy it,Warn at,Contains,High-alert,Time-critical,Batch,Expiry,Qty,Cost\nA,1 mg,Tablet,1.25,Yes,Controlled,5,"X, Y",Yes,No,0012,2035-01-31,3,3.3333\nA,1 mg,Tablet,,,,,,,,12-03,2035-02-28,7,\nB,,Other,0,,,,,,Yes,,,,\n',
    services: 'Name,Price\n-ve test,1.5\n',
    'lab-tests': 'Test,Sample,Price,Part,Unit,Answered in words,Usual answer,Critical answers,Men from,Women to,Critical below\nT,Swab,5,P1,g/L,No,,,-2.5,1.0001,0\nT,Swab,5,P2,,Yes,Negative,Positive,,,\nU,Other,5,=P,,Yes,,,,,\n',
    'imaging-studies': 'Examination,Kind,Price,Preparation\nHead,CT,5000,\n',
    suppliers: 'Name,Contact person,Phone,Email,Address,PAN or VAT number\nHimal,Gita,014412345,o@h.test,Teku,012345678\n',
    'store-items': 'Name,Counted in,Category,Lowest amount to keep,Where it lies,Note,Batch,Expiry,Qty,Cost\nGloves,box,Medical,10,B2,@home,G,2035-01-01,3,0.3333\nSheet,piece,Linen,,,,,,2,\n',
  };
  assert.deepEqual(Object.keys(lists).sort(), Object.keys(LISTS).sort());
  for (const [list, text] of Object.entries(lists)) {
    assert.deepEqual(messagesOf(await check(from.admin, list, text)), [], list);
    const first = await good(bring(from.admin, list, text));
    assert.equal(first.import.leftOut, 0, list);
    const file = await getFile(from.admin, `${list}/file`);
    assert.equal(file.status, 200);
    assert.match(file.type, /text\/csv/);
    const [headings, ...rows] = cellsOf(file.text);
    assert.deepEqual(headings, LISTS[list].columns.map((column) => column.label));
    assert.equal(rows.length, first.import.added, list);
    for (const record of splitRecords(file.text.replace('\uFEFF', ''), ',')) for (const cell of record.cells) assert.ok(!/^[=+@\t]|^-(?!\d+(\.\d+)?$)/.test(cell), `${list}: ${cell} would run`);
    const second = await good(bring(to.admin, list, file.text));
    assert.deepEqual([second.import.added, second.import.there, second.import.leftOut], [first.import.added, 0, 0], list);
    assert.equal((await getFile(to.admin, `${list}/file`)).text, file.text, list);
  }
  assert.equal((await prisma.patient.findFirst({ where: { hospitalId: to.hospitalId, name: { startsWith: 'Thapa' } } })).address, '=1+1');
});

test('the patients taken out: no unknown and no joined ones', async () => {
  const { admin: me } = await newHospital();
  const known = await newPatient(me, { name: 'Known', gender: 'MALE' });
  const { visit } = await good(me.post('/hospital/emergency', { unknown: { gender: 'MALE' }, cameBy: 'AMBULANCE', complaint: 'Fell', requestKey: key() }));
  await good(me.post('/hospital/emergency', { unknown: { gender: 'FEMALE' }, cameBy: 'AMBULANCE', complaint: 'Fell', requestKey: key() }));
  await good(me.post(`/hospital/emergency/${visit.id}/identify`, { patientId: known.id, reason: 'His card' }));
  const { text } = await getFile(me, 'patients/file');
  assert.deepEqual(cellsOf(text).slice(1).map(([name]) => name), ['Known']);
  assert.equal((await me.get('/hospital/lists')).lists.find((list) => list.key === 'patients').count, 1);
});

test('the empty file has the headings and two examples that are never brought in', async () => {
  for (const [list, { columns }] of Object.entries(LISTS)) {
    const { text } = await getFile(admin, `${list}/empty/file`);
    const [headings, ...rows] = cellsOf(text);
    assert.deepEqual([headings, rows.length], [columns.map((column) => column.label), 2]);
    assert.equal((await check(admin, list, text)).code, 'NOTHING_IN_IT', list);
    // They would be right if they were somebody: the examples show what the reader takes.
    const result = await check(admin, list, text.replaceAll('EXAMPLE', 'Real'));
    assert.deepEqual([result.fresh, result.wrong], [2, 0], `${list} ${JSON.stringify(result.problems)}`);
  }
});

test('only admins, only at work, and the log says no names', async () => {
  const paths = Object.keys(LISTS).flatMap((list) => [`${list}/file`, `${list}/empty/file`]);
  for (const role of ['DOCTOR', 'NURSE', 'RECEPTIONIST', 'PHARMACIST', 'LAB_TECHNICIAN', 'RADIOGRAPHER', 'ACCOUNTANT', 'STAFF']) {
    const { me } = await newStaff(admin, role);
    for (const path of ['', '/imports']) assert.equal((await me.get(`/hospital/lists${path}`)).status, 403, role);
    for (const path of paths) assert.equal((await getFile(me, path)).status, 403, `${role} ${path}`);
    for (const list of Object.keys(LISTS)) {
      assert.equal((await me.post(`/hospital/lists/${list}/check`, form('Name'))).status, 403);
      assert.equal((await bring(me, list, 'Name')).status, 403);
    }
  }
  const { admin: me, hospitalId: here } = await newHospital();
  await me.post('/hospital/hr/me/clock', { isHere: false });
  assert.equal((await check(me, 'services', 'Name,Price\nX,1')).fresh, 1, 'looking is allowed');
  assert.equal((await bring(me, 'services', 'Name,Price\nX,1')).code, 'NOT_HERE');
  await me.post('/hospital/hr/me/clock', { isHere: true });
  await good(bring(me, 'services', 'Name,Price\nHidden thing,1\nTwo,2'));
  await getFile(me, 'services/file');
  await new Promise((resolve) => setTimeout(resolve, 200)); // a file is written into the log after it left
  const entries = await prisma.auditEntry.findMany({ where: { hospitalId: here, address: { contains: '/lists' } }, orderBy: { id: 'asc' } });
  assert.deepEqual(entries.map((entry) => entry.text), ['Brought in a list from a file: Price list, 2 lines added, 0 left out', 'Took out a list as a file: Price list, 2 lines']);
  assert.ok(!/Hidden|our list/.test(JSON.stringify(entries)));
  const { rows } = await me.get('/hospital/lists/imports');
  assert.deepEqual(rows.map((row) => [row.title, row.fileName, row.added, row.createdBy]), [['Price list', 'our list.csv', 2, 'Asha Rai']]);
});

test('files as they come: rubbish, too long, only headings, no file', async () => {
  const refuse = async (text, code) => assert.equal((await check(admin, 'services', text)).code, code);
  await refuse(Buffer.from('PK\x03\x04'), 'WRONG_FILE');
  await refuse(Buffer.from([0, 1, 2, 3]), 'WRONG_FILE');
  await refuse('Name,Price', 'NOTHING_IN_IT');
  await refuse('Price\n5', 'NO_HEADINGS');
  await refuse(`Name,Price\n${Array.from({ length: 5001 }, (_, i) => `N${i},1`).join('\n')}`, 'TOO_LONG');
  const big = await check(admin, 'services', `Name,Price\n${'x'.repeat(10 * 1024 * 1024)}`);
  assert.deepEqual([big.status, /larger than 5 MB/.test(big.message)], [400, true]);
  assert.equal((await admin.post('/hospital/lists/services', { requestKey: key() })).status, 400);
  assert.equal((await admin.post('/hospital/lists/services/check', form('Name,Price\nA,1', { answers: 'x' }))).status, 400);
  assert.equal((await admin.post('/hospital/lists/staff', form('Name,Price\nA,1'))).status, 404);
  assert.equal((await admin.post('/hospital/lists/services', form('Name,Price\nA,1'))).status, 400, 'without a key it could be saved twice');
});

test('sent twice it is done once, and two at once make no doubles', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  const { admin: second } = await secondAdmin(me);
  const people = (from, to) => `Name,Gender,Phone\n${Array.from({ length: to - from }, (_, i) => `Person ${from + i},F,98410${String(from + i).padStart(5, '0')}`).join('\n')}`;
  const requestKey = key();
  const twice = await Promise.all([1, 2, 3].map(() => bring(me, 'patients', people(0, 200), { requestKey })));
  assert.deepEqual(twice.map((answer) => answer.status).sort(), [200, 200, 201]);
  assert.equal(await prisma.patient.count({ where: { hospitalId: here } }), 200);
  assert.equal(await prisma.listImport.count({ where: { hospitalId: here } }), 1);

  // Overlapping files, while the desk registers people who are in one of them.
  const at = await Promise.all([
    bring(me, 'patients', people(200, 500)), bring(second, 'patients', people(300, 600)),
    ...Array.from({ length: 8 }, (_, i) => me.post('/hospital/patients', { name: `Person ${590 + i}`, gender: 'FEMALE', phone: `98410${String(590 + i).padStart(5, '0')}` })),
  ]);
  for (const answer of at) assert.ok([200, 201, 409].includes(answer.status), `${answer.status} ${answer.message}`);
  const all = await prisma.patient.findMany({ where: { hospitalId: here }, orderBy: { patientNo: 'asc' } });
  assert.equal(all.length, 600);
  assert.equal(new Set(all.map((person) => person.phone)).size, 600);
  assert.deepEqual(all.map((person) => person.patientNo), all.map((_, i) => i + 1), 'numbers without a gap');

  const stock = `Name,Form,Price,Batch,Expiry,Qty,Cost\n${Array.from({ length: 100 }, (_, i) => `M${i},Tab,1,B,2035-01-01,10,1`).join('\n')}`;
  const things = `Name,Unit,Category,Qty,Cost\n${Array.from({ length: 100 }, (_, i) => `T${i},box,Other,10,1`).join('\n')}`;
  await good(me.post('/hospital/store/items', { name: 'T1', unit: 'box', category: 'OTHER' }));
  await Promise.all([bring(me, 'medicines', stock), bring(second, 'medicines', stock), bring(me, 'store-items', things), bring(second, 'store-items', things)]);
  for (const table of ['stock_batches', 'store_batches']) {
    const [{ sum }] = await prisma.$queryRawUnsafe(`SELECT sum(quantity)::int AS sum FROM ${table} WHERE hospital_id = ${here}`);
    assert.equal(sum, 1000, table);
  }
});

test('stock from a file while the pharmacy takes in and sells the same medicines', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  const { me: pharmacist } = await newStaff(me, 'PHARMACIST');
  const { me: desk } = await newStaff(me, 'RECEPTIONIST');
  const file = (batch) => `Name,Form,Price,Who may buy it,Batch,Expiry,Qty,Cost\n${Array.from({ length: 60 }, (_, i) => `C${i},Tab,1,${i % 2 ? 'Controlled' : 'Anyone'},${batch},2035-01-01,10,1`).join('\n')}`;
  await good(bring(me, 'medicines', file('B0')));
  const medicines = await prisma.medicine.findMany({ where: { hospitalId: here }, orderBy: { id: 'desc' } });
  const free = medicines.filter((medicine) => medicine.saleRule === 'ANYONE');
  const patient = await newPatient(desk);
  const answers = await Promise.all([
    bring(me, 'medicines', file('B1')),
    ...medicines.slice(0, 12).map(({ id }) => pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: id, batchNo: 'B1', expiresOn: '2035-01-01', quantity: 1, requestKey: key() })),
    ...free.slice(0, 12).map(({ id }) => pharmacist.post('/hospital/pharmacy/dispense', { patientId: patient.id, lines: [{ medicineId: id, quantity: 2 }], allergiesAsked: true, payment: { expectedTotal: 2, method: 'CASH', requestKey: key() }, requestKey: key() })),
  ]);
  assert.deepEqual(answers.filter((answer) => answer.status >= 300 && answer.status !== 409).map((answer) => `${answer.status} ${answer.message}`), []);
  assert.ok(answers.slice(13).some((answer) => answer.status < 300), 'some were sold');
  const wrong = await prisma.$queryRaw`SELECT b.id FROM stock_batches b JOIN stock_movements m ON m.batch_id = b.id WHERE b.hospital_id = ${here} GROUP BY b.id HAVING sum(m.quantity) <> b.quantity OR sum(m.value) <> b.value`;
  assert.deepEqual(wrong, [], 'every batch is the sum of what happened to it');
  for (const { id } of medicines.filter((medicine) => medicine.saleRule === 'CONTROLLED')) {
    const { _sum } = await prisma.stockBatch.aggregate({ where: { medicineId: id }, _sum: { quantity: true } });
    const last = await prisma.controlledEntry.findFirst({ where: { movement: { batch: { medicineId: id } } }, orderBy: { id: 'desc' } });
    assert.equal(last.balance, _sum.quantity, 'the register says what is there');
  }
});

/** Another admin of the same hospital. */
async function secondAdmin(me) {
  const { me: other } = await newStaff(me, 'ADMIN');
  return { admin: other };
}

test('a file that fails at its end leaves nothing behind', async () => {
  const { admin: me, hospitalId: here } = await newHospital();
  // The database refuses the last one: more than it can hold, which no reader knows of.
  await prisma.$executeRawUnsafe(`CREATE FUNCTION refuse_last() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name = 'Last' THEN RAISE EXCEPTION 'no'; END IF; RETURN NEW; END $$`);
  await prisma.$executeRawUnsafe('CREATE TRIGGER refuse_last BEFORE INSERT ON patients FOR EACH ROW EXECUTE FUNCTION refuse_last()');
  try {
    const text = `Name,Gender,Phone\n${Array.from({ length: 1500 }, (_, i) => `P${i},M,`).join('\n')}\nLast,M,`;
    assert.equal((await bring(me, 'patients', text)).status, 500);
    assert.equal(await prisma.patient.count({ where: { hospitalId: here } }), 0);
    assert.equal(await prisma.listImport.count({ where: { hospitalId: here } }), 0);
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER refuse_last ON patients');
    await prisma.$executeRawUnsafe('DROP FUNCTION refuse_last()');
  }
  assert.equal((await newPatient(me)).patientNo, 1);
});

test('5,000 lines, while the desk goes on', async (t) => {
  const { admin: me, hospitalId: here } = await newHospital();
  const people = `Name,Gender,Phone,DOB,Address,Old number\n${Array.from({ length: 5000 }, (_, i) => `Person ${i},F,98${String(10000000 + i)},19${50 + (i % 50)}-04-05,"Ward ${i}, Kathmandu",${i}`).join('\n')}`;
  const time = async (work) => {
    const from = performance.now();
    const result = await work();
    return [Math.round(performance.now() - from), result];
  };
  const [checked, result] = await time(() => check(me, 'patients', people));
  assert.equal(result.fresh, 5000);
  let isRunning = true;
  const waits = [];
  const desk = (async () => {
    for (let i = 0; isRunning; i += 1) waits.push((await time(() => good(me.post('/hospital/patients', { name: `Desk ${i}`, gender: 'MALE' }))))[0]);
  })();
  const [saved] = await time(() => good(bring(me, 'patients', people)));
  isRunning = false;
  await desk;
  const medicines = `Name,Form,Price,Who may buy it,Batch,Expiry,Qty,Cost\n${Array.from({ length: 5000 }, (_, i) => `Medicine ${i % 2500},Tab,1.5,${i % 2500 < 500 ? 'Controlled' : 'Anyone'},B${i},2035-01-01,10,1.25`).join('\n')}`;
  const [stocked] = await time(() => good(bring(me, 'medicines', medicines)));
  t.diagnostic(`5,000 patients: checked in ${checked} ms, saved in ${saved} ms; the desk waited ${Math.max(...waits)} ms at most, ${waits.length} registered meanwhile. 5,000 batches of 2,500 medicines: ${stocked} ms`);
  assert.equal(await prisma.patient.count({ where: { hospitalId: here } }), 5000 + waits.length);
  assert.equal(await prisma.stockBatch.count({ where: { hospitalId: here } }), 5000);
  assert.ok(saved < 30_000 && stocked < 60_000 && Math.max(...waits) < 15_000, 'generous, for a busy computer');
});

test('what was brought in is never changed', async () => {
  assert.ok(adminId);
  await assert.rejects(prisma.listImport.deleteMany({ where: { hospitalId } }), /cannot be changed|can.t be/i);
});
