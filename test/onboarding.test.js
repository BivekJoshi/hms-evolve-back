import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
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
