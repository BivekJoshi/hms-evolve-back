import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { dueFrom, weekOn } from '../src/utils/pregnancy.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** A pregnancy from its first check-up to the baby's own page. */

const DAY = 24 * 60 * 60 * 1000;
let keys = 0;
const key = () => `birth-${++keys}`;
const dayFrom = (days) => localDay(new Date(Date.now() + days * DAY));
const ago = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();

let admin;
let hospitalId;
let desk;
let nurse;
let doctor;
let colleague;
let bedId;

before(async () => {
  await startApp();
  ({ admin, hospitalId } = await newHospital());
  desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  nurse = (await newStaff(admin, 'NURSE', 'Nurse Mina')).me;
  doctor = await newDoctor(admin, { name: 'Dr Gita' });
  colleague = await newDoctor(admin, { name: 'Dr Other' });
  const { wards } = await admin.post('/hospital/wards', { name: 'Maternity', dailyPrice: 0, bedCount: 2 });
  bedId = wards[0].beds[0].id;
});
after(stopApp);

async function seen(values) {
  const patient = await newPatient(desk, { dateOfBirth: '1998-05-01', phone: `98${String(10_000_000 + ++keys)}`, address: 'Butwal', ...values });
  await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  return { patient, path: `/hospital/records/${patient.id}` };
}
const first = ({ section }) => section?.pregnancies[0];
async function pregnant(values, facts = { lastPeriodOn: dayFrom(-270) }) {
  const { patient, path } = await seen(values);
  const pregnancy = first(await nurse.post(`${path}/maternity`, { ...facts, requestKey: key() }));
  return { patient, path, pregnancy, at: `${path}/maternity/${pregnancy.id}` };
}
const baby = (values) => ({ sex: 'FEMALE', isAlive: true, weight: 3100, length: 49.5, headSize: 34, apgar1: 8, apgar5: 9, apgar10: 10, ...values });
const birth = (values) => ({ bornAt: ago(30), way: 'NORMAL', deliveredBy: 'Nurse Mina', bloodLossMl: 200, babies: [baby()], requestKey: key(), ...values });

test('the due day is 280 days after the last period, and a scan counts more', () => {
  assert.equal(dueFrom({ lastPeriodOn: '2026-01-01' }), '2026-10-08');
  assert.equal(dueFrom({ lastPeriodOn: '2026-01-01', scanDueOn: '2026-10-15' }), '2026-10-15');
  assert.equal(dueFrom({}), null);
  assert.deepEqual(weekOn('2026-10-08', '2026-01-01'), { weeks: 0, days: 0 });
  assert.deepEqual(weekOn('2026-10-08', '2026-10-08'), { weeks: 40, days: 0 });
  assert.deepEqual(weekOn('2026-10-08', '2026-10-10'), { weeks: 40, days: 2 });
  assert.equal(weekOn('2026-10-08', '2025-12-31'), null);
  assert.equal(weekOn(null, '2026-01-01'), null);
});

test('one open pregnancy for each patient, with facts that are written anew and never changed', async () => {
  const { patient, path } = await seen();
  const start = (body, who = nurse) => who.post(`${path}/maternity`, { requestKey: key(), ...body });
  assert.equal((await start({})).status, 400, 'no date, and nobody said it is unknown');
  assert.equal((await start({ lastPeriodOn: dayFrom(1) })).status, 400);
  assert.equal((await start({ lastPeriodOn: dayFrom(-400) })).status, 400);
  assert.equal((await start({ scanDueOn: dayFrom(300) })).status, 400, 'would not have begun');
  assert.equal((await start({ scanOn: dayFrom(-3), lastPeriodOn: dayFrom(-60) })).status, 400, 'a scan without its date');
  const body = { lastPeriodOn: dayFrom(-70), pregnanciesBefore: 2, birthsBefore: 1, livingChildren: 1, risks: 'High pressure last time', requestKey: key() };
  const started = first(await start(body));
  assert.deepEqual([started.dueOn, started.dueBy, started.week, started.facts.birthsBefore], [dayFrom(210), 'PERIOD', { weeks: 10, days: 0 }, 1]);
  assert.equal((await start(body)).section.pregnancies.length, 1, 'sent twice');
  assert.equal((await start({ lastPeriodOn: dayFrom(-70) })).code, 'ALREADY_PREGNANT');
  await assert.rejects(prisma.pregnancy.create({ data: { hospitalId, patientId: patient.id, requestKey: key(), startedById: doctor.id } }), /Unique constraint/);

  const at = `${path}/maternity/${started.id}`;
  assert.equal((await nurse.post(`${at}/facts`, { scanDueOn: dayFrom(203) })).status, 400, 'says why');
  const changed = first(await nurse.post(`${at}/facts`, { ...body, scanDueOn: dayFrom(203), scanOn: dayFrom(0), babies: 2, reason: 'First scan' }));
  assert.deepEqual([changed.dueOn, changed.dueBy, changed.week.weeks, changed.facts.babies], [dayFrom(203), 'SCAN', 11, 2]);
  assert.deepEqual([changed.earlierFacts.length, changed.earlierFacts[0].scanDueOn, changed.facts.reason], [1, null, 'First scan']);
  await assert.rejects(prisma.pregnancyFacts.updateMany({ where: { pregnancyId: started.id }, data: { risks: 'x' } }), /cannot be changed/);
  await assert.rejects(prisma.pregnancy.delete({ where: { id: started.id } }), /cannot be changed|Foreign key/);

  const { record } = await doctor.me.get(path);
  assert.deepEqual(record.health.pregnancy, { dueOn: dayFrom(203), week: changed.week });
  assert.equal((await start({ lastPeriodOn: dayFrom(-70) }, admin)).status, 403);
  const { path: his } = await seen({ gender: 'MALE' });
  assert.equal((await nurse.post(`${his}/maternity`, { lastPeriodOn: dayFrom(-70), requestKey: key() })).code, 'NOT_A_WOMAN');
  const { path: unknown } = await seen();
  const noDates = first(await nurse.post(`${unknown}/maternity`, { datesUnknown: true, requestKey: key() }));
  assert.deepEqual([noDates.dueOn, noDates.week, noDates.dueBy], [null, null, null]);
});

