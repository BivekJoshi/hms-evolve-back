import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** Certificates: written once by a doctor, numbered without gaps, and read by the desk only when the doctor allows it. */

let keys = 0;
const key = () => `paper-${++keys}`;
const dayFrom = (days) => localDay(new Date(Date.now() + days * 24 * 60 * 60 * 1000));

let admin;
let hospitalId;
let desk;
let nurse;
let doctor;
let colleague;

before(async () => {
  await startApp();
  ({ admin, hospitalId } = await newHospital());
  desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  nurse = (await newStaff(admin, 'NURSE')).me;
  doctor = await newDoctor(admin, { name: 'Dr Own' });
  colleague = await newDoctor(admin, { name: 'Dr Other' });
});
after(stopApp);

async function seen(values) {
  const patient = await newPatient(desk, { dateOfBirth: '1990-05-01', ...values });
  await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  const path = `/hospital/records/${patient.id}/certificates`;
  const write = (body, who = doctor.me) => who.post(path, { requestKey: key(), ...body });
  return { patient, path, write };
}
const leave = (values) => ({ kind: 'SICK_LEAVE', fromDay: dayFrom(0), toDay: dayFrom(4), text: 'Secret pneumonia', ...values });

test('numbers follow each other without a gap, also when many are written at once or twice', async () => {
  const { path, write } = await seen();
  const same = leave({ requestKey: key() });
  const answers = await Promise.all([...Array.from({ length: 5 }, () => write(leave())), write(same), write(same)]);
  assert.ok(answers.every((answer) => answer.status === 201), JSON.stringify(answers.map((answer) => answer.message)));
  assert.equal((await write(leave({ toDay: dayFrom(-1) }))).status, 400);
  await write(leave());
  const { rows } = (await doctor.me.get(path)).section;
  assert.deepEqual(rows.map((row) => row.certificateNo), [7, 6, 5, 4, 3, 2, 1]);
  assert.equal(new Set(rows.map((row) => row.code)).size, 7);
});

