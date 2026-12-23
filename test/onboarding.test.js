import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { env } from '../src/config/env.js';
import prisma from '../src/lib/prisma.js';
import { browser, newAdmin, newDoctor, newHospital, newStaff, newSuperAdmin, startApp, stopApp } from './helpers.js';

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

  // The name and phone number people will see can still be put right, but not left empty or half saved
  assert.equal((await me.put('/hospital/kyb', { hospitalName: ' ', city: 'Pokhara' })).message, 'Hospital name is required');
  const { kyb: corrected } = await me.put('/hospital/kyb', { hospitalName: ' Sagarmatha Hospital ', hospitalPhone: '01-4412345' });
  assert.deepEqual([corrected.hospitalName, corrected.hospitalPhone, corrected.legalName, corrected.city], ['Sagarmatha Hospital', '01-4412345', DETAILS.legalName, 'Kathmandu']);
  assert.equal((await me.get('/auth/check-auth')).hospital.name, 'Sagarmatha Hospital');
  assert.equal((await me.post('/hospital/kyb/submit')).code, 'KYB_INCOMPLETE');
  assert.equal((await me.put('/hospital/kyb/plan', { planId: plan.id })).status, 200);
  for (const type of ['REGISTRATION', 'HEALTH_LICENSE']) {
    assert.equal((await me.post('/hospital/kyb/documents', pdf(type))).status, 201);
  }
  assert.equal((await me.post('/hospital/kyb/submit')).kyb.status, 'SUBMITTED');
  assert.equal((await me.put('/hospital/kyb', { hospitalName: 'Another' })).code, 'KYB_UNDER_REVIEW');
  const { kyb: review } = await platform.get(`/platform/kyb/${hospitalId}`);
  assert.deepEqual([review.hospitalName, review.hospitalPhone, review.hospital.name], ['Sagarmatha Hospital', '01-4412345', 'Sagarmatha Hospital']);

  assert.equal((await me.post(`/platform/kyb/${hospitalId}/approve`)).status, 403);
  assert.equal((await platform.post(`/platform/kyb/${hospitalId}/approve`)).kyb.status, 'APPROVED');

  const overview = await me.get('/hospital/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.hospital.plan.priceMonthly, 1500.5);
  assert.equal((await me.get('/auth/check-auth')).hospital.status, 'ACTIVE');

  // Its web page opens with that, and the admin is told
  const { site } = await browser().get(`/sites/${signup.hospital.slug}`);
  assert.deepEqual([site.name, site.page.phone, site.page.intro, site.page.address], ['Sagarmatha Hospital', '01-4412345', 'General hospital in Kathmandu', 'Main Road, Kathmandu']);
  const { rows: [notice] } = await me.get('/hospital/notifications');
  assert.deepEqual([notice.page, notice.text], ['WEBSITE', 'Your hospital is verified. Its web page is online now: see what it says.']);
});

test('two who decide on a hospital at the same moment: the first counts, and the hospital hears one thing', async () => {
  const platform = await newSuperAdmin();
  const { plan } = await platform.post('/platform/plans', { name: 'For two', priceMonthly: 100 });
  for (let round = 0; round < 3; round++) {
    const { id: hospitalId } = (await newAdmin()).signup.hospital;
    await prisma.hospital.update({ where: { id: hospitalId }, data: { planId: plan.id } });
    await prisma.hospitalKyb.upsert({ where: { hospitalId }, update: { status: 'SUBMITTED' }, create: { hospitalId, status: 'SUBMITTED' } });
    const decide = (what) => platform.post(`/platform/kyb/${hospitalId}/${what}`, { reason: 'The scan can’t be read' });
    const answers = await Promise.all(['approve', 'reject', 'approve'].map(decide));
    assert.deepEqual(answers.map((answer) => answer.code ?? answer.status).sort(), [200, 'KYB_NOT_SUBMITTED', 'KYB_NOT_SUBMITTED']);
    const isApproved = answers[1].status !== 200;
    const { status, kyb } = await prisma.hospital.findUnique({ where: { id: hospitalId }, select: { status: true, kyb: { select: { status: true } } } });
    assert.deepEqual([status, kyb.status], isApproved ? ['ACTIVE', 'APPROVED'] : ['PENDING_KYB', 'REJECTED']);
    assert.equal(await prisma.notice.count({ where: { hospitalId } }), isApproved ? 1 : 0);
  }
});