test('only nurses and the patient’s doctors read it: the desk and the admin learn nothing', async () => {
  const { patient, path } = await pregnant({ name: 'Quiet Mother' }, { lastPeriodOn: dayFrom(-100), risks: 'Secret risk' });
  for (const who of [desk, admin]) {
    assert.equal((await who.get(`${path}/maternity`)).status, 403);
    assert.equal((await who.get('/hospital/maternity')).status, 403);
    const { record } = await who.get(path);
    assert.equal(record.health, null);
    assert.ok(!/pregnan|Secret/i.test(JSON.stringify(record)));
    const { section } = await who.get(`${path}/timeline`);
    assert.ok(!section.entries.some((entry) => entry.kind === 'MATERNITY'));
    assert.ok(section.hidden.includes('MATERNITY'));
  }
  assert.equal((await colleague.me.get(`${path}/maternity`)).status, 404, 'not this doctor’s patient');

  // Nor from the audit log: neither the words nor the addresses say it.
  const { id } = first(await nurse.get(`${path}/maternity`));
  await nurse.post(`${path}/maternity/${id}/end`, { endedAs: 'ENDED', note: 'Her choice' });
  await nurse.post(`${path}/notes`, { text: 'Slept well', kind: 'NURSING', requestKey: key() });
  const { rows } = await admin.get(`/hospital/audit?patientId=${patient.id}&pageSize=100`);
  assert.ok(rows.filter((row) => row.text === 'Wrote in the record').length >= 2);
  assert.ok(!/pregnan|maternity|\bbirth\b|choice/i.test(JSON.stringify(rows)));
  await nurse.post(`${path}/maternity/${id}/reopen`, { reason: 'x' });
  const names = async (who) => JSON.stringify((await who.get('/hospital/maternity?search=Quiet')).rows.map((row) => row.patient.id));
  assert.equal(await names(nurse), `[${patient.id}]`);
  assert.equal(await names(doctor.me), `[${patient.id}]`);
  assert.equal(await names(colleague.me), '[]');
});

