import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { readPaper } from '../src/services/hospital/patientPaper.service.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** A patient's record: who sees which part, and what a referral and a death set off. */

let keys = 0;
const key = () => `record-${++keys}`;
const dayFrom = (days) => localDay(new Date(Date.now() + days * 24 * 60 * 60 * 1000));
const at = (time) => `${dayFrom(1)}T${time}:00+05:45`;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1];
const scan = (fields, bytes = PNG) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('file', new Blob([Buffer.from(bytes)]), 'scan.png');
  return form;
};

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
  nurse = await newStaff(admin, 'NURSE');
  doctor = await newDoctor(admin, { name: 'Dr Own' });
  colleague = await newDoctor(admin, { name: 'Dr Other' });
});
after(stopApp);

async function seen(by = doctor) {
  const patient = await newPatient(desk, { dateOfBirth: '1980-05-01' });
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: by.id });
  return { patient, path: `/hospital/records/${patient.id}`, appointment };
}

test('the desk sees contacts, nurses what keeps the patient safe, and only the patient’s doctors the rest', async () => {
  const { patient, path } = await seen();
  assert.equal((await doctor.me.post(`${path}/problems`, { name: 'Type 2 diabetes', code: 'e11.9', since: '2019-01-01' })).record.notes.problems[0].code, 'E11.9');
  await doctor.me.post(`${path}/warnings`, { kind: 'FALLS', detail: 'Two people to stand up' });
  await nurse.me.post(`${path}/warnings`, { kind: 'NEEDS_HELP', detail: 'Wheelchair' });
  await nurse.me.post(`${path}/vaccinations`, { vaccine: 'Tetanus', givenOn: '2026-01-01', givenHere: true, nextDueOn: dayFrom(30) });
  await desk.post(`${path}/contacts`, { name: 'Maya', relation: 'Mother', phone: '9841000001', callFirst: true });

  const forDesk = (await desk.get(path)).record;
  assert.deepEqual(forDesk.contacts.map((contact) => contact.name), ['Maya']);
  assert.deepEqual(forDesk.warnings.map((warning) => warning.kind), ['NEEDS_HELP'], 'only what the desk has to know');
  assert.equal(forDesk.health, null);
  assert.equal(forDesk.notes, null);

  const forNurse = (await nurse.me.get(path)).record;
  assert.equal(forNurse.warnings.length, 2);
  assert.equal(forNurse.health.vaccinations[0].nextDueOn, dayFrom(30));
  assert.equal(forNurse.notes, null);
  assert.ok(!JSON.stringify(forNurse).includes('diabetes'));

  assert.equal((await doctor.me.get(path)).record.notes.problems.length, 1);
  assert.equal((await colleague.me.get(path)).status, 404, 'a doctor the patient never came to');
  assert.equal((await colleague.me.get('/hospital/records')).rows.some((row) => row.id === patient.id), false);
  assert.equal((await nurse.me.post(`${path}/problems`, { name: 'x' })).status, 403);
  assert.equal((await desk.post(`${path}/warnings`, { kind: 'OTHER', detail: 'x' })).status, 403);

  // On the ward every doctor and nurse sees the warnings where they work.
  const { wards } = await admin.post('/hospital/wards', { name: 'Ward R', dailyPrice: 0, bedCount: 1 });
  const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: wards[0].beds[0].id });
  const onWard = (await colleague.me.get(`/hospital/admissions/${admission.id}`)).admission.care.alerts;
  assert.equal(onWard.problems[0].name, 'Type 2 diabetes');
  const toNurse = (await nurse.me.get(`/hospital/admissions/${admission.id}`)).admission.care.alerts;
  assert.equal(toNurse.warnings.length, 2);
  assert.equal(toNurse.problems, undefined);
});