test("a verified hospital's printed details are put right by the platform only, and its admin is told", async () => {
  const platform = await newSuperAdmin();
  const { me, signup } = await newAdmin();
  const hospitalId = signup.hospital.id;
  await me.put('/hospital/kyb', DETAILS);
  const correct = (body, who = platform) => who.patch(`/platform/kyb/${hospitalId}`, body);
  assert.equal((await correct({ hospitalName: 'Early' })).code, 'KYB_NOT_APPROVED');
  await prisma.hospitalKyb.update({ where: { hospitalId }, data: { status: 'APPROVED' } });
  await prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'ACTIVE' } });

  assert.equal((await me.put('/hospital/kyb', { hospitalName: 'Mine' })).code, 'KYB_APPROVED');
  assert.equal((await correct({ hospitalName: 'Mine' }, me)).status, 403);
  assert.equal((await correct({ panVat: ' ' })).message, 'PAN / VAT number is required');
  assert.equal((await correct({ hospitalName: '' })).message, 'Hospital name is required');
  // Only what is printed: the licence number in the same request is left alone
  const { kyb } = await correct({ hospitalName: 'Machhapuchhre Hospital', panVat: '301234567', street: 'Lakeside', city: 'Pokhara', hospitalType: 'COMMUNITY', licenseNo: 'Forged' });
  assert.deepEqual([kyb.hospitalName, kyb.status, kyb.licenseNo], ['Machhapuchhre Hospital', 'APPROVED', DETAILS.licenseNo]);

  const { site } = await browser().get(`/sites/${signup.hospital.slug}`);
  assert.deepEqual([site.name, site.page.intro, site.page.address], ['Machhapuchhre Hospital', 'Community hospital in Pokhara', 'Lakeside, Pokhara']);
  const { letterhead } = await me.get('/hospital/letterhead');
  assert.deepEqual([letterhead.name, letterhead.panVat], ['Machhapuchhre Hospital', '301234567']);
  assert.equal((await me.get('/hospital/notifications')).rows[0].page, 'VERIFICATION');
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
  await prisma.sitePage.deleteMany();
  await prisma.notice.deleteMany();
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

test('a new hospital is told what to set up, and each thing is done once there is one of it', async () => {
  const { admin, hospitalId } = await newHospital();
  const left = async () => (await admin.get('/hospital/overview')).setup.filter((step) => !step.isDone).map((step) => step.key);
  assert.deepEqual(await left(), ['DEPARTMENTS', 'STAFF', 'DOCTORS', 'PRICES', 'WARDS', 'LAB', 'IMAGING', 'MEDICINES', 'LOGO', 'WEBSITE']);

  const { department } = await admin.post('/hospital/departments', { name: 'Medicine' });
  await newStaff(admin, 'DOCTOR'); // an account alone: nobody can book them yet
  assert.deepEqual((await left()).slice(0, 2), ['DOCTORS', 'PRICES']);
  await newDoctor(admin);
  await admin.post('/hospital/services', { name: 'Dressing', price: '200' });
  await prisma.ward.create({ data: { hospitalId, name: 'General', dailyPrice: 500, beds: { create: { name: '1', isActive: false } } } });
  assert.deepEqual(await left(), ['WARDS', 'LAB', 'IMAGING', 'MEDICINES', 'LOGO', 'WEBSITE'], 'a bed that is off is none');
  await admin.patch(`/hospital/departments/${department.id}`, { isActive: false });
  assert.equal((await left())[0], 'DEPARTMENTS');
});