test('a check-up shares its readings with the record, and the lists follow', async () => {
  const { patient, path, at, pregnancy } = await pregnant({ name: 'Check Mother' }, { lastPeriodOn: dayFrom(-196) });
  assert.equal((await nurse.post(`${at}/checks`, { requestKey: key() })).status, 400, 'nothing found');
  assert.equal((await nurse.post(`${at}/checks`, { heartbeat: 1400, requestKey: key() })).status, 400);
  assert.equal((await nurse.post(`${at}/checks`, { systolic: 120, requestKey: key() })).status, 400, 'both numbers');
  assert.equal((await nurse.post(`${at}/checks`, { note: 'x', nextOn: dayFrom(400), requestKey: key() })).status, 400, 'a wrong year');
  const body = { weight: 58.5, systolic: 118, diastolic: 76, fundalHeight: 27.5, heartbeat: 142, position: 'HEAD_DOWN', note: 'Well', nextOn: dayFrom(14), requestKey: key() };
  await nurse.post(`${at}/checks`, body);
  const { checks, nextCheckOn } = first(await nurse.post(`${at}/checks`, body));
  assert.equal(checks.length, 1, 'sent twice');
  assert.deepEqual([checks[0].week, checks[0].vitals.systolic, checks[0].fundalHeight, nextCheckOn], [{ weeks: 28, days: 0 }, 118, 27.5, dayFrom(14)]);
  const { rows: [reading] } = (await nurse.get(`${path}/readings`)).section;
  assert.deepEqual([reading.weight, reading.systolic], [58.5, 118]);
  await nurse.post(`${path}/readings/${reading.id}/correct`, { weight: 59, systolic: 128, diastolic: 76, reason: 'Misread' });
  assert.equal(first(await nurse.get(`${path}/maternity`)).checks[0].vitals.systolic, 128, 'the reading that counts');

  const inList = async (list) => (await nurse.get(`/hospital/maternity?list=${list}&search=Check`)).rows.map((row) => row.id);
  assert.deepEqual([await inList('FOLLOWED'), await inList('OVERDUE'), await inList('DUE_SOON')], [[pregnancy.id], [], []]);
  await prisma.pregnancy.update({ where: { id: pregnancy.id }, data: { nextCheckOn: new Date(Date.now() - 3 * DAY) } });
  assert.deepEqual(await inList('OVERDUE'), [pregnancy.id]);

  // Crossed out it stays to be seen, and its next day no longer counts.
  const crossed = first(await nurse.post(`${at}/checks/${checks[0].id}/cancel`, { reason: 'Wrong patient' }));
  assert.deepEqual([crossed.checks[0].cancelReason, crossed.nextCheckOn], ['Wrong patient', null]);
  assert.equal((await nurse.post(`${at}/checks/${checks[0].id}/cancel`, { reason: 'x' })).status, 404);
  await assert.rejects(prisma.pregnancyCheck.update({ where: { id: checks[0].id }, data: { note: 'x' } }), /cannot be changed/);
  await nurse.post(`${at}/facts`, { scanDueOn: dayFrom(30), reason: 'Scan' });
  assert.deepEqual(await inList('DUE_SOON'), [pregnancy.id]);
  const { counts } = await nurse.get('/hospital/maternity?list=DUE_SOON');
  assert.ok(counts.DUE_SOON >= 1 && counts.FOLLOWED >= counts.DUE_SOON);

  const { path: other } = await seen();
  assert.equal((await nurse.post(`${other}/maternity/${pregnancy.id}/checks`, { note: 'x', requestKey: key() })).status, 404, 'another patient’s');
  await doctor.me.post(`${path}/death`, { diedAt: ago(1), place: 'HERE', cause: 'Bleeding' });
  assert.deepEqual(await inList('FOLLOWED'), [], 'nobody waits for the check-up of someone who died');
  assert.equal((await doctor.me.post(`${at}/checks`, { note: 'x', requestKey: key() })).code, 'PATIENT_DIED');
  assert.equal(patient.name, 'Check Mother');
});

test('labour is written by the time it was seen, also after the birth but not for a time after it', async () => {
  const { at } = await pregnant();
  const see = (body) => nurse.post(`${at}/labour`, { requestKey: key(), ...body });
  assert.equal((await see({})).status, 400);
  assert.equal((await see({ dilatation: 11 })).status, 400);
  assert.equal((await see({ dilatation: 4, takenAt: ago(-60) })).status, 400);
  assert.equal((await see({ dilatation: 4, takenAt: ago(60 * 24 * 10) })).status, 400);
  await see({ dilatation: 6, contractions: 4, contractionSeconds: 45, heartbeat: 140, pulse: 88, systolic: 120, diastolic: 80, waters: 'CLEAR', takenAt: ago(60) });
  const twice = { dilatation: 0, takenAt: ago(180), requestKey: key() };
  await see(twice);
  const { labour } = first(await see(twice));
  assert.deepEqual(labour.map((row) => row.dilatation), [0, 6], 'the oldest first; none yet is a number too');
  const crossed = first(await nurse.post(`${at}/labour/${labour[0].id}/cancel`, { reason: 'Slip' })).labour;
  assert.equal(crossed[0].cancelReason, 'Slip');
  await assert.rejects(prisma.labourReading.update({ where: { id: labour[1].id }, data: { dilatation: 9 } }), /cannot be changed/);

  assert.equal((await nurse.post(`${at}/births`, birth({ bornAt: ago(20) }))).status, 201);
  assert.equal((await see({ dilatation: 10, takenAt: ago(30) })).status, 201, 'written up afterwards');
  assert.equal((await see({ dilatation: 10, takenAt: ago(5) })).status, 400);
});