test('entries are closed, not changed, and mistakes are refused in words', async () => {
  const { patient, path } = await seen();
  const first = (await desk.post(`${path}/contacts`, { name: 'Ram', relation: 'Son', phone: '9841000002', callFirst: true })).record.contacts[0];
  const { contacts } = (await desk.post(`${path}/contacts`, { name: 'Sita', relation: 'Wife', phone: '9841000003', callFirst: true })).record;
  assert.deepEqual(contacts.map((contact) => [contact.name, contact.callFirst]), [['Sita', true], ['Ram', false]], 'one is called first');
  assert.equal((await desk.delete(`${path}/contacts/${first.id}`)).record.contacts.length, 1);

  const [problem] = (await doctor.me.post(`${path}/problems`, { name: 'Asthma' })).record.notes.problems;
  assert.equal((await doctor.me.post(`${path}/problems`, { name: 'asthma' })).status, 409);
  assert.equal((await doctor.me.post(`${path}/problems`, { name: 'x', code: 'asthma' })).status, 400);
  await doctor.me.post(`${path}/problems/${problem.id}/close`, { closedAs: 'MISTAKE' });
  assert.equal((await doctor.me.post(`${path}/problems/${problem.id}/close`, { closedAs: 'RESOLVED' })).status, 404);
  assert.equal((await doctor.me.get(path)).record.notes.problems.length, 0, 'a mistake is off the list');
  await assert.rejects(prisma.problem.update({ where: { id: problem.id }, data: { name: 'y' } }), /cannot be changed/);

  assert.equal((await nurse.me.post(`${path}/vaccinations`, { vaccine: 'MMR', givenOn: dayFrom(1), givenHere: true })).status, 400);
  assert.equal((await nurse.me.post(`${path}/vaccinations`, { vaccine: 'MMR', givenOn: '1979-01-01', givenHere: false })).status, 400, 'before birth');
  await nurse.me.post(`${path}/vaccinations`, { vaccine: 'MMR', doseNo: 1, givenOn: '2026-01-01', givenHere: false, nextDueOn: dayFrom(5) });
  const { vaccinations } = (await nurse.me.post(`${path}/vaccinations`, { vaccine: 'mmr', doseNo: 2, givenOn: dayFrom(0), givenHere: true })).record.health;
  assert.deepEqual(vaccinations.map((row) => row.nextDueOn), [null, null], 'the second dose is the one that was due');

  const asked = { kind: 'OPERATION', detail: 'Hernia repair', isGiven: true };
  assert.equal((await nurse.me.post(`${path}/consents`, { ...asked, givenBy: 'Sita' })).status, 400, 'says who Sita is');
  const [consent] = (await nurse.me.post(`${path}/consents`, { ...asked, byPatient: true })).record.health.consents;
  assert.equal(consent.givenBy, patient.name);
  const taken = (await nurse.me.post(`${path}/consents/${consent.id}/withdraw`, { reason: 'Wants to wait' })).record.health.consents[0];
  assert.ok(taken.withdrawnAt);
  assert.equal((await nurse.me.post(`${path}/consents/${consent.id}/withdraw`, {})).status, 404);

  assert.equal((await nurse.me.post(`${path}/resuscitation`, { choice: 'NO_CPR', discussedWith: 'x', reason: 'x' })).status, 403);
  await doctor.me.post(`${path}/resuscitation`, { choice: 'NO_CPR', discussedWith: 'Patient and wife', reason: 'Their wish' });
  const { resuscitations } = (await doctor.me.post(`${path}/resuscitation`, { choice: 'EVERYTHING', discussedWith: 'Patient', reason: 'Changed their mind' })).record.health;
  assert.deepEqual(resuscitations.map((row) => row.choice), ['EVERYTHING', 'NO_CPR']);
});

