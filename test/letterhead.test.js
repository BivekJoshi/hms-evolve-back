import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const form = (bytes, name = 'logo.png') => {
  const body = new FormData();
  body.append('file', new Blob([bytes]), name);
  return body;
};

test('the admin sets the phone number and a line, and it is on what gets printed', async () => {
  const { admin, hospitalId } = await newHospital();
  await prisma.hospitalKyb.update({ where: { hospitalId }, data: { street: 'Ring Road', city: 'Butwal', panVat: '600123456' } });
  const saved = await admin.put('/hospital/letterhead', { phone: ' 071-540000 ', line: 'Reg. no. 123/080' });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.letterhead, { name: saved.letterhead.name, phone: '071-540000', address: 'Ring Road, Butwal', panVat: '600123456', line: 'Reg. no. 123/080', logoAt: null });
  assert.equal((await admin.put('/hospital/letterhead', { line: 'x'.repeat(256) })).status, 400);

  const patient = await newPatient(admin);
  const { deposit } = await admin.get(`/hospital/deposits/${patient.id}`);
  assert.deepEqual(deposit.hospital, saved.letterhead);

  const nurse = await newStaff(admin, 'NURSE');
  assert.equal((await nurse.me.get('/hospital/letterhead')).status, 403);
  assert.equal((await nurse.me.put('/hospital/letterhead', { line: 'Mine' })).status, 403);
});

test('a logo is a small picture, seen by everyone who works here', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  assert.equal((await admin.get('/hospital/logo')).status, 404);
  assert.equal((await admin.put('/hospital/letterhead/logo', form('%PDF-1.7 a paper'))).status, 400);
  assert.equal((await admin.put('/hospital/letterhead/logo', form('<svg onload="alert(1)"/>'))).status, 400);
  assert.equal((await admin.put('/hospital/letterhead/logo', form(Buffer.concat([PNG, Buffer.alloc(1024 * 1024)])))).status, 400);
  assert.equal((await nurse.me.put('/hospital/letterhead/logo', form(PNG))).status, 403);

  const { status, letterhead } = await admin.put('/hospital/letterhead/logo', form(PNG));
  assert.equal(status, 200);
  assert.ok(letterhead.logoAt);
  assert.equal((await nurse.me.get('/auth/check-auth')).hospital.logoAt, letterhead.logoAt);
  await assert.rejects(nurse.me.get('/hospital/logo'), SyntaxError); // a picture, not an answer in JSON

  const { letterhead: without } = await admin.delete('/hospital/letterhead/logo');
  assert.equal(without.logoAt, null);
  assert.equal((await nurse.me.get('/hospital/logo')).status, 404);
});