test('twins: one birth, two babies, each registered once and linked both ways', async () => {
  const { patient: mother, path, at } = await pregnant({ name: 'Sita Rai' });
  const post = (body) => nurse.post(`${at}/births`, body);
  assert.equal((await post(birth({ babies: [] }))).status, 400);
  assert.equal((await post(birth({ babies: [{ sex: 'MALE' }] }))).status, 400, 'alive or not is always said');
  assert.equal((await post(birth({ babies: [baby({ apgar1: 11 })] }))).status, 400);
  assert.equal((await post(birth({ bornAt: ago(-5) }))).status, 400);
  assert.equal((await post(birth({ bornAt: new Date(Date.now() - 300 * DAY).toISOString() }))).status, 400, 'before it began');
  const twins = birth({ bornAt: ago(40), babies: [baby(), baby({ sex: 'MALE', weight: 2600, bornAt: ago(25) })] });
  const [once, twice] = await Promise.all([post(twins), post(twins)]);
  assert.deepEqual([once.status, twice.status], [201, 201]);
  assert.equal(await prisma.birth.count({ where: { pregnancy: { patientId: mother.id } } }), 1);
  const ended = first(await nurse.get(`${path}/maternity`));
  assert.deepEqual([ended.endedAs, ended.endedOn, ended.birth.babies.length], ['BIRTH', localDay(new Date(ended.birth.bornAt)), 2]);
  assert.equal((await post(birth())).code, 'ALREADY_BORN');
  assert.equal((await nurse.post(`${at}/checks`, { note: 'x', requestKey: key() })).code, 'PREGNANCY_ENDED');
  assert.equal((await nurse.post(`${at}/end`, { endedAs: 'MOVED' })).code, 'PREGNANCY_ENDED');
  await assert.rejects(prisma.birth.update({ where: { id: ended.birth.id }, data: { way: 'FORCEPS' } }), /cannot be changed/);

  const [girl, boy] = ended.birth.babies;
  const register = (id, name) => nurse.post(`${path}/babies/${id}/register`, { name });
  const tries = await Promise.all([register(girl.id, 'Baby 1 of Sita Rai'), register(girl.id, 'Baby 1 of Sita Rai')]);
  assert.deepEqual(tries.map((answer) => answer.status).sort(), [201, 409]);
  assert.equal((await register(boy.id, 'Baby 1 of Sita Rai')).status, 409, 'twins need names that differ');
  const { section } = await register(boy.id, 'Baby 2 of Sita Rai');
  const [first1, second] = section.pregnancies[0].birth.babies.map((row) => row.patient);
  assert.deepEqual([first1.name, second.name], ['Baby 1 of Sita Rai', 'Baby 2 of Sita Rai']);

  const son = `/hospital/records/${second.id}`;
  for (const who of [nurse, doctor.me]) {
    const { record } = await who.get(son);
    assert.deepEqual([record.patient.gender, record.patient.dateOfBirth, record.patient.phone, record.patient.address], ['MALE', localDay(new Date(boy.bornAt)), mother.phone, 'Butwal']);
    assert.equal(record.health.mother.id, mother.id);
    assert.deepEqual(record.contacts.map((contact) => [contact.name, contact.relation]), [['Sita Rai', 'Mother']]);
  }
  assert.equal((await colleague.me.get(son)).status, 404, 'a baby is open to whoever has the mother');
  assert.deepEqual((await nurse.get(path)).record.health.children.map((child) => child.id), [first1.id, second.id]);
  const forDesk = await desk.get(son);
  assert.equal(forDesk.status, 200);
  assert.ok(!JSON.stringify(forDesk).includes(`"mother"`));

  // Notes from either page are the same notes. Vaccinations are the usual ones, on the baby's own page.
  await nurse.post(`${path}/babies/${boy.id}/notes`, { kind: 'FEEDING', text: 'Breast, 15 minutes', requestKey: key() });
  const note = { kind: 'CHECK', text: 'Cord clean', weight: 2550, requestKey: key() };
  await nurse.post(`${son}/babies/${boy.id}/notes`, note);
  const { born } = (await nurse.post(`${son}/babies/${boy.id}/notes`, note)).section;
  assert.deepEqual([born.notes.map((row) => row.text), born.bornTogether, born.mother.canOpen], [['Cord clean', 'Breast, 15 minutes'], 2, true]);
  assert.equal(first(await nurse.get(`${path}/maternity`)).birth.babies[1].notes.length, 2);
  assert.equal((await nurse.post(`${son}/babies/${girl.id}/notes`, note)).status, 404, 'not the other twin’s');
  assert.equal((await nurse.post(`${son}/vaccinations`, { vaccine: 'BCG', givenOn: dayFrom(0), givenHere: true })).status, 201);
  await assert.rejects(prisma.babyNote.deleteMany({ where: { pregnancyId: ended.id } }), /cannot be changed/);

  // A doctor who sees only the child learns who the mother is, and can't open her record.
  await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: second.id, doctorId: colleague.id });
  const { health } = (await colleague.me.get(son)).record;
  assert.deepEqual([health.mother.name, health.mother.canOpen], ['Sita Rai', false]);
  assert.equal((await colleague.me.get(`${son}/maternity`)).section.born.mother.canOpen, false);
  assert.equal((await colleague.me.get(path)).status, 404);
  assert.equal((await nurse.get(son)).record.health.mother.canOpen, true);

  const kinds = async (who, where) => (await who.get(`${where}/timeline`)).section.entries.filter((entry) => entry.kind === 'MATERNITY').map((entry) => entry.code);
  assert.deepEqual((await kinds(nurse, path)).sort(), ['BIRTH', 'STARTED']);
  assert.deepEqual(await kinds(nurse, son), ['BORN']);

  // Put right: the babies keep their pages and notes, and what stood there first can still be read.
  const fix = (values) => nurse.post(`${at}/births/${ended.birth.id}/correct`, { ...twins, requestKey: key(), reason: 'Weight misread', ...values });
  assert.equal((await fix({ babies: [baby()] })).code, 'BABY_REGISTERED', 'one left out');
  assert.equal((await fix({ babies: [baby(), baby({ isAlive: false })] })).code, 'BABY_REGISTERED');
  assert.equal((await nurse.post(`${at}/births/${ended.birth.id}/cancel`, { reason: 'x' })).code, 'BABY_REGISTERED');
  const right = first(await fix({ way: 'VACUUM', babies: [baby({ weight: 3000 }), twins.babies[1]] }));
  assert.deepEqual([right.birth.way, right.birth.babies[0].weight, right.birth.babies[1].patient.id, right.birth.babies[1].notes.length], ['VACUUM', 3000, second.id, 2]);
  assert.deepEqual([right.earlierBirths.length, right.earlierBirths[0].cancelReason, right.earlierBirths[0].babies[0].weight], [1, 'Weight misread', 3100]);
  assert.equal((await fix({})).code, 'BIRTH_CHANGED');
  assert.equal((await nurse.get(son)).record.health.mother.id, mother.id);
});