test('papers open only for those who may read them, and wounds keep every look', async () => {
  const { patient, path } = await seen();
  assert.equal((await desk.post(`${path}/papers`, scan({ kind: 'LAB_REPORT', title: 'x' }, [1, 2, 3]))).status, 400);
  await desk.post(`${path}/papers`, scan({ kind: 'ID_CARD', title: 'Citizenship' }));
  const { papers } = (await doctor.me.post(`${path}/papers`, scan({ kind: 'LAB_REPORT', title: 'HIV test', day: '2026-02-01' }))).record;
  const secret = papers.find((paper) => paper.kind === 'LAB_REPORT');
  assert.equal(papers.length, 2);
  for (const person of [desk, nurse.me]) {
    assert.deepEqual((await person.get(path)).record.papers.map((paper) => paper.title), ['Citizenship']);
    assert.equal((await person.get(`${path}/papers/${secret.id}`)).status, 404);
    assert.equal((await person.delete(`${path}/papers/${secret.id}`)).status, 404);
  }
  assert.equal((await nurse.me.delete(`${path}/papers/${papers.find((paper) => paper.kind === 'ID_CARD').id}`)).status, 403, 'not the one who added it');
  const opened = await readPaper({ id: doctor.id, hospitalId, role: 'DOCTOR' }, patient.id, secret.id);
  assert.equal(opened.fileName, 'HIV test.png');
  assert.equal((await doctor.me.delete(`${path}/papers/${secret.id}`)).record.papers.length, 1);

  const [wound] = (await nurse.me.post(`${path}/wounds`, { kind: 'PRESSURE', place: 'Left heel' })).record.health.wounds;
  assert.equal((await nurse.me.post(`${path}/wounds`, { kind: 'PRESSURE', place: 'left heel' })).status, 409);
  assert.equal((await nurse.me.post(`${path}/wounds/${wound.id}/checks`, {})).status, 400, 'says nothing');
  await nurse.me.post(`${path}/wounds/${wound.id}/checks`, scan({ length: '20', width: '15', stage: '2', fluid: 'LITTLE', dressing: 'Foam' }));
  const { checks } = (await nurse.me.post(`${path}/wounds/${wound.id}/checks`, { length: 12, width: 8, looks: 'Clean', nextOn: dayFrom(2) })).record.health.wounds[0];
  assert.deepEqual(checks.map((check) => [check.length, check.hasPhoto]), [[12, false], [20, true]]);
  await nurse.me.post(`${path}/wounds/${wound.id}/close`, { closedAs: 'HEALED' });
  assert.equal((await nurse.me.post(`${path}/wounds/${wound.id}/checks`, { looks: 'x' })).status, 409);
});

test('a referral opens the record to the other doctor, is booked by the desk, and answered', async () => {
  const { patient, path } = await seen();
  const body = { toDoctorId: colleague.id, reason: 'Heart murmur, please look', summary: 'Short of breath for a month', isUrgent: true, requestKey: key() };
  assert.equal((await doctor.me.post(`${path}/referrals`, { ...body, toDoctorId: doctor.id })).status, 400);
  await doctor.me.post(`${path}/referrals`, body);
  const { referrals } = (await doctor.me.post(`${path}/referrals`, body)).record.notes;
  assert.equal(referrals.length, 1, 'sent twice, there once');

  const answer = `${path}/referrals/${referrals[0].id}/answer`;
  const inbox = await colleague.me.get('/hospital/referrals');
  assert.equal(inbox.rows[0].reason, body.reason);
  assert.equal((await colleague.me.get(path)).status, 200);
  assert.equal((await doctor.me.post(answer, { answer: 'ACCEPT' })).status, 403);
  assert.equal((await desk.get(path)).record.toBook.length, 0, 'not before it is accepted');
  assert.equal((await colleague.me.post(answer, { answer: 'ACCEPT' })).status, 200);
  assert.equal((await colleague.me.post(answer, { answer: 'ACCEPT' })).status, 409);

  const toBook = await desk.get('/hospital/referrals');
  assert.deepEqual([toBook.list, toBook.rows[0].to.name, toBook.rows[0].reason], ['BOOK', 'Dr Other', undefined]);
  const { appointment } = await desk.post('/hospital/appointments', { patientId: patient.id, doctorId: colleague.id, startsAt: at('09:00') });
  assert.equal((await desk.get('/hospital/referrals')).total, 0);
  await desk.post(`/hospital/appointments/${appointment.id}/cancel`, {});
  assert.equal((await desk.get('/hospital/referrals')).total, 1, 'cancelled, so it has to be booked again');

  assert.equal((await colleague.me.post(answer, { answer: 'REPLY' })).status, 400);
  await colleague.me.post(answer, { answer: 'REPLY', reply: 'Mild, see again in a year' });
  assert.equal((await doctor.me.get(path)).record.notes.referrals[0].reply, 'Mild, see again in a year');
  assert.equal((await colleague.me.get('/hospital/referrals')).total, 0);

  // A letter to another hospital: the sender writes down what came back.
  const letter = (await doctor.me.post(`${path}/referrals`, { toPlace: 'Heart Centre', reason: 'Echo', summary: 'x', requestKey: key() })).record.notes.referrals[0];
  assert.equal((await colleague.me.post(`${path}/referrals/${letter.id}/answer`, { answer: 'REPLY', reply: 'x' })).status, 403);
  assert.equal((await doctor.me.post(`${path}/referrals/${letter.id}/answer`, { answer: 'REPLY', reply: 'Normal' })).status, 200);
});

