import './env.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { isSlug, slugOfHost, slugsFor } from '../src/utils/siteAddress.js';
import { arrive, browser, newAdmin, newDoctor, newHospital, newStaff, newSuperAdmin, PASSWORD, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let count = 0;
const register = (hospitalName) => browser().post('/auth/signup', { hospitalName, name: 'Asha Rai', email: `owner${++count}@site.test`, password: PASSWORD });
const siteOf = (slug) => browser().get(`/sites/${slug}`);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const form = (bytes) => {
  const body = new FormData();
  body.append('file', new Blob([bytes]), 'front.png');
  return body;
};
const first = (names, number) => Array.from({ length: number }, () => names.next().value);

/** A hospital with its web page, and the form filled in. */
async function newSite(values = {}) {
  const hospital = await newHospital();
  const { website } = await hospital.admin.get('/hospital/website');
  const page = { ...website, headline: 'Care in Butwal', ...values };
  await hospital.admin.put('/hospital/website', page);
  return { ...hospital, page, slug: page.slug };
}

test('an address comes from the hospital’s name', () => {
  assert.deepEqual(first(slugsFor('Star Hospital'), 3), ['star', 'star-hospital', 'star-2']);
  assert.deepEqual(first(slugsFor('STAR Hospital Pvt. Ltd.'), 2), ['star', 'star-hospital-pvt-ltd']);
  assert.equal(first(slugsFor('Lumbini Medical Center'), 1)[0], 'lumbini-medical-center');
  assert.equal(first(slugsFor('Kathmandu Model Hospital & Research Center'), 1)[0], 'kathmandu-model-research');
  assert.deepEqual(first(slugsFor('Demo Hospital'), 2), ['demo-hospital', 'demo-2'], 'ours');
  assert.deepEqual(first(slugsFor('Hospital 7'), 1), ['hospital-7'], 'a digit alone says nothing');
  assert.deepEqual(first(slugsFor('स्टार अस्पताल'), 2), ['hospital-2', 'hospital-3']);
  for (const name of ['Star Hospital', 'x'.repeat(250), 'Very '.repeat(50), '---', '42']) assert.ok(first(slugsFor(name), 30).every(isSlug), name);

  assert.equal(slugOfHost('star.hms.example.com', 'hms.example.com'), 'star');
  for (const host of ['hms.example.com', 'www.hms.example.com', 'a.b.hms.example.com', 'starhms.example.com', 'star.evil.com', '', undefined]) assert.equal(slugOfHost(host, 'hms.example.com'), null, host);
});

test('registering gives the hospital its address, also when many share a name', async () => {
  const { hospital } = await register('Everest Hospital');
  assert.equal(hospital.slug, 'everest');
  assert.equal((await register('Everest Hospital')).hospital.slug, 'everest-hospital');
  assert.equal((await register('Everest Hospital')).hospital.slug, 'everest-2');
  const together = await Promise.all([1, 2, 3].map(() => register('Annapurna Hospital')));
  assert.deepEqual(together.map((answer) => answer.status), [201, 201, 201]);
  assert.equal(new Set(together.map((answer) => answer.hospital.slug)).size, 3);
});

test('the admin may choose another address: free, writable and not one of ours', async () => {
  const { admin, page } = await newSite();
  const other = await newSite();
  const choose = (slug) => admin.put('/hospital/website', { ...page, slug });
  assert.equal((await choose(other.slug)).code, 'ADDRESS_TAKEN');
  assert.equal((await choose('www')).code, 'ADDRESS_KEPT');
  for (const slug of ['', 'ab', 'two words', 'a--b', '-ab', 'xn--abc', 'star.np', 'a'.repeat(41), '1234']) assert.equal((await choose(slug)).status, 400, slug);
  assert.equal((await admin.get('/hospital/website')).website.slug, page.slug, 'nothing changed');

  const { status, website } = await choose('Butwal-Care');
  assert.deepEqual([status, website.slug], [200, 'butwal-care']);
  assert.equal((await siteOf(page.slug)).status, 404);
  assert.equal((await siteOf('butwal-care')).site.page.headline, 'Care in Butwal');
  assert.equal((await admin.get('/auth/check-auth')).hospital.slug, 'butwal-care');
});

test('once the hospital is verified its page is there, before anyone wrote a word', async () => {
  const { me, signup } = await newAdmin();
  const { id, slug } = signup.hospital;
  const pageNow = async () => (await siteOf(slug)).site.page;
  const is = (status) => prisma.hospital.update({ where: { id }, data: { status, phone: '071-540000' } });
  const isClosed = async (why) => {
    assert.equal(await pageNow(), null, why);
    for (const path of ['/news', '/cover']) assert.equal((await siteOf(slug + path)).status, 404, `${why}: ${path}`);
    assert.equal((await browser().post(`/sites/${slug}/messages`, {})).status, 404, why);
  };
  await isClosed('registered');
  await is('KYB_SUBMITTED');
  await isClosed('being checked');

  await is('ACTIVE');
  await prisma.hospitalKyb.update({ where: { hospitalId: id }, data: { hospitalType: 'SPECIALTY', street: 'Ward 4', city: 'Bhaktapur' } });
  await arrive(me);
  await me.post('/hospital/departments', { name: 'Eye' });
  await newDoctor(me, { name: 'Dr Anil' });
  const page = await pageNow();
  assert.deepEqual([page.headline, page.intro, page.phone, page.address, page.departments], [null, 'Specialty hospital in Bhaktapur', '071-540000', 'Ward 4, Bhaktapur', ['Eye']]);
  assert.deepEqual(page.sections.map((section) => section.title), ['What to bring', 'How a visit works']);
  assert.deepEqual([page.doctors, page.today.turns, page.takesMessages], [[], [], false], 'people only once the admin says so');
  assert.equal(page.isListed, false, 'and so do search engines');
  assert.equal((await browser().post(`/sites/${slug}/messages`, { name: 'Maya', phone: '9800000000', text: 'Hello' })).status, 409);

  // Saving something else changes none of that
  await me.put('/hospital/website/look', { design: 'NIGHT', color: '#0B5D4B', accent: '#D9930D', themeMode: 'LIGHT' });
  const looked = await pageNow();
  assert.deepEqual([looked.doctors, looked.isListed], [[], false]);
  const { website } = await me.get('/hospital/website');
  assert.deepEqual([website.isPublished, website.showDoctors, website.isListed, website.intro, website.address], [true, false, false, null, null]);
  await me.put('/hospital/website', { ...website, intro: 'For eyes', address: 'Opposite the bus park', showDoctors: true, isListed: true });
  const after = await pageNow();
  assert.deepEqual([after.intro, after.address, after.doctors.map((doctor) => doctor.name), after.isListed], ['For eyes', 'Opposite the bus park', ['Dr Anil'], true]);

  // Suspended, there is something to hide: the news page opens until then, and so does the picture
  await me.put('/hospital/website/cover', form(PNG));
  const cover = () => fetch(`http://localhost:${port()}/api/sites/${slug}/cover`);
  assert.deepEqual([(await siteOf(`${slug}/news`)).status, (await cover()).status], [200, 200]);
  await is('SUSPENDED');
  await isClosed('suspended');
  assert.equal((await siteOf('no-such-hospital')).status, 404);
});

test('taken offline, the address shows only the name and where staff sign in', async () => {
  const { admin, slug } = await newSite();
  const offline = await admin.patch('/hospital/website', { isPublished: false });
  assert.deepEqual([offline.message, offline.website.isPublished], ['Your web page is offline', false]);
  const { site } = await siteOf(slug);
  assert.deepEqual(Object.keys(site), ['name', 'logoAt', 'look', 'page']);
  assert.deepEqual(Object.keys(site.look), ['design', 'color', 'accent', 'themeMode'], 'where staff sign in');
  assert.equal(site.page, null);
  assert.equal((await siteOf(`${slug}/news`)).status, 404);
  assert.equal((await admin.get('/hospital/website/preview')).site.page.headline, 'Care in Butwal');

  assert.equal((await admin.patch('/hospital/website', { isPublished: true })).message, 'Your web page is online');
  assert.equal((await siteOf(slug)).site.page.headline, 'Care in Butwal');
});

test('on a hospital’s own server the page waits until the admin puts it online', async () => {
  const { admin, slug } = await newSite();
  env.singleHospital = true;
  try {
    assert.equal((await siteOf(slug)).site.page, null);
    assert.equal((await admin.get('/hospital/website')).website.isPublished, false);
    await admin.patch('/hospital/website', { isPublished: true });
    assert.equal((await siteOf(slug)).site.page.headline, 'Care in Butwal');
  } finally {
    env.singleHospital = false;
  }
});

test('visitors see what is meant for them and nothing else', async () => {
  const { admin, hospitalId, page, slug } = await newSite({ about: 'Since 2040.\n\nTwo wards.', emergencyPhone: '102', email: 'Info@Care.test', showDoctors: true });
  await prisma.hospitalKyb.update({ where: { hospitalId }, data: { panVat: 'PRIVATE-PAN', email: 'private@owner.test' } });
  const { department } = await admin.post('/hospital/departments', { name: 'Eye' });
  const closed = await admin.post('/hospital/departments', { name: 'Closed one' });
  await admin.patch(`/hospital/departments/${closed.department.id}`, { isActive: false });
  const doctor = await newDoctor(admin, { name: 'Dr Anil', start: '09:00', end: '11:00', consultationFee: 734 });
  await admin.put(`/hospital/doctors/${doctor.id}`, { departmentId: department.id, specialty: 'Eyes', registrationNo: 'PRIVATE-REG', room: 'PRIVATE-ROOM' });

  const answer = await siteOf(slug);
  const shown = answer.site.page;
  assert.deepEqual([shown.about, shown.emergencyPhone, shown.email, shown.departments], ['Since 2040.\n\nTwo wards.', '102', 'info@care.test', ['Eye']]);
  assert.deepEqual(Object.keys(shown.doctors[0]), ['name', 'specialty', 'qualification', 'department', 'hours']);
  assert.deepEqual(shown.today, { day: localDay(), turns: [{ name: 'Dr Anil', department: 'Eye', start: '09:00', end: '11:00' }] });
  assert.ok(!/PRIVATE|734|private@|hospital\.test/.test(JSON.stringify(answer)));

  // Away all day: not among those who see patients today
  await admin.post(`/hospital/doctors/${doctor.id}/time-off`, { startsAt: `${localDay()}T00:00:00+05:45`, endsAt: `${localDay()}T23:59:00+05:45`, reason: 'PRIVATE' });
  assert.deepEqual((await siteOf(slug)).site.page.today.turns, []);
  await prisma.doctorTimeOff.deleteMany({ where: { doctorId: doctor.id } });

  // Away for a part of it: the rest of the turn stays
  const at = (time) => new Date(`${localDay()}T${time}:00+05:45`);
  const isAway = (rows) => prisma.doctorTimeOff.createMany({ data: rows.map(([from, to]) => ({ doctorId: doctor.id, startsAt: at(from), endsAt: at(to) })) });
  const turns = async () => (await siteOf(slug)).site.page.today.turns.map(({ start, end }) => `${start}-${end}`);
  for (const [rows, left] of [
    [[['10:00', '14:00']], ['09:00-10:00']],
    [[['09:30', '10:00']], ['09:00-09:30', '10:00-11:00']],
    [[['08:00', '10:00'], ['10:00', '12:00']], []],
    [[['09:15', '10:00'], ['09:45', '10:30']], ['09:00-09:15', '10:30-11:00']],
    [[['11:00', '12:00']], ['09:00-11:00']],
  ]) {
    await isAway(rows);
    assert.deepEqual(await turns(), left, JSON.stringify(rows));
    await prisma.doctorTimeOff.deleteMany({ where: { doctorId: doctor.id } });
  }

  for (const wrong of ['call us', '12', '१']) assert.equal((await admin.put('/hospital/website', { ...page, emergencyPhone: wrong })).status, 400, wrong);
  for (const right of ['102', '०७१-५४०००० (day and night)']) assert.equal((await admin.put('/hospital/website', { ...page, emergencyPhone: right })).status, 200, right);

  await admin.put('/hospital/website', { ...page, showDoctors: false, showDepartments: false });
  const { page: without } = (await siteOf(slug)).site;
  assert.deepEqual([without.doctors, without.today.turns, without.departments], [[], [], []]);
});

test('questions: added at the end, moved, hidden and deleted', async () => {
  const { admin, slug } = await newSite();
  const add = (question) => admin.post('/hospital/website/faqs', { question, answer: `About ${question}` });
  for (const question of ['one', 'two']) await add(question);
  const { status, entries } = await add('three');
  assert.equal(status, 201);
  const ids = entries.map((entry) => entry.id);
  const asked = async () => (await siteOf(slug)).site.page.faqs.map((faq) => faq.question);
  assert.deepEqual(await asked(), ['one', 'two', 'three']);

  await admin.put('/hospital/website/faqs/order', { ids: [ids[2], ids[0], ids[1]] });
  assert.deepEqual(await asked(), ['three', 'one', 'two']);
  for (const wrong of [[ids[0]], [ids[0], ids[0], ids[1]], [ids[0], ids[1], 999999], 'x', undefined]) {
    assert.equal((await admin.put('/hospital/website/faqs/order', { ids: wrong })).code, 'LIST_CHANGED');
  }
  await admin.patch(`/hospital/website/faqs/${ids[0]}`, { isActive: false });
  assert.deepEqual(await asked(), ['three', 'two']);
  await admin.put(`/hospital/website/faqs/${ids[1]}`, { question: 'second', answer: 'New' });
  await admin.delete(`/hospital/website/faqs/${ids[2]}`);
  assert.deepEqual(await asked(), ['second']);
  assert.equal((await admin.delete(`/hospital/website/faqs/${ids[2]}`)).status, 404);
  assert.equal((await admin.post('/hospital/website/faqs', { question: 'No answer' })).status, 400);
});

test('testimonials: only with the person’s yes, and gone for good when deleted', async () => {
  const { admin, hospitalId, slug } = await newSite();
  const words = { name: 'Maya', detail: 'Patient, Butwal', text: 'They looked after my heart.' };
  assert.equal((await admin.post('/hospital/website/testimonials', words)).status, 400);
  const { entries } = await admin.post('/hospital/website/testimonials', { ...words, hasAgreed: true });
  assert.deepEqual((await siteOf(slug)).site.page.testimonials, [words]);
  await admin.delete(`/hospital/website/testimonials/${entries[0].id}`);
  assert.deepEqual((await siteOf(slug)).site.page.testimonials, []);

  const log = await prisma.auditEntry.findMany({ where: { hospitalId }, select: { text: true, details: true } });
  assert.ok(log.some((entry) => entry.text === 'Testimonial deleted'));
  assert.ok(!JSON.stringify(log).includes('heart'));
});

test('the large picture is public only with the page', async () => {
  const { admin, slug } = await newSite();
  const at = `http://localhost:${port()}/api/sites/${slug}/cover`;
  assert.equal((await admin.put('/hospital/website/cover', form('<svg onload="alert(1)"/>'))).status, 400);
  assert.equal((await admin.put('/hospital/website/cover', form(Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)])))).status, 400);
  const { website } = await admin.put('/hospital/website/cover', form(PNG));
  assert.ok(website.coverAt);
  const answer = await fetch(at);
  assert.deepEqual([answer.status, answer.headers.get('content-type'), answer.headers.get('cache-control')], [200, 'image/png', 'public, max-age=86400']);
  await admin.patch('/hospital/website', { isPublished: false });
  assert.equal((await fetch(at)).status, 404);
  await admin.patch('/hospital/website', { isPublished: true });
  assert.equal((await admin.delete('/hospital/website/cover')).website.coverAt, null);
  assert.equal((await fetch(at)).status, 404);
  assert.equal((await fetch(at.replace('cover', 'logo'))).status, 404);
});