test('a stillborn baby is never a patient, and a mother who died can still have a birth written down', async () => {
  const { path, at } = await pregnant();
  await doctor.me.post(`${path}/death`, { diedAt: ago(10), place: 'HERE', cause: 'Bleeding' });
  const { birth: written } = first(await doctor.me.post(`${at}/births`, birth({ way: 'CAESAREAN_URGENT', babies: [baby({ isAlive: false, apgar1: null, apgar5: null, apgar10: null })] })));
  const { id } = written.babies[0];
  assert.equal((await doctor.me.post(`${path}/babies/${id}/register`, { name: 'x' })).code, 'STILLBORN');
  assert.equal((await doctor.me.post(`${path}/babies/${id}/notes`, { kind: 'OTHER', text: 'x', requestKey: key() })).code, 'STILLBORN');
  await assert.rejects(prisma.$executeRaw`UPDATE babies SET patient_id = 1, registered_at = now(), registered_by_id = 1 WHERE id = ${id}`, /babies_valid/);
});

test('a pregnancy ends without a birth here, and goes on again when that was a mistake', async () => {
  const { path, at, pregnancy } = await pregnant({ name: 'Moving Mother' }, { lastPeriodOn: dayFrom(-90) });
  assert.equal((await nurse.post(`${at}/end`, {})).status, 400);
  assert.equal((await nurse.post(`${at}/end`, { endedAs: 'MISTAKE' })).status, 400, 'says what was wrong');
  assert.equal((await nurse.post(`${at}/end`, { endedAs: 'MISCARRIAGE', day: dayFrom(-120) })).status, 400);
  assert.equal((await nurse.post(`${at}/reopen`, { reason: 'x' })).code, 'NOT_ENDED');
  const ended = first(await nurse.post(`${at}/end`, { endedAs: 'MOVED', note: 'To Bir Hospital' }));
  assert.deepEqual([ended.endedAs, ended.ending.note, ended.nextCheckOn], ['MOVED', 'To Bir Hospital', null]);
  assert.deepEqual((await nurse.get('/hospital/maternity?list=ENDED&search=Moving')).rows.map((row) => row.endedAs), ['MOVED']);
  assert.equal((await nurse.post(`${at}/labour`, { dilatation: 3, requestKey: key() })).code, 'PREGNANCY_ENDED');

  const again = first(await nurse.post(`${at}/reopen`, { reason: 'She came back' }));
  assert.deepEqual([again.endedAs, again.earlierEndings[0].cancelReason], [null, 'She came back']);
  await nurse.post(`${at}/end`, { endedAs: 'MISTAKE', note: 'Wrong patient' });
  assert.deepEqual((await nurse.get(`${path}/timeline`)).section.entries.filter((entry) => entry.kind === 'MATERNITY'), []);
  assert.deepEqual((await nurse.get('/hospital/maternity?list=ENDED&search=Moving')).rows, []);
  const next = first(await nurse.post(`${path}/maternity`, { lastPeriodOn: dayFrom(-40), requestKey: key() }));
  assert.notEqual(next.id, pregnancy.id);
  assert.equal((await nurse.post(`${at}/reopen`, { reason: 'x' })).code, 'ALREADY_PREGNANT');

  // A birth in the wrong record is taken back, and the pregnancy goes on.
  const later = `${path}/maternity/${next.id}`;
  const { birth: wrong } = first(await nurse.post(`${later}/births`, birth({ bornAt: ago(5) })));
  assert.equal((await nurse.post(`${later}/reopen`, { reason: 'x' })).code, 'ALREADY_BORN');
  const goesOn = first(await nurse.post(`${later}/births/${wrong.id}/cancel`, { reason: 'Wrong record' }));
  assert.deepEqual([goesOn.endedOn, goesOn.birth, goesOn.earlierBirths.length], [null, null, 1]);
});

