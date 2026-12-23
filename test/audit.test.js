import './env.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import app from '../src/app.js';
import prisma from '../src/lib/prisma.js';
import { newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** However an address is typed, what was done stands in the audit log, and the guards hold. */

let admin;
let hospitalId;
let nurse;
let desk;
let server;

before(async () => {
  await startApp();
  ({ admin, hospitalId } = await newHospital());
  nurse = await newStaff(admin, 'NURSE');
  desk = await newStaff(admin, 'RECEPTIONIST');
  server = app.listen(0);
});
after(async () => {
  server.close();
  await stopApp();
});

/** As it is typed, without the tidying of fetch(). */
const send = (who, method, path) =>
  new Promise((resolve, reject) => {
    http.request({ port: server.address().port, method, path, headers: { Cookie: who.me.cookie } }, (answer) => answer.resume().on('end', () => resolve(answer.statusCode))).on('error', reject).end();
  });
const logOf = (patientId) => prisma.auditEntry.findMany({ where: { hospitalId, patientId, userId: desk.id }, select: { kind: true, text: true, address: true } });

test('a record is written into the log however its address is typed', async () => {
  for (const address of ['/api/hospital/RECORDS/:id', '/API/Hospital/Records/:id/', '/api/hospital/records/:id/TIMELINE', '/api/hospital/records/%3:id', 'http://x/api/hospital/records/:id']) {
    const { id } = await newPatient(desk.me);
    const path = address.replace('%3:id', [...String(id)].map((digit) => `%3${digit}`).join('')).replace(':id', id);
    assert.equal(await send(desk, 'GET', path), 200, path);
    const opened = (await logOf(id)).filter((entry) => entry.kind === 'OPENED');
    assert.deepEqual(opened.map((entry) => entry.text), ['Opened the record'], path);
    assert.ok(!/api/i.test(opened[0].address));
  }
  const { id } = await newPatient(desk.me);
  for (const path of [`/api/hospital//records/${id}`, `//api/hospital/records/${id}`, `/api/hospital/%72ecords/${id}`, `/api/hospital/x/../records/${id}`, `/api/hospital/records/${id};x`, `/api/hospital/records//${id}`, `/api//hospital/records/${id}`, `/api/hospital/records/${id}//timeline`, `/api/hospital/records/${id}/timeline//`]) {
    assert.equal(await send(desk, 'GET', path), 404, path);
  }
  assert.deepEqual((await logOf(id)).filter((entry) => entry.kind === 'OPENED'), []);
});

test('HEAD is reading: logged as opening a record, and not at all where reading is not', async () => {
  const { id } = await newPatient(desk.me);
  assert.equal(await send(desk, 'HEAD', `/api/hospital/records/${id}`), 200);
  assert.deepEqual((await logOf(id)).filter((entry) => entry.kind === 'OPENED').map((entry) => entry.text), ['Opened the record']);
  const before = await prisma.auditEntry.count({ where: { hospitalId } });
  assert.equal(await send(desk, 'HEAD', '/api/hospital/patients'), 200);
  assert.equal(await prisma.auditEntry.count({ where: { hospitalId } }), before);
});

test('what is kept out of the log stays out, and the clock and the permissions hold, in capitals too', async () => {
  await nurse.me.post('/hospital/INCIDENTS/unnamed', { kind: 'FALL', what: 'x', happenedAt: new Date().toISOString() });
  assert.equal(await prisma.auditEntry.count({ where: { hospitalId, userId: nurse.id, address: { contains: 'unnamed', mode: 'insensitive' } } }), 0);
  assert.equal((await nurse.me.get('/hospital/AUDIT/')).status, 403);
  assert.equal((await nurse.me.get('/hospital/Patients')).status, 403);
  await nurse.me.post('/hospital/hr/me/clock', { isHere: false });
  for (const path of ['/hospital/TASKS', '/hospital/Tasks/', '/hospital/hr/ME/../people', '/hospital/Appointments/walk-in']) assert.ok([404, 428].includes((await nurse.me.post(path, {})).status), path);
});
