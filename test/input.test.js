import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { sendPrivateFile } from '../src/lib/documentFile.js';
import { browser, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

test('characters nobody sees are left out, and the rest is saved', async () => {
  const { admin } = await newHospital();
  const { status, department } = await admin.post('/hospital/departments', { name: 'Medi\0cine\ud800' });
  assert.deepEqual([status, department.name], [201, 'Medicine�']);

  // In an address there is no reason for one
  assert.equal((await admin.get('/hospital/patients?search=ra%00m')).status, 404);
  assert.equal((await browser().get('/sites/a%00b')).status, 404);
});

test('a file keeps its name in Nepali, also when somebody saves it', async () => {
  const { admin } = await newHospital();
  const form = new FormData();
  form.append('type', 'REG\0ISTRATION');
  form.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'दर्ता (नयाँ).pdf');
  const { status, document } = await admin.post('/hospital/kyb/documents', form);
  assert.deepEqual([status, document.type, document.fileName], [201, 'REGISTRATION', 'दर्ता (नयाँ).pdf']);

  const headersOf = (fileName) => sendPrivateFile({ sendFile: (path, options) => options.headers }, '/x', { mimeType: 'application/pdf', fileName })['Content-Disposition'];
  assert.equal(headersOf('Report 1.pdf'), `inline; filename="Report 1.pdf"; filename*=UTF-8''Report%201.pdf`);
  assert.equal(headersOf('छ (1).pdf'), `inline; filename="_ _1_.pdf"; filename*=UTF-8''%E0%A4%9B%20%281%29.pdf`);
});

test('nothing at all, or a year that can only be a slip of the keys, gets a clear answer', async () => {
  const { admin } = await newHospital();
  for (const path of ['/accounts/entries', '/accounts/cash-counts', '/accounts/closings', '/departments']) {
    const { status, message } = await admin.post(`/hospital${path}`);
    assert.equal(status, 400, path);
    assert.ok(message);
  }
  for (const day of ['9999-12-31', '0026-12-17']) {
    assert.equal((await admin.get(`/hospital/hr/roster?from=${day}`)).status, 200, 'this week instead');
    assert.equal((await admin.get(`/hospital/appointments?day=${day}`)).status < 500, true);
    assert.equal((await admin.post('/hospital/patients', { name: 'Ram', gender: 'MALE', dateOfBirth: day })).status, 400);
  }

  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const booking = { patientId: (await newPatient(desk)).id, doctorId: (await newDoctor(admin)).id };
  for (const startsAt of ['+275760-09-13T00:00:00Z', '-000001-01-01T00:00:00Z', '0026-12-17T10:00:00Z']) {
    const { status, message } = await desk.post('/hospital/appointments', { ...booking, startsAt });
    assert.deepEqual([status, message], [400, 'The appointment time must be a date and time'], startsAt);
  }
});

test('the same thing sent twice at once is refused in words, not in the names of columns', async () => {
  const { admin } = await newHospital();
  const medicine = { name: 'Amoxicillin', strength: '500 mg', form: 'CAPSULE', price: 5, saleRule: 'PRESCRIPTION' };
  const { me: pharmacist } = await newStaff(admin, 'PHARMACIST');
  for (const [who, path, body] of [
    [admin, '/hospital/departments', { name: 'Medicine' }],
    [pharmacist, '/hospital/pharmacy/medicines', medicine],
  ]) {
    const answers = await Promise.all([1, 2, 3, 4].map(() => who.post(path, body)));
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, 409, 409, 409], path);
    for (const { status, message } of answers) if (status === 409) assert.doesNotMatch(message, /_/, path);
  }
});