test('only the admin works on the page', async () => {
  const { admin, page } = await newSite();
  for (const role of ['DOCTOR', 'RECEPTIONIST', 'ACCOUNTANT']) {
    const { me } = await newStaff(admin, role);
    assert.equal((await me.get('/hospital/website')).status, 403);
    assert.equal((await me.put('/hospital/website', page)).status, 403);
    assert.equal((await me.post('/hospital/website/faqs', { question: 'Mine', answer: 'Mine' })).status, 403);
  }
});

test('a sign-in moves to the hospital’s address once, and ends at the old one', async () => {
  const { admin } = await newHospital();
  const { ticket } = await admin.post('/auth/move');
  const there = browser();
  const arrived = await there.post('/auth/arrive', { ticket });
  assert.equal(arrived.status, 200);
  assert.equal(arrived.hospital.id, (await there.get('/auth/check-auth')).hospital.id);
  assert.equal((await admin.get('/auth/check-auth')).status, 401, 'the old cookie names nothing any more');
  assert.equal((await browser().post('/auth/arrive', { ticket })).code, 'SIGN_IN_AGAIN', 'a second time');
  assert.equal((await browser().post('/auth/move')).status, 401);

  // Only a ticket made for this, and only for a minute
  const sid = jwt.decode(there.cookie.split('=')[1]).sid;
  const sign = (content, options) => jwt.sign(content, env.auth.jwtSecret, options);
  for (const wrong of [undefined, 'x', there.cookie.split('=')[1], sign({ purpose: 'two-step', sid }), sign({ purpose: 'move', sid }, { expiresIn: -1 }), jwt.sign({ purpose: 'move', sid }, 'another key')]) {
    assert.equal((await browser().post('/auth/arrive', { ticket: wrong })).status, 400);
  }
  assert.equal((await there.get('/auth/check-auth')).status, 200);

  const platform = await newSuperAdmin();
  assert.equal((await browser().post('/auth/arrive', { ticket: (await platform.post('/auth/move')).ticket })).user.role, 'SUPER_ADMIN');
});