test('during a stay the readings of a check-up belong to the stay, and the visit says that she is pregnant', async () => {
  const { patient, at } = await pregnant();
  const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId });
  await nurse.post(`${at}/checks`, { systolic: 121, diastolic: 80, requestKey: key() });
  assert.equal((await nurse.get(`/hospital/admissions/${admission.id}`)).admission.care.vitals[0].systolic, 121);
  const { id } = await prisma.appointment.findFirst({ where: { patientId: patient.id } });
  assert.equal((await doctor.me.get(`/hospital/appointments/${id}/visit`)).visit.pregnancy.week.weeks, 38);
});

const born = async (values, more) => {
  const mother = await pregnant(values);
  const section = await nurse.post(`${mother.at}/births`, birth(more));
  return { ...mother, birth: first(section).birth, babies: first(section).birth.babies };
};
const register = ({ path }, { id }, body) => nurse.post(`${path}/babies/${id}/register`, body);
/** Days go by. Nothing but the clock changes a birth, so the lock on it is lifted for a moment. */
const growOlder = (id, days) =>
  prisma.$transaction([
    prisma.$executeRaw`ALTER TABLE babies DISABLE TRIGGER babies_are_final`,
    prisma.$executeRaw`UPDATE babies SET born_at = born_at - ${days} * interval '1 day' WHERE id = ${id}`,
    prisma.$executeRaw`ALTER TABLE babies ENABLE TRIGGER babies_are_final`,
  ]);

test('a child that is no longer newborn is not open to whoever has the mother', async () => {
  const mother = await born({ name: 'Rita Older' }, { complications: 'Mother has HIV' });
  const [{ patient: child }] = first(await register(mother, mother.babies[0], { name: 'Asha Older' })).birth.babies;
  assert.equal(child.canOpen, true);
  const page = `/hospital/records/${child.id}`;
  assert.equal((await doctor.me.get(page)).status, 200);
  await growOlder(mother.babies[0].id, 41);
  assert.equal((await doctor.me.get(page)).status, 200);
  await growOlder(mother.babies[0].id, 2);
  for (const who of [doctor.me, nurse]) assert.equal((await who.get(page)).status, 404);
  assert.deepEqual((await doctor.me.get(mother.path)).record.health.children.map((row) => [row.name, row.canOpen]), [['Asha Older', false]]);
  const [row] = first(await nurse.get(`${mother.path}/maternity`)).birth.babies;
  assert.deepEqual([row.patient.canOpen, row.isNewborn], [false, false]);
  assert.equal((await nurse.post(`${mother.path}/babies/${row.id}/notes`, { kind: 'OTHER', text: 'x', requestKey: key() })).code, 'NOT_NEWBORN');

  // Whoever has only the child does not read what was written about the mother.
  await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: child.id, doctorId: colleague.id });
  const { section } = await colleague.me.get(`${page}/maternity`);
  assert.deepEqual([section.born.complications, section.born.mother.canOpen], [null, false]);
});

test('facts, an end and a form are never written over what somebody else wrote since', async () => {
  const { path, at, pregnancy } = await pregnant();
  const facts = (body) => nurse.post(`${at}/facts`, { lastPeriodOn: dayFrom(-270), factsId: pregnancy.facts.id, reason: 'x', ...body });
  const mine = await facts({ risks: 'Placenta over the way out', scanDueOn: dayFrom(20) });
  assert.equal(mine.status, 201);
  assert.equal((await facts({ birthsBefore: 2 })).code, 'FACTS_CHANGED');
  assert.equal((await facts({ risks: 'Placenta over the way out', scanDueOn: dayFrom(20) })).status, 201, 'the same words sent twice');
  assert.equal(first(await nurse.get(`${path}/maternity`)).earlierFacts.length, 1);

  const { ending } = first(await nurse.post(`${at}/end`, { endedAs: 'MOVED' }));
  await nurse.post(`${at}/reopen`, { reason: 'Back', endingId: ending.id });
  await nurse.post(`${at}/end`, { endedAs: 'MISCARRIAGE' });
  assert.equal((await nurse.post(`${at}/reopen`, { reason: 'Back', endingId: ending.id })).code, 'END_CHANGED');

  const { at: other } = await pregnant();
  const check = { systolic: 120, diastolic: 80, note: 'Well', requestKey: key() };
  assert.deepEqual([(await nurse.post(`${other}/checks`, check)).status, (await nurse.post(`${other}/checks`, check)).status], [201, 201]);
  assert.equal((await nurse.post(`${other}/checks`, { ...check, systolic: 170 })).code, 'SAVED_BEFORE');
  const labour = { dilatation: 4, requestKey: key() };
  assert.deepEqual([(await nurse.post(`${other}/labour`, labour)).status, (await nurse.post(`${other}/labour`, labour)).status], [201, 201]);
  const saved = birth();
  assert.deepEqual([(await nurse.post(`${other}/births`, saved)).status, (await nurse.post(`${other}/births`, saved)).status], [201, 201]);
  assert.equal((await nurse.post(`${other}/births`, { ...saved, babies: [baby({ weight: 1300 })] })).code, 'SAVED_BEFORE');
});