test('each kind asks for what it needs', async () => {
  const { patient, path, write } = await seen({ name: 'Hari Thapa', address: 'Tansen' });
  for (const body of [{}, { kind: 'NOPE' }, { kind: 'SICK_LEAVE' }, leave({ toDay: dayFrom(500) }), leave({ fromDay: '2083-09-08', toDay: '2083-09-10' }), { kind: 'FIT', fitFor: 'work', fromDay: '2016-12-20' }, { kind: 'FIT' }, { kind: 'OTHER', title: 'x' }, { kind: 'OTHER', text: 'x' }, { kind: 'BIRTH' }]) {
    assert.equal((await write(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await write({ kind: 'BIRTH', babyId: 1 })).status, 404);
  assert.equal((await write({ kind: 'DEATH' })).code, 'NO_DEATH');
  assert.equal((await write({ kind: 'ATTENDED', fromDay: dayFrom(-5) })).code, 'NOT_HERE_THEN');
  const [here] = (await write({ kind: 'ATTENDED' })).section.rows;
  assert.equal(here.fromDay, dayFrom(0));
  await write({ kind: 'OTHER', title: 'To whom it may concern', text: 'Needs a chair' });
  const [fit] = (await write({ kind: 'FIT', fitFor: 'work' })).section.rows;
  assert.deepEqual([fit.fitFor, fit.fromDay, fit.paper.patient.name, fit.paper.doctor.name], ['work', dayFrom(0), 'Hari Thapa', 'Dr Own']);

  // The paper stays as it was when the patient's details change.
  await desk.put(`/hospital/patients/${patient.id}`, { name: 'Hari Bahadur Thapa' });
  assert.equal((await doctor.me.get(path)).section.rows[0].paper.patient.name, 'Hari Thapa');
  for (const who of [desk, nurse, admin]) assert.equal((await write(leave(), who)).status, 403);
  assert.equal((await write(leave(), colleague.me)).status, 404, 'not this doctor’s patient');
});

test('never changed, only cancelled with a reason, and still there', async () => {
  const { path, write } = await seen();
  const { section: { rows: [paper] } } = await write(leave({ othersMayPrint: true }));
  await assert.rejects(prisma.certificate.update({ where: { id: paper.id }, data: { text: 'x' } }), /cannot be changed/);
  await assert.rejects(prisma.certificate.delete({ where: { id: paper.id } }), /cannot be changed/);
  assert.equal((await doctor.me.post(`${path}/${paper.id}/cancel`, {})).status, 400);
  assert.equal((await desk.post(`${path}/${paper.id}/cancel`, { reason: 'x' })).status, 403);
  const { section } = await doctor.me.post(`${path}/${paper.id}/cancel`, { reason: 'Wrong days' });
  assert.deepEqual([section.rows[0].cancelReason, section.rows[0].cancelledBy], ['Wrong days', 'Dr Own']);
  assert.equal((await doctor.me.post(`${path}/${paper.id}/cancel`, { reason: 'x' })).code, 'CANCELLED');
  const opened = await doctor.me.get(`/hospital/certificates/${paper.id}`);
  assert.ok(opened.certificate.cancelledAt, 'still prints, as cancelled');
  // The tick may have been the mistake: the others know that it was cancelled, and no more.
  for (const who of [desk, nurse, admin]) {
    assert.equal((await who.get(`/hospital/certificates/${paper.id}`)).code, 'DOCTORS_ONLY');
    const known = JSON.stringify([await who.get(path), await who.get('/hospital/certificates'), await who.get(`/hospital/certificates/check/${paper.code}`)]);
    assert.ok(!/Secret|Wrong days/.test(known) && known.includes('cancelledAt'));
  }
  assert.ok((await desk.get(`/hospital/certificates/check/${paper.code}`)).certificate.cancelledAt);
});

test('the desk and the nurses see nothing of what a certificate says unless the doctor allows it', async () => {
  const { patient, path, write } = await seen({ name: 'Private Person' });
  const [closed] = (await write(leave())).section.rows;
  const [open] = (await write(leave({ text: 'Rest at home', othersMayPrint: true }))).section.rows;
  for (const who of [desk, nurse, admin]) {
    const { rows, canCertify } = (await who.get(path)).section;
    assert.equal(canCertify, null);
    assert.deepEqual(rows.map((row) => row.mayRead), [true, false]);
    assert.deepEqual([rows[0].kind, rows[0].text, rows[0].paper], ['SICK_LEAVE', undefined, undefined], 'what it says is read by opening it, which is logged');
    assert.deepEqual(Object.keys(rows[1]).sort(), ['cancelledAt', 'certificateNo', 'createdAt', 'id', 'issuedBy', 'mayRead', 'patient']);
    const list = await who.get('/hospital/certificates?search=Private');
    assert.deepEqual(list.rows.map((row) => [row.id, row.kind]), [[open.id, 'SICK_LEAVE'], [closed.id, undefined]]);
    assert.equal((await who.get(`/hospital/certificates/${closed.id}`)).code, 'DOCTORS_ONLY');
    const { certificate, hospital } = await who.get(`/hospital/certificates/${open.id}`);
    assert.equal(certificate.text, 'Rest at home');
    assert.ok(hospital.name);
    const { section } = await who.get(`/hospital/records/${patient.id}/timeline`);
    assert.equal(section.entries.filter((entry) => entry.kind === 'CERTIFICATE').length, 1);
    const checked = await who.get(`/hospital/certificates/check/${closed.code}`);
    assert.deepEqual([checked.certificate.patient.name, checked.certificate.issuedBy, checked.certificate.kind], ['Private Person', 'Dr Own', undefined]);
    assert.ok(!JSON.stringify([rows, list, section, checked]).includes('Secret'));
  }
});

test('a paper is looked up by its code, in this hospital and signed in', async () => {
  const { write } = await seen();
  const [paper] = (await write(leave())).section.rows;
  const typed = `${paper.code.slice(0, 4).toLowerCase()}-${paper.code.slice(4)}`;
  const mine = await doctor.me.get(`/hospital/certificates/check/${typed}`);
  assert.equal(mine.certificate.certificateNo, paper.certificateNo);
  assert.equal((await doctor.me.get('/hospital/certificates/check/22222222')).status, 404);
  assert.equal((await doctor.me.get('/hospital/certificates/check/nonsense!')).status, 404);
  const forColleague = (await colleague.me.get(`/hospital/certificates/check/${paper.code}`)).certificate;
  assert.deepEqual([forColleague.mayRead, forColleague.patient.canOpen, forColleague.text], [false, false, undefined]);
  assert.equal((await colleague.me.get(`/hospital/certificates/${paper.id}`)).status, 404);
  const { admin: stranger } = await newHospital();
  assert.equal((await stranger.get(`/hospital/certificates/check/${paper.code}`)).status, 404);
  const lab = (await newStaff(admin, 'LAB_TECHNICIAN')).me;
  assert.equal((await lab.get(`/hospital/certificates/check/${paper.code}`)).status, 403);

  const log = (await admin.get('/hospital/audit?kind=OPENED&pageSize=100')).rows.map((entry) => entry.text);
  assert.ok(log.includes('Checked a certificate by its code'));
});

test('a birth and a death are certified from what is on record, and say so when that changed', async () => {
  const { patient: mother, path, write } = await seen({ name: 'Maya Gurung' });
  const record = `/hospital/records/${mother.id}`;
  const { section: { pregnancies: [{ id }] } } = await nurse.post(`${record}/maternity`, { lastPeriodOn: dayFrom(-275), requestKey: key() });
  const birth = { bornAt: new Date(Date.now() - 60_000).toISOString(), way: 'NORMAL', deliveredBy: 'x', babies: [{ sex: 'MALE', isAlive: true, weight: 3000 }, { sex: 'MALE', isAlive: false }] };
  const { section: { pregnancies: [{ birth: written }] } } = await nurse.post(`${record}/maternity/${id}/births`, { ...birth, requestKey: key() });
  const [alive, still] = written.babies;
  const { canCertify } = (await doctor.me.get(path)).section;
  assert.deepEqual([canCertify.babies.map((row) => row.id), canCertify.death, canCertify.isHereToday], [[alive.id], false, true]);
  assert.equal((await write({ kind: 'BIRTH', babyId: still.id })).status, 404);
  const [paper] = (await write({ kind: 'BIRTH', babyId: alive.id })).section.rows;
  assert.deepEqual([paper.paper.birth.motherName, paper.paper.birth.sex, paper.paper.birth.childName, paper.isOutdated], ['Maya Gurung', 'MALE', null, false]);

  // From the baby's own page as well, with its name.
  const { section: { pregnancies: [{ birth: { babies: [{ patient: child }] } }] } } = await nurse.post(`${record}/babies/${alive.id}/register`, { name: 'Baby of Maya Gurung' });
  const own = await doctor.me.post(`/hospital/records/${child.id}/certificates`, { kind: 'BIRTH', babyId: alive.id, requestKey: key() });
  assert.equal(own.section.rows[0].paper.birth.childName, 'Baby of Maya Gurung');
  await nurse.post(`${record}/maternity/${id}/births/${written.id}/correct`, { ...birth, reason: 'Misread', requestKey: key() });
  assert.equal((await doctor.me.get(path)).section.rows[0].isOutdated, true);
  const inHand = (await desk.get(`/hospital/certificates/check/${paper.code}`)).certificate;
  assert.deepEqual([inHand.mayRead, inHand.isOutdated], [false, true], 'the desk hears it too');

  await doctor.me.post(`${record}/death`, { diedAt: new Date(Date.now() - 1000).toISOString(), place: 'HERE', cause: 'Secret cause' });
  const [without] = (await write({ kind: 'DEATH' })).section.rows;
  assert.equal(without.paper.death.cause, null);
  const [withCause] = (await write({ kind: 'DEATH', withCause: true })).section.rows;
  assert.equal(withCause.paper.death.cause, 'Secret cause');
  await doctor.me.post(`${record}/death/cancel`, { reason: 'Wrong record' });
  assert.equal((await doctor.me.get(path)).section.rows[0].isOutdated, true);
  assert.equal(await prisma.certificate.count({ where: { hospitalId, patientId: mother.id } }), 3);
});

test('whoever wrote a certificate can take it back, also when the patient is no longer theirs', async () => {
  const { patient, path } = await seen({ name: 'Gone Home' });
  await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: colleague.id });
  const [paper] = (await colleague.me.post(path, leave({ requestKey: key() }))).section.rows;
  await prisma.appointment.updateMany({ where: { patientId: patient.id, doctorId: colleague.id }, data: { status: 'CANCELLED' } });
  assert.equal((await colleague.me.get(path)).status, 404);
  const row = (await colleague.me.get('/hospital/certificates?search=Gone')).rows[0];
  assert.deepEqual([row.id, row.mayCancel, row.patient.canOpen], [paper.id, true, false]);
  const stranger = await newDoctor(admin, { name: 'Dr Stranger' });
  assert.equal((await stranger.me.post(`/hospital/certificates/${paper.id}/cancel`, { reason: 'x' })).status, 404);
  const { certificate } = await colleague.me.post(`/hospital/certificates/${paper.id}/cancel`, { reason: '300 days, not 3' });
  assert.deepEqual([certificate.cancelReason, certificate.mayCancel], ['300 days, not 3', false]);
});

test('the same form again with other words is not answered as saved', async () => {
  const { write } = await seen();
  const other = await seen();
  const body = leave({ requestKey: key() });
  assert.equal((await write(body)).status, 201);
  assert.equal((await write(body)).status, 201);
  assert.equal((await write({ ...body, toDay: dayFrom(9) })).code, 'SAVED_BEFORE');
  assert.equal((await other.write(body)).code, 'SAVED_BEFORE', 'nor for another patient');
});