test('searching for a patient number puts that patient before everyone with it in their phone number', async () => {
  const { patient } = await seen();
  const number = String(patient.patientNo);
  const others = [];
  for (let i = 0; i < 3; i += 1) others.push((await newPatient(desk, { phone: `98${number}0000${i}` })).id);
  const search = (params, who = desk) => who.get(`/hospital/records?search=${number}&${params}`);

  assert.equal((await search('pageSize=2')).rows[0].id, patient.id);
  const { total } = await search('pageSize=2');
  const ids = [];
  for (let page = 1; page <= Math.ceil(total / 2); page += 1) ids.push(...(await search(`pageSize=2&page=${page}`)).rows.map((row) => row.id));
  assert.equal(new Set(ids).size, total, 'nobody twice or left out across the pages');
  assert.deepEqual(others.filter((id) => !ids.includes(id)), []);
  assert.equal((await search('pageSize=2', colleague.me)).rows.some((row) => row.id === patient.id), false, 'still only their own patients');
});

test('the list is narrowed by who the patient is, and by when, where and by whom they were last seen', async () => {
  const setup = await newHospital();
  const { me: front } = await newStaff(setup.admin, 'RECEPTIONIST');
  const { department: heart } = await setup.admin.post('/hospital/departments', { name: 'Cardiology' });
  const { department: bones } = await setup.admin.post('/hospital/departments', { name: 'Orthopaedics' });
  const hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '09:00', end: '11:00' }));
  const inDepartment = async (department) => {
    const one = await newDoctor(setup.admin);
    await setup.admin.put(`/hospital/doctors/${one.id}`, { slotMinutes: 15, consultationFee: 0, hours, departmentId: department.id });
    return one;
  };
  const cardiologist = await inDepartment(heart);
  const surgeon = await inDepartment(bones);
  const sister = await newStaff(setup.admin, 'NURSE');
  const visit = async (patient, by, daysAgo = 0, reason) => {
    const { appointment } = await front.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: by.id, reason });
    const startsAt = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
    await prisma.appointment.update({ where: { id: appointment.id }, data: { status: 'COMPLETED', startsAt, endsAt: new Date(startsAt.getTime() + 60_000), tokenNo: null, tokenDay: null } });
    return appointment;
  };
  const birthday = (years, days = 0) => `${Number(localDay().slice(0, 4)) - years}${dayFrom(days).slice(4)}`;

  const asha = await newPatient(front, { name: 'Asha', gender: 'FEMALE', dateOfBirth: birthday(40), address: 'Butwal 4' });
  const bir = await newPatient(front, { name: 'Bir', gender: 'MALE', dateOfBirth: '1950-01-01', address: 'Tansen' });
  await newPatient(front, { name: 'Chini', gender: 'FEMALE' });
  const visited = await visit(asha, cardiologist, 400, 'Chest pain');
  await visit(asha, surgeon, 10, 'Sore knee');
  await visit(bir, cardiologist, 400, 'Short of breath');

  const names = async (params, who = front) => (await who.get(`/hospital/records?${params}`)).rows.map((row) => row.name);
  assert.deepEqual(await names(''), ['Chini', 'Bir', 'Asha']);
  assert.deepEqual(await names('gender=FEMALE'), ['Chini', 'Asha']);
  assert.deepEqual(await names('gender=FEMALE&gender=MALE'), ['Chini', 'Bir', 'Asha'], 'nonsense is left out');
  assert.deepEqual(await names('address=butwal'), ['Asha']);

  // 40 today: in "from 40" and "to 40", and not yet 41. Without a date of birth, in neither.
  assert.deepEqual(await names('ageFrom=40'), ['Bir', 'Asha']);
  assert.deepEqual(await names('ageTo=40'), ['Asha']);
  assert.deepEqual(await names('ageTo=39'), []);
  assert.deepEqual(await names('ageFrom=41&ageTo=200'), ['Bir']);

  // The last time counts, not any time.
  assert.deepEqual(await names(`departmentId=${heart.id}`), ['Bir']);
  assert.deepEqual(await names(`departmentId=${bones.id}`), ['Asha']);
  assert.deepEqual(await names(`doctorId=${surgeon.id}`), ['Asha']);
  assert.deepEqual(await names(`seenFrom=${dayFrom(-30)}`), ['Asha']);
  assert.deepEqual(await names(`seenTo=${dayFrom(-365)}`), ['Bir']);
  assert.deepEqual(await names(`seenFrom=${dayFrom(-500)}`), ['Asha', 'Bir'], 'the latest first');
  assert.deepEqual(await names(`seenFrom=${dayFrom(-500)}&pageSize=1&page=2`), ['Bir']);
  assert.deepEqual(await names(`seenFrom=${dayFrom(-500)}&address=nowhere`), []);
  assert.deepEqual(await names('seen=NEVER'), ['Chini']);
  const [row] = (await front.get('/hospital/records?search=asha')).rows;
  assert.deepEqual([row.lastSeen.department, row.lastSeen.isHere, localDay(new Date(row.lastSeen.at))], ['Orthopaedics', false, dayFrom(-10)]);

  // Anyone finds the reason for a visit. An illness finds patients for their doctors only.
  await cardiologist.me.post(`/hospital/records/${asha.id}/problems`, { name: 'High blood pressure', code: 'I10' });
  await prisma.consultation.create({ data: { hospitalId: setup.hospitalId, patientId: asha.id, appointmentId: visited.id, doctorId: cardiologist.id, diagnosis: 'Angina', finishedAt: new Date() } });
  assert.deepEqual(await names('problem=knee'), ['Asha']);
  assert.deepEqual(await names('problem=knee', sister.me), ['Asha']);
  for (const illness of ['blood pressure', 'i10', 'angina']) {
    assert.deepEqual(await names(`problem=${illness}`, cardiologist.me), ['Asha'], illness);
    for (const person of [setup.admin, front, sister.me]) assert.deepEqual(await names(`problem=${illness}`, person), [], illness);
  }
  assert.deepEqual(await names('', surgeon.me), ['Asha'], 'still only their own patients');
  assert.deepEqual(await names(`departmentId=${heart.id}`, surgeon.me), []);

  // In a bed now is the last time, whatever came before.
  const { wards } = await setup.admin.post('/hospital/wards', { name: 'Ward F', dailyPrice: 0, bedCount: 1 });
  const { admission } = await front.post('/hospital/admissions', { patientId: bir.id, doctorId: surgeon.id, bedId: wards[0].beds[0].id });
  assert.deepEqual(await names('standing=IN_BED'), ['Bir']);
  assert.deepEqual(await names(`departmentId=${bones.id}`), ['Bir', 'Asha']);
  assert.equal((await front.get('/hospital/records?search=bir')).rows[0].lastSeen.isHere, true);
  // Once home, nurses no longer see the stay, so not that it was the last time either.
  await prisma.admission.update({ where: { id: admission.id }, data: { status: 'DISCHARGED', dischargedAt: new Date() } });
  assert.deepEqual(await names(`departmentId=${bones.id}`), ['Bir', 'Asha']);
  assert.deepEqual(await names(`departmentId=${bones.id}`, sister.me), ['Asha']);

  // Insurance is the desk's, and counts only while it is valid.
  const { insurer } = await setup.admin.post('/hospital/insurers', { name: 'Health Board', kind: 'GOVERNMENT', claimedBy: 'PATIENT' });
  const card = { hospitalId: setup.hospitalId, insurerId: insurer.id, memberNo: '1', addedById: setup.adminId };
  await prisma.patientInsurance.create({ data: { ...card, patientId: asha.id } });
  await prisma.patientInsurance.create({ data: { ...card, patientId: bir.id, validUntil: new Date('2020-01-01') } });
  assert.deepEqual(await names('insurance=ANY'), ['Asha']);
  assert.deepEqual(await names(`insurance=${insurer.id}`), ['Asha']);
  assert.deepEqual(await names('insurance=NONE'), ['Chini', 'Bir']);
  assert.deepEqual((await names('insurance=ANY', sister.me)).sort(), ['Asha', 'Bir'], 'left out for a nurse');

  const choices = await front.get('/hospital/records/filters');
  assert.deepEqual(choices.departments.map((department) => department.name), ['Cardiology', 'Orthopaedics']);
  assert.equal(choices.doctors.length, 2);
  assert.deepEqual(choices.insurers.map((one) => one.name), ['Health Board']);
  assert.deepEqual((await sister.me.get('/hospital/records/filters')).insurers, []);
});