test('the readings of a check-up that was crossed out no longer count anywhere, also when they were corrected', async () => {
  const { path, at } = await pregnant();
  const check = async (weight) => first(await nurse.post(`${at}/checks`, { weight, systolic: 180, diastolic: 115, requestKey: key() })).checks[0];
  const read = async () => (await nurse.get(`${path}/readings`)).section;
  const [wrong, corrected, right] = [await check(92), await check(93), await check(55)];
  const reading = (await read()).rows.find((row) => row.weight === 93);
  await nurse.post(`${path}/readings/${reading.id}/correct`, { weight: 94, reason: 'Slip' });
  assert.deepEqual((await read()).rows.map((row) => row.weight).sort(), [55, 92, 94]);
  for (const { id } of [wrong, corrected]) await nurse.post(`${at}/checks/${id}/cancel`, { reason: 'Wrong patient' });
  const { rows, total } = await read();
  assert.deepEqual([rows.map((row) => row.weight), total], [[55], 1]);
  assert.equal(first(await nurse.get(`${path}/maternity`)).checks.find((row) => row.id === wrong.id).vitals.weight, 92, 'still to be seen');
  assert.ok(right.id);
});

test('a birth in the wrong record is taken back, and the baby tied to the right mother', async () => {
  const [wrong, right] = [await born({ name: 'Sita Tamang' }), await born({ name: 'Sita Tamang', dateOfBirth: '1999-01-01' })];
  await nurse.post(`${wrong.path}/babies/${wrong.babies[0].id}/notes`, { kind: 'OTHER', text: 'Of the wrong one', requestKey: key() });
  const [{ patient: child }] = first(await register(wrong, wrong.babies[0], { name: 'Baby of Sita Tamang' })).birth.babies;
  const cancel = (body) => nurse.post(`${wrong.at}/births/${wrong.birth.id}/cancel`, { reason: 'Wrong record', ...body });
  assert.equal((await register(right, right.babies[0], { patientNo: child.patientNo })).code, 'BORN_ALREADY');
  assert.equal((await cancel()).code, 'BABY_REGISTERED');
  const cancelled = first(await cancel({ anyway: ['BABY_REGISTERED'] }));
  assert.equal(cancelled.earlierBirths[0].babies[0].notes.length, 1, 'the note stays to be seen');
  assert.equal((await doctor.me.get(`/hospital/records/${child.id}`)).status, 404);
  assert.equal(await prisma.patientContact.count({ where: { patientId: child.id, removedAt: null } }), 0);

  // The notes about the first baby are not of the next one in the same record.
  assert.equal(first(await nurse.post(`${wrong.at}/births`, birth())).birth.babies[0].notes.length, 0);

  assert.equal((await register(right, right.babies[0], { patientNo: 999 })).status, 400);
  assert.equal((await register(right, right.babies[0], { patientNo: right.patient.patientNo })).code, 'NOT_THIS_BABY');
  assert.equal((await register(right, right.babies[0], { patientNo: child.patientNo })).code, 'OTHER_PHONE');
  const tied = first(await register(right, right.babies[0], { patientNo: child.patientNo, anyway: ['OTHER_PHONE'] }));
  assert.equal(tied.birth.babies[0].patient.id, child.id);
  const { record } = await nurse.get(`/hospital/records/${child.id}`);
  assert.deepEqual([record.health.mother.id, record.contacts.map((row) => row.phone)], [right.patient.id, [right.patient.phone]]);
});

