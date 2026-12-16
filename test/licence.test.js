import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { newHospital, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const day = (n) => localDay(new Date(Date.now() + n * 24 * 60 * 60_000));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1];
const form = (fields, bytes) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.append(name, value);
  if (bytes) data.append('file', new Blob([Buffer.from(bytes)]), 'scan.png');
  return data;
};

test('the hospital’s licences: added, renewed, closed, and warned about in time', async () => {
  const { admin } = await newHospital();
  const { me: pharmacist } = await newStaff(admin, 'PHARMACIST');
  const licence = { kind: 'PHARMACY', number: 'DDA-1', authority: 'Department of Drug Administration', issuedOn: day(-300), expiresOn: day(65) };
  const add = (more, bytes) => admin.post('/hospital/licences', form({ ...licence, ...more }, bytes));
  assert.equal((await pharmacist.get('/hospital/licences')).status, 403);
  for (const bad of [{ kind: 'ZOO' }, { number: '' }, { authority: '' }, { issuedOn: '' }, { issuedOn: day(2) }, { expiresOn: day(-400) }]) assert.equal((await add(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await add({}, [1, 2, 3])).status, 400, 'not a picture');
  assert.equal((await add({}, PNG)).status, 201);
  await add({ kind: 'FIRE_SAFETY', number: 'F-1', expiresOn: '' });
  await add({ kind: 'WASTE', number: 'W-1', expiresOn: day(-1) });
  const { current } = await add({ kind: 'HOSPITAL', number: 'H-1', expiresOn: day(30) });
  assert.deepEqual(current.map((row) => [row.number, row.state, row.hasFile]), [['W-1', 'EXPIRED', false], ['H-1', 'SOON', false], ['DDA-1', 'VALID', true], ['F-1', 'VALID', false]]);

  const [waste, , pharmacy] = current;
  const renewal = () => admin.post(`/hospital/licences/${waste.id}/renew`, form({ number: 'W-2', authority: 'City office', issuedOn: day(0), expiresOn: day(365) }, PNG));
  const twice = await Promise.all([renewal(), renewal()]);
  assert.deepEqual(twice.map((answer) => answer.status).sort(), [201, 409]);
  assert.equal((await admin.post(`/hospital/licences/${pharmacy.id}/end`, { endedAs: 'RENEWED' })).status, 400);
  const after = await admin.post(`/hospital/licences/${pharmacy.id}/end`, { endedAs: 'SUSPENDED', note: 'Until the inspection' });
  assert.deepEqual(after.current.map((row) => [row.kind, row.number]), [['HOSPITAL', 'H-1'], ['WASTE', 'W-2'], ['FIRE_SAFETY', 'F-1']]);
  assert.deepEqual(after.past.map((row) => [row.number, row.endedAs]), [['DDA-1', 'SUSPENDED'], ['W-1', 'RENEWED']]);
  await assert.rejects(prisma.hospitalLicence.update({ where: { id: pharmacy.id }, data: { number: 'x' } }));
  await assert.rejects(prisma.hospitalLicence.delete({ where: { id: waste.id } }));
});

test('papers of the staff: only for those who keep the staff records, with what runs out', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE', 'Sita');
  const gone = await newStaff(admin, 'NURSE', 'Left');
  const person = `/hospital/hr/people/${nurse.id}`;
  const add = (fields, bytes = PNG, at = person) => admin.post(`${at}/papers`, form({ kind: 'REGISTRATION', title: 'Nursing council', ...fields }, bytes));
  assert.equal((await nurse.me.post(`${person}/papers`, form({ kind: 'OTHER', title: 'x' }, PNG))).status, 403);
  for (const [bad, bytes] of [[{ kind: 'ZOO' }], [{ title: '' }], [{ validUntil: 'soon' }], [{}, null], [{}, [1, 2]]]) assert.equal((await add(bad, bytes)).status, 400, JSON.stringify(bad));
  await add({ title: 'Degree', kind: 'QUALIFICATION' });
  const { person: shown } = await add({ validUntil: day(20) });
  assert.deepEqual(shown.papers.map((paper) => [paper.title, paper.validUntil]), [['Nursing council', day(20)], ['Degree', null]]);

  await admin.put(`${person}/job`, { jobTitle: 'Nurse', kind: 'FULL_TIME', joinedOn: '2020-01-01', licenceUntil: day(-2) });
  await add({ validUntil: day(-5) }, PNG, `/hospital/hr/people/${gone.id}`);
  await admin.put(`/hospital/hr/people/${gone.id}/job`, { jobTitle: 'Nurse', kind: 'FULL_TIME', joinedOn: '2020-01-01', leftOn: day(-3) });
  const running = async () => (await admin.get('/hospital/hr/running-out')).papers.map((row) => [row.name, row.what, row.until]);
  assert.deepEqual(await running(), [['Sita', 'Licence to practise', day(-2)], ['Sita', 'Nursing council', day(20)]]);

  const [paper] = shown.papers;
  assert.equal((await admin.delete(`${person}/papers/${paper.id}`)).person.papers.length, 1);
  assert.equal((await admin.delete(`${person}/papers/${paper.id}`)).status, 404);
  assert.equal((await running()).length, 1);
});
