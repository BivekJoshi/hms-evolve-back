import './env.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { findCard } from '../src/services/hospital/patientInsurance.service.js';
import { localDay } from '../src/utils/localTime.js';
import { newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const BOARD = { name: 'Health Insurance Board', kind: 'GOVERNMENT', claimedBy: 'HOSPITAL', patientPercent: 10, note: 'Ask for the referral slip' };
const dayFromNow = (days) => localDay(new Date(Date.now() + days * 24 * 60 * 60 * 1000));

/** A hospital with the government board (patient pays 10%), a front desk and a patient. */
async function newInsured() {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { insurer: board } = await admin.post('/hospital/insurers', BOARD);
  const patient = await newPatient(desk);
  const path = `/hospital/patients/${patient.id}/insurance`;
  const add = (body = {}) => desk.post(path, { insurerId: board.id, memberNo: '123456789', ...body });
  return { admin, hospitalId, desk, board, patient, path, add };
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const photo = (bytes = PNG, name = 'card.png') => {
  const form = new FormData();
  form.append('file', new Blob([Buffer.from([...bytes, 1, 2, 3])]), name);
  return form;
};

test('insurers: set up by the admin only, each with its own terms', async () => {
  const { admin, desk, board } = await newInsured();
  assert.deepEqual([board.patientPercent, board.claimedBy, board.isActive], [10, 'HOSPITAL', true]);
  // Always paid by the patient first: a share means nothing, so it isn't kept.
  const { insurer: own } = await admin.post('/hospital/insurers', { name: 'Himal Life', kind: 'PRIVATE', claimedBy: 'PATIENT', patientPercent: 30 });
  assert.equal(own.patientPercent, null);
  const valid = { name: 'Social Security Fund', kind: 'SOCIAL_SECURITY', claimedBy: 'EITHER', patientPercent: 20 };
  for (const bad of [{ name: 'health insurance BOARD' }, { name: '' }, { kind: 'X' }, { claimedBy: undefined }, { patientPercent: '' }, { patientPercent: 101 }, { patientPercent: -1 }, { note: 'x'.repeat(501) }]) {
    assert.ok([400, 409].includes((await admin.post('/hospital/insurers', { ...valid, ...bad })).status), JSON.stringify(bad));
  }
  assert.equal((await admin.post('/hospital/insurers', { ...valid, patientPercent: 0 })).insurer.patientPercent, 0);
  assert.equal((await admin.put(`/hospital/insurers/${board.id}`, { ...BOARD, patientPercent: 12.5 })).insurer.patientPercent, 12.5);
  assert.equal((await admin.get('/hospital/insurers')).insurers.length, 3);
  for (const [method, path] of [['get', ''], ['post', ''], ['put', `/${board.id}`], ['patch', `/${board.id}`]]) {
    assert.equal((await desk[method](`/hospital/insurers${path}`, valid)).status, 403);
  }
  const { admin: other } = await newHospital();
  assert.equal((await other.put(`/hospital/insurers/${board.id}`, valid)).status, 404);
  assert.equal((await other.get('/hospital/insurers')).insurers.length, 0);
});

test("a patient's insurance: the insurer's share, or their own", async () => {
  const { admin, desk, board, path, add } = await newInsured();
  assert.equal((await desk.get(path)).insurers[0].name, BOARD.name); // what there is to choose from
  const { status, insurances } = await add({ validFrom: dayFromNow(-10), validUntil: dayFromNow(0) });
  assert.equal(status, 201);
  assert.deepEqual([insurances[0].patientPercent, insurances[0].ownPercent, insurances[0].state], [10, null, 'VALID']); // the last day still counts
  assert.equal((await add()).code, 'ALREADY_INSURED');

  const { id } = insurances[0];
  const edit = (body) => desk.put(`${path}/${id}`, { memberNo: '123456789', ...body });
  // Someone who pays nothing, such as a patient over 70. Nothing is not the same as not said.
  assert.deepEqual((await edit({ ownPercent: 0 })).insurances[0].patientPercent, 0);
  assert.deepEqual((await edit({ ownPercent: '' })).insurances[0].patientPercent, 10);
  assert.equal((await edit({ validFrom: dayFromNow(3) })).insurances[0].state, 'NOT_STARTED');
  for (const bad of [{ memberNo: ' ' }, { ownPercent: 200 }, { validUntil: dayFromNow(-1) }, { validFrom: dayFromNow(5), validUntil: dayFromNow(4) }, { validUntil: 'soon' }]) {
    assert.equal((await edit(bad)).status, 400, JSON.stringify(bad));
  }

  // It runs out by itself, and the insurer can be turned off.
  await edit({});
  await prisma.patientInsurance.update({ where: { id }, data: { validUntil: new Date(`${dayFromNow(-1)}T00:00:00Z`) } });
  assert.equal((await desk.get(path)).insurances[0].state, 'EXPIRED');
  await admin.patch(`/hospital/insurers/${board.id}`, { isActive: false });
  const off = await desk.get(path);
  assert.deepEqual([off.insurances[0].state, off.insurers.length], ['INSURER_OFF', 0]);

  const gone = await desk.delete(`${path}/${id}`);
  assert.equal(gone.insurances.length, 0);
  assert.equal((await desk.delete(`${path}/${id}`)).status, 404);
  assert.equal((await add()).status, 400); // not offered any more
  await admin.patch(`/hospital/insurers/${board.id}`, { isActive: true });
  assert.equal((await add()).status, 201); // on record again, beside the removed one
  assert.equal(await prisma.patientInsurance.count({ where: { insurerId: board.id } }), 2);
});

test('added twice at the same moment, it is there once', async () => {
  const { add } = await newInsured();
  assert.deepEqual((await Promise.all([add(), add(), add()])).map((answer) => answer.status).sort(), [201, 409, 409]);
});

test('the photo of the card: checked, replaced, and kept private', async () => {
  const { admin, hospitalId, desk, patient, path, add } = await newInsured();
  const { id } = (await add()).insurances[0];
  const card = `${path}/${id}/card`;
  assert.equal((await desk.get(card)).status, 404);
  assert.equal((await desk.post(card, photo([0x4d, 0x5a], 'card.png'))).status, 400); // a program with another name
  assert.equal((await desk.post(card, new FormData())).status, 400);
  assert.equal((await desk.post(card, photo())).insurances[0].hasCard, true);
  const first = await findCard(hospitalId, patient.id, id);
  assert.equal((await fs.readFile(first.path)).length, PNG.length + 3);
  await desk.post(card, photo([0xff, 0xd8, 0xff], 'card.jpg'));
  await assert.rejects(fs.access(first.path)); // the old one is gone
  assert.equal((await findCard(hospitalId, patient.id, id)).mimeType, 'image/jpeg');
  assert.doesNotMatch(JSON.stringify(await desk.get(path)), /cardKey|insurance-cards/);

  const { me: nurse } = await newStaff(admin, 'NURSE');
  const { admin: other } = await newHospital();
  assert.equal((await nurse.get(card)).status, 403);
  assert.equal((await other.get(card)).status, 404);
  assert.equal((await other.get(path)).status, 404);
  assert.equal((await other.post(card, photo())).status, 404);
  const someone = await newPatient(desk); // the card belongs to one patient, not to whoever is in the address
  assert.equal((await desk.get(`/hospital/patients/${someone.id}/insurance/${id}/card`)).status, 404);
});

test("an insured patient gets the insurer's discount, applied by the front desk", async () => {
  const { admin, desk, board, patient, path, add } = await newInsured();
  const { service } = await admin.post('/hospital/services', { name: 'X-ray', price: 333.33 });
  await admin.post('/hospital/tax-rules', { name: 'VAT', ratePercent: 13, appliesTo: 'ALL' });
  const { id } = (await add()).insurances[0];
  const options = async () => (await desk.get(`/hospital/billing-options?patientId=${patient.id}`)).insurances;
  assert.deepEqual(await options(), []); // nothing until the admin sets one
  for (const bad of [101, -1, 'x']) assert.equal((await admin.put(`/hospital/insurers/${board.id}`, { ...BOARD, discountPercent: bad })).status, 400);
  await admin.put(`/hospital/insurers/${board.id}`, { ...BOARD, discountPercent: 12.5 });
  assert.deepEqual(await options(), [{ id, memberNo: '123456789', insurer: BOARD.name, discountPercent: 12.5 }]);

  let keys = 0;
  const pay = (body, who = desk) =>
    who.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity: 3 }], method: 'CASH', requestKey: `ins-${patient.id}-${++keys}`, insuranceId: id, ...body });
  // 999.99 less 12.5% is 875; with 13% tax 988.75.
  assert.equal((await pay({ expectedTotal: 1129.99 })).code, 'TOTAL_CHANGED');
  const { status, bill } = await pay({ expectedTotal: 988.74 });
  assert.deepEqual([status, bill.discount, bill.total, bill.discountReason], [201, 125, 988.74, 'Health Insurance Board 12.5%, member 123456789']);

  // Only their own insurance, only while it counts, and not on top of another discount.
  assert.equal((await pay({ expectedTotal: 900, discount: 10, discountReason: 'x' }, admin)).status, 400);
  assert.equal((await pay({ insuranceId: null, discount: 10, discountReason: 'x', expectedTotal: 1 })).status, 403);
  const other = await newPatient(desk);
  assert.equal((await pay({ patientId: other.id, expectedTotal: 988.74 })).code, 'INSURANCE_CHANGED');
  await admin.patch(`/hospital/insurers/${board.id}`, { isActive: false });
  assert.equal((await pay({ expectedTotal: 988.74 })).code, 'INSURANCE_CHANGED');
  await admin.patch(`/hospital/insurers/${board.id}`, { isActive: true });
  await desk.delete(`${path}/${id}`);
  assert.equal((await pay({ expectedTotal: 988.74 })).code, 'INSURANCE_CHANGED');
});