test('a death cancels what was still to come, and a mistake can be taken back', async () => {
  const { patient, path } = await seen();
  const booked = (await desk.post('/hospital/appointments', { patientId: patient.id, doctorId: colleague.id, startsAt: at('10:00') })).appointment;
  const death = { diedAt: new Date(Date.now() - 60_000).toISOString(), place: 'HERE', cause: 'Heart attack' };
  assert.equal((await nurse.me.post(`${path}/death`, death)).status, 403);
  assert.equal((await doctor.me.post(`${path}/death`, { ...death, diedAt: at('10:00') })).status, 400, 'not in the future');

  const answers = await Promise.all([doctor.me.post(`${path}/death`, death), doctor.me.post(`${path}/death`, death)]);
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, 409]);
  assert.equal((await desk.get(`/hospital/appointments/${booked.id}`)).appointment.status, 'CANCELLED');
  assert.ok((await desk.get(path)).record.patient.diedAt);
  assert.equal((await desk.get(path)).record.health, null, 'the desk does not read the cause');
  const again = { ...HERE, patientId: patient.id, doctorId: colleague.id, startsAt: at('10:00') };
  assert.equal((await desk.post('/hospital/appointments', again)).code, 'PATIENT_DIED');
  assert.equal((await desk.post('/hospital/appointments/walk-in', again)).code, 'PATIENT_DIED');

  assert.equal((await doctor.me.post(`${path}/death/cancel`, {})).status, 400);
  assert.equal((await doctor.me.post(`${path}/death/cancel`, { reason: 'Wrong patient' })).record.patient.diedAt, null);
  assert.equal((await desk.post('/hospital/appointments', again)).status, 201);

  // Booked and recorded at the same moment: either refused or cancelled, never left standing.
  for (let round = 0; round < 4; round += 1) {
    const other = await seen();
    await Promise.all([
      desk.post('/hospital/appointments', { patientId: other.patient.id, doctorId: colleague.id, startsAt: at(`09:${15 * (round % 4) || '00'}`) }),
      doctor.me.post(`${other.path}/death`, death),
    ]);
    assert.equal(await prisma.appointment.count({ where: { patientId: other.patient.id, status: 'BOOKED' } }), 0);
  }
});

test('two people writing down the same thing at once write it once', async () => {
  const { path } = await seen();
  const today = localDay();
  for (const [what, body] of [
    ['allergies', { substance: 'Penicillin' }],
    ['problems', { name: 'Diabetes' }],
    ['vaccinations', { vaccine: 'Tetanus', givenOn: today, givenHere: true }],
    ['wounds', { kind: 'PRESSURE', place: 'Left heel' }],
  ]) {
    const answers = await Promise.all([1, 2, 3].map(() => doctor.me.post(`${path}/${what}`, body)));
    assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, 409, 409], what);
  }
});