test('two that arrive with one ticket at once: one gets in', async () => {
  const { admin } = await newHospital();
  const { ticket } = await admin.post('/auth/move');
  const answers = await Promise.all([1, 2, 3, 4].map(() => browser().post('/auth/arrive', { ticket })));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 400, 400, 400]);
});

let extra;
const port = () => extra.address().port;
before(async () => {
  extra = app.listen(0);
  await new Promise((resolve) => extra.once('listening', resolve));
});
after(() => extra.close());

/** Signing out, as the browser would send it from a page at `origin` to the API at `host`. */
const askFrom = (origin, host) =>
  new Promise((resolve, reject) => {
    const request = http.request({ port: port(), method: 'POST', path: '/api/auth/logout', headers: { Host: host, Origin: origin } }, (response) => resolve(response.resume().statusCode));
    request.on('error', reject).end();
  });

test('a hospital’s page changes things only at its own address', async () => {
  const site = new URL(env.clientUrl).host;
  assert.equal(await askFrom(`http://star.${site}`, `star.${site}`), 200);
  assert.equal(await askFrom(env.clientUrl, site), 200);
  assert.equal(await askFrom(`http://star.${site}`, `moon.${site}`), 403);
  assert.equal(await askFrom(`http://star.${site}`, site), 403);
  assert.equal(await askFrom(`https://star.${site}`, `star.${site}`), 403);
  assert.equal(await askFrom('http://star.evil.com', 'star.evil.com'), 403);
  assert.equal(await askFrom(`http://a.b.${site}`, `a.b.${site}`), 403);
});

test('the web server gets certificates for our addresses only', async () => {
  const { slug } = await newSite();
  const { hostname } = new URL(env.clientUrl);
  const ask = async (domain) => (await browser().get(`/site-domain?domain=${domain}`)).status;
  assert.deepEqual(await Promise.all([hostname, `${slug}.${hostname}`, `nobody.${hostname}`, `www.${hostname}`, 'evil.com', ''].map(ask)), [200, 200, 404, 404, 404, 404]);
});