test('a baby the desk already registered is refused by number alone, and can be tied to its birth', async () => {
  const mother = await born({ name: 'Maya Lama' });
  const other = await newPatient(desk, { name: 'Baby of Maya Lama', dateOfBirth: localDay(), phone: '9811111111', address: 'Secret street' });
  const refused = await register(mother, mother.babies[0], { name: 'Baby of Maya Lama' });
  assert.equal(refused.code, 'SAME_BIRTHDAY');
  assert.ok(!/Secret|9811111111/.test(JSON.stringify(refused)));
  const { patient: known } = await desk.post('/hospital/patients', { name: 'Baby of Maya Lama', gender: 'FEMALE', dateOfBirth: localDay(), phone: mother.patient.phone, anyway: ['SAME_BIRTHDAY'] });
  assert.match((await register(mother, mother.babies[0], { name: 'Baby of Maya Lama', anyway: ['SAME_BIRTHDAY'] })).message, new RegExp(`patient ${known.patientNo}`));
  const results = await Promise.all([register(mother, mother.babies[0], { patientNo: known.patientNo }), register(mother, mother.babies[0], { patientNo: known.patientNo })]);
  assert.deepEqual(results.map((answer) => answer.status).sort(), [201, 409]);
  assert.notEqual(known.id, other.id);

  // The log of a new baby starts with who registered it; the mother's does not speak of a baby.
  const next = await born({ name: 'Logged Mother' });
  const [{ patient: child }] = first(await register(next, next.babies[0], { name: 'Small One' })).birth.babies;
  const logOf = async (id) => (await admin.get(`/hospital/audit?patientId=${id}&pageSize=100`)).rows;
  assert.ok((await logOf(child.id)).some((row) => row.text === `Small One registered as patient ${child.patientNo}`));
  assert.ok(!/baby|registered as patient \d+","subject":null,"address":"POST \/records/i.test(JSON.stringify(await logOf(next.patient.id))));
});

test('a corrected birth puts the sex and birthday on the baby’s page right, and a death there is seen on the mother’s', async () => {
  const mother = await born();
  const [{ patient: child }] = first(await register(mother, mother.babies[0], { name: 'Misread' })).birth.babies;
  const bornAt = ago(26 * 60);
  await nurse.post(`${mother.at}/births/${mother.birth.id}/correct`, birth({ bornAt, babies: [baby({ sex: 'MALE' })], reason: 'Misread' }));
  const { patient } = (await nurse.get(`/hospital/records/${child.id}`)).record;
  assert.deepEqual([patient.gender, patient.dateOfBirth], ['MALE', localDay(new Date(bornAt))]);
  await doctor.me.post(`/hospital/records/${child.id}/death`, { diedAt: ago(1), place: 'HERE', cause: 'x' });
  assert.ok(first(await nurse.get(`${mother.path}/maternity`)).birth.babies[0].patient.diedAt);
  const { id } = first(await nurse.get(`${mother.path}/maternity`)).birth;
  assert.equal((await nurse.post(`${mother.at}/births/${id}/correct`, birth({ bornAt: ago(0), babies: [baby({ sex: 'MALE' })], reason: 'x' }))).code, 'DIED_BEFORE');
});

test('a mother’s phone in an old form does not keep the baby from being registered', async () => {
  const mother = await born();
  await prisma.patient.update({ where: { id: mother.patient.id }, data: { phone: '9841000001 (husband)' } });
  const [{ patient: child }] = first(await register(mother, mother.babies[0], { name: 'Phoneless' })).birth.babies;
  const { record } = await nurse.get(`/hospital/records/${child.id}`);
  assert.deepEqual([record.patient.phone, record.contacts[0].phone], [null, '9841000001 (husband)']);
});

test('registering a baby and taking money from the mother at the same moment both go through', async () => {
  for (let round = 0; round < 6; round += 1) {
    const mother = await born();
    const answers = await Promise.all([
      register(mother, mother.babies[0], { name: `Round ${round}` }),
      desk.post(`/hospital/deposits/${mother.patient.id}`, { treatment: 100, method: 'CASH', requestKey: key() }),
      desk.put(`/hospital/patients/${mother.patient.id}`, { name: `Renamed ${round}` }),
    ]);
    assert.deepEqual(answers.map((answer) => answer.status), [201, 201, 200], JSON.stringify(answers.map((answer) => answer.message)));
  }
});

test('a stay in which a birth or labour was written down was no mistake', async () => {
  const admit = async () => {
    const mother = await pregnant();
    const { admission } = await desk.post('/hospital/admissions', { patientId: mother.patient.id, doctorId: doctor.id, bedId: await freeBed() });
    return { ...mother, cancel: () => desk.post(`/hospital/admissions/${admission.id}/cancel`, { reason: 'Admitted by mistake' }) };
  };
  const freeBed = async () => (await prisma.bed.create({ data: { wardId: (await prisma.bed.findUnique({ where: { id: bedId } })).wardId, name: `M${++keys}` } })).id;
  const inLabour = await admit();
  const { labour: [reading] } = first(await nurse.post(`${inLabour.at}/labour`, { dilatation: 3, requestKey: key() }));
  assert.equal((await inLabour.cancel()).code, 'HAS_RECORDS');
  await nurse.post(`${inLabour.at}/labour/${reading.id}/cancel`, { reason: 'Slip' });
  await nurse.post(`${inLabour.at}/births`, birth());
  assert.equal((await inLabour.cancel()).code, 'HAS_RECORDS');
  assert.equal((await (await admit()).cancel()).status, 200, 'nothing was written');
});
