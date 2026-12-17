import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

test('notes are only for the one who wrote them, and leave no trace in the audit log', async () => {
  const { admin, hospitalId } = await newHospital();
  const [{ me: nurse }, { me: other }] = [await newStaff(admin, 'NURSE'), await newStaff(admin, 'NURSE')];
  const before = await prisma.auditEntry.count({ where: { hospitalId } });
  assert.equal((await nurse.post('/hospital/hr/me/notes', { text: '  ' })).status, 400);
  await nurse.post('/hospital/hr/me/notes', { text: 'Ask about the Saturday shift' });
  const { status, work } = await nurse.post('/hospital/hr/me/notes', { text: 'Store room code is with Sita', isPinned: true });
  assert.equal(status, 201);
  assert.deepEqual(work.notes.map(({ text, isPinned }) => [text, isPinned]), [['Store room code is with Sita', true], ['Ask about the Saturday shift', false]]);

  const [pinned, plain] = work.notes;
  for (const who of [other, admin]) {
    assert.deepEqual((await who.get('/hospital/hr/me')).work.notes, []);
    assert.equal((await who.put(`/hospital/hr/me/notes/${pinned.id}`, { text: 'Mine' })).status, 404);
    assert.equal((await who.delete(`/hospital/hr/me/notes/${pinned.id}`)).status, 404);
  }
  assert.deepEqual((await nurse.put(`/hospital/hr/me/notes/${plain.id}`, { text: 'Asked', isPinned: true })).work.notes.map((note) => note.text), ['Asked', 'Store room code is with Sita']);
  assert.deepEqual((await nurse.delete(`/hospital/hr/me/notes/${plain.id}`)).work.notes.map((note) => note.id), [pinned.id]);
  assert.equal(await prisma.auditEntry.count({ where: { hospitalId } }), before);
});

test("a patient's doctors elsewhere are for nurses and doctors, not for the front desk", async () => {
  const { admin } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const doctor = await newDoctor(admin);
  const patient = await newPatient(desk);
  await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  const at = `/hospital/records/${patient.id}`;
  assert.equal((await doctor.me.post(`${at}/doctors`, { name: 'Dr. Ram' })).status, 400);
  const { status, record } = await doctor.me.post(`${at}/doctors`, { name: 'Dr. Ram', treats: 'Kidneys', place: 'City Hospital', phone: '9800000000' });
  assert.equal(status, 201);
  const [{ id, ...row }] = record.health.doctorsElsewhere;
  assert.deepEqual(row, { name: 'Dr. Ram', treats: 'Kidneys', place: 'City Hospital', phone: '9800000000' });

  assert.doesNotMatch(JSON.stringify(await desk.get(at)), /Kidneys/);
  assert.equal((await desk.post(`${at}/doctors`, { name: 'x', treats: 'x' })).status, 403);

  const changed = await doctor.me.put(`${at}/doctors/${id}`, { name: 'Dr. Ram', treats: 'Kidneys', place: '' });
  assert.equal(changed.record.health.doctorsElsewhere[0].place, null);
  assert.deepEqual((await doctor.me.delete(`${at}/doctors/${id}`)).record.health.doctorsElsewhere, []);
  assert.equal((await doctor.me.delete(`${at}/doctors/${id}`)).status, 404);
});
