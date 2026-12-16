import './env.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { patientPhotos } from '../src/lib/documentFile.js';
import prisma from '../src/lib/prisma.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const form = (bytes) => {
  const body = new FormData();
  body.append('file', new Blob([bytes]), 'photo.png');
  return body;
};

test("a patient's photo is kept once, and only seen by who may open the record", async () => {
  const { admin } = await newHospital();
  const [{ me: desk }, { me: lab }, doctor] = [await newStaff(admin, 'RECEPTIONIST'), await newStaff(admin, 'LAB_TECHNICIAN'), await newDoctor(admin)];
  const patient = await newPatient(desk);
  const address = `/hospital/records/${patient.id}/photo`;
  const keyOf = async () => (await prisma.patient.findUnique({ where: { id: patient.id }, select: { photoKey: true } })).photoKey;

  assert.equal((await desk.get(address)).status, 404);
  assert.equal((await desk.put(address, new FormData())).status, 400);
  assert.equal((await desk.put(address, form('%PDF-1.7 a paper'))).status, 400);
  assert.equal((await desk.put(address, form(Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])))).status, 400);
  assert.equal(await keyOf(), null);

  const first = await desk.put(address, form(PNG));
  assert.equal(first.status, 200);
  assert.ok(first.record.patient.photoAt);
  await assert.rejects(desk.get(address), SyntaxError); // a picture, not an answer in JSON
  assert.equal((await lab.get(address)).status, 403);
  assert.equal((await doctor.me.get(address)).status, 404, 'not one of their patients');
  assert.equal((await doctor.me.put(address, form(PNG))).status, 404);

  const oldFile = patientPhotos.pathOf(await keyOf());
  await fs.access(oldFile);
  await Promise.all([desk.put(address, form(PNG)), desk.put(address, form(PNG))]);
  await assert.rejects(fs.access(oldFile), 'the one before is thrown away');
  const lastFile = patientPhotos.pathOf(await keyOf());
  await fs.access(lastFile);

  assert.equal((await desk.delete(address)).record.patient.photoAt, null);
  await assert.rejects(fs.access(lastFile));
  assert.equal((await desk.get(address)).status, 404);
});
