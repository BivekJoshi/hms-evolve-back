import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { env } from '../src/config/env.js';
import prisma from '../src/lib/prisma.js';
import { browser, newAdmin, newSuperAdmin, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const DETAILS = {
  legalName: 'Test Hospital Pvt. Ltd.', hospitalType: 'GENERAL', bedCount: '50', registrationNo: 'R-1', licenseNo: 'L-1', panVat: 'P-1',
  street: 'Main Road', city: 'Kathmandu', country: 'Nepal', authorizedPersonName: 'Asha Rai', designation: 'Director',
  email: 'director@hospital.test', phone: '9800000000',
};

function pdf(type) {
  const form = new FormData();
  form.append('type', type);
  form.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), `${type}.pdf`);
  return form;
}

test('a hospital signs up, is verified, and reaches its dashboard', async () => {
  const platform = await newSuperAdmin();
  const { me, signup } = await newAdmin();
  const hospitalId = signup.hospital.id;

  const { plan, status } = await platform.post('/platform/plans', { name: 'Standard plus', priceMonthly: '1500.50' });
  assert.equal(status, 201);
  assert.equal(plan.code, 'STANDARD_PLUS');
  assert.equal((await platform.post('/platform/plans', { name: ' ', priceMonthly: 1 })).status, 400);

  assert.equal((await me.put('/hospital/kyb', { email: 'not-an-email' })).status, 400);
  assert.equal((await me.put('/hospital/kyb', DETAILS)).status, 200);
  assert.equal((await me.post('/hospital/kyb/submit')).code, 'KYB_INCOMPLETE');
  assert.equal((await me.put('/hospital/kyb/plan', { planId: plan.id })).status, 200);
  for (const type of ['REGISTRATION', 'HEALTH_LICENSE']) {
    assert.equal((await me.post('/hospital/kyb/documents', pdf(type))).status, 201);
  }
  assert.equal((await me.post('/hospital/kyb/submit')).kyb.status, 'SUBMITTED');

  assert.equal((await me.post(`/platform/kyb/${hospitalId}/approve`)).status, 403);
  assert.equal((await platform.post(`/platform/kyb/${hospitalId}/approve`)).kyb.status, 'APPROVED');

  const overview = await me.get('/hospital/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.hospital.plan.priceMonthly, 1500.5);
  assert.equal((await me.get('/auth/check-auth')).hospital.status, 'ACTIVE');
});

test('ids that are not real ids get a clear answer, not a server fault', async () => {
  const platform = await newSuperAdmin();
  for (const id of ['abc', '0', '99999999999999']) {
    assert.equal((await platform.get(`/platform/kyb/${id}`)).status, 404);
  }
  assert.equal((await browser().get('/nothing-here')).status, 404);
});

test('asking for a demo reaches the platform admin once, until it is answered', async () => {
  const platform = await newSuperAdmin();
  const { me: hospitalAdmin } = await newAdmin();
  const visitor = browser();
  const ask = (email) => visitor.post('/demo-requests', { email });
  assert.equal((await ask('not an address')).status, 400);
  assert.equal((await ask(' Director@Hospital.test ')).status, 201);
  assert.equal((await ask('director@hospital.test')).status, 201);
  assert.equal((await ask('second@hospital.test')).status, 201);

  assert.equal((await visitor.get('/platform/demo-requests')).status, 401);
  assert.equal((await hospitalAdmin.get('/platform/demo-requests')).status, 403);
  const { rows, total } = await platform.get('/platform/demo-requests');
  assert.equal(total, 2);
  assert.deepEqual(rows.map((row) => row.email), ['director@hospital.test', 'second@hospital.test']);

  const answer = (id, answered) => platform.patch(`/platform/demo-requests/${id}`, { answered });
  const { demo } = await answer(rows[0].id, true);
  assert.ok(demo.answeredAt);
  assert.equal(demo.answeredBy.name, 'Platform');
  assert.deepEqual((await platform.get('/platform/demo-requests')).rows.map((row) => row.email), ['second@hospital.test', 'director@hospital.test']);

  assert.equal((await ask('director@hospital.test')).status, 201);
  assert.equal((await platform.get('/platform/demo-requests')).total, 3);
  assert.equal((await answer(rows[0].id, false)).status, 409);
  assert.equal((await answer(rows[1].id, 'yes')).status, 400);
  assert.equal((await answer(999999, true)).status, 404);
});

test("a hospital's own server takes one hospital, and no demo requests", async () => {
  await prisma.account.deleteMany();
  await prisma.hospital.deleteMany();
  env.singleHospital = true;
  try {
    assert.equal((await newAdmin()).signup.status, 201);
    const { signup } = await newAdmin();
    assert.deepEqual([signup.status, signup.code], [403, 'SIGNUP_CLOSED']);
    assert.equal(await prisma.hospital.count(), 1);
    assert.equal((await browser().post('/demo-requests', { email: 'a@hospital.test' })).status, 404);
  } finally {
    env.singleHospital = false;
  }
  assert.equal((await newAdmin()).signup.status, 201);
});
