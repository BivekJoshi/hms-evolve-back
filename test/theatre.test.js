import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { SURGERY_CHECKS } from '../src/config/surgeryChecks.js';
import { localDay } from '../src/utils/localTime.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `surgery-test-${++keys}`;
const AT = '/hospital/theatre';
const tomorrow = localDay(new Date(Date.now() + 24 * 60 * 60 * 1000));
const at = (time) => `${tomorrow}T${time}:00+05:45`;
const all = (step) => SURGERY_CHECKS[step].map(([name]) => name);
const statuses = (answers) => answers.map((answer) => answer.status).sort();

async function newTheatre() {
  const { admin } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: nurse } = await newStaff(admin, 'NURSE');
  const [surgeon, other] = [await newDoctor(admin), await newDoctor(admin)];
  const { wards: [ward] } = await admin.post('/hospital/wards', { name: 'Surgical', dailyPrice: 100, bedCount: 4 });
  const admit = async (bed) => {
    const patient = await newPatient(desk);
    return (await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: surgeon.id, bedId: ward.beds[bed].id })).admission;
  };
  const [one, two] = [(await admin.post(`${AT}/rooms`, { name: 'Theatre 1' })).room, (await admin.post(`${AT}/rooms`, { name: 'Theatre 2' })).room];
  const { service } = await admin.post('/hospital/services', { name: 'Appendix operation', price: 20000 });
  const stay = await admit(0);
  const plan = (more) => surgeon.me.post(`${AT}/surgeries`, { admissionId: stay.id, operation: 'Appendicectomy', roomId: one.id, surgeonId: surgeon.id, anaesthetistId: other.id, serviceId: service.id, startsAt: at('09:00'), minutes: 60, requestKey: key(), ...more });
  const check = (id, step, body) => nurse.post(`${AT}/surgeries/${id}/checks`, { step, confirmed: all(step), ...body });
  return { admin, desk, nurse, surgeon, other, admit, stay, one, two, service, plan, check };
}

test('from the plan to the ward, led by the checklist, with the charge put on once', async () => {
  const { desk, nurse, surgeon, stay, plan, check } = await newTheatre();
  const { surgery: { id } } = await plan();
  const url = `${AT}/surgeries/${id}`;
  assert.equal((await nurse.get('/hospital/ward-board')).wards[0].patients[0].surgery.room, 'Theatre 1');
  assert.equal((await check(id, 'TIME_OUT')).code, 'WRONG_STATUS');
  assert.equal((await surgeon.me.put(`${url}/notes`, { kind: 'OPERATION', procedure: 'x' })).code, 'WRONG_STATUS');

  assert.equal((await check(id, 'SIGN_IN', { confirmed: ['identity'] })).status, 400); // why not the rest?
  assert.equal((await check(id, 'SIGN_IN', { confirmed: all('SIGN_IN').slice(1), note: 'Patient unconscious' })).surgery.status, 'IN_THEATRE');
  const begun = await Promise.all([check(id, 'TIME_OUT'), check(id, 'TIME_OUT')]);
  assert.deepEqual(statuses(begun), [200, 200]);
  const { account, charges } = (await desk.get(`/hospital/admissions/${stay.id}`)).admission;
  assert.deepEqual([account.total, charges.length], [20100, 1]);
  assert.equal((await surgeon.me.post(`${url}/cancel`, { reason: 'x' })).code, 'WRONG_STATUS');

  assert.equal((await nurse.post(`${url}/back-on-ward`)).code, 'WRONG_STATUS');
  assert.equal((await check(id, 'SIGN_OUT')).surgery.status, 'RECOVERY');
  const { surgery } = await nurse.post(`${url}/back-on-ward`);
  assert.deepEqual([surgery.status, surgery.checks.length, surgery.checks[0].items[0].confirmed], ['DONE', 3, false]);
  await assert.rejects(prisma.surgeryCheck.deleteMany({ where: { surgeryId: id } }), /cannot be changed/);
});

test('one room, one surgeon, one patient at a time, also when two plan at once', async () => {
  const { surgeon, other, admit, stay, two, plan } = await newTheatre();
  const second = await admit(1);
  const race = await Promise.all([plan(), plan({ admissionId: second.id, surgeonId: other.id, anaesthetistId: null })]);
  assert.deepEqual(statuses(race), [201, 409]);
  assert.equal(race.find((answer) => answer.status === 409).code, 'ROOM_TAKEN');
  const booked = race.find((answer) => answer.status === 201).surgery;
  const free = booked.admissionId === second.id ? surgeon : other;
  assert.equal((await plan({ admissionId: booked.admissionId === second.id ? stay.id : second.id, roomId: two.id, surgeonId: booked.surgeon.id, anaesthetistId: null, startsAt: at('09:30') })).code, 'SURGEON_TAKEN');
  assert.equal((await plan({ admissionId: booked.admissionId, roomId: two.id, surgeonId: free.id, anaesthetistId: null, startsAt: at('09:30') })).code, 'PATIENT_TAKEN');
  // The next one may begin when this one ends, and a cancelled one holds nothing.
  assert.equal((await plan({ startsAt: at('10:00') })).status, 201);
  await surgeon.me.post(`${AT}/surgeries/${booked.id}/cancel`, { reason: 'Fever' });
  const { surgery } = await plan();
  assert.equal((await surgeon.me.put(`${AT}/surgeries/${surgery.id}`, { operation: 'Appendicectomy', roomId: two.id, surgeonId: surgeon.id, startsAt: at('14:00'), minutes: 45 })).surgery.room.name, 'Theatre 2');
  const same = { requestKey: key(), startsAt: at('17:00') };
  const twice = [await plan(same), await plan(same)];
  assert.equal(twice[0].surgery.id, twice[1].surgery.id);
});

test('a room holds one patient even when the day runs late', async () => {
  const { surgeon, other, admit, plan, check } = await newTheatre();
  const second = await admit(1);
  const { surgery: first } = await plan();
  const { surgery: next } = await plan({ admissionId: second.id, surgeonId: other.id, anaesthetistId: null, startsAt: at('10:00') });
  await check(first.id, 'SIGN_IN');
  assert.equal((await check(next.id, 'SIGN_IN')).code, 'ROOM_IN_USE');
  assert.equal((await surgeon.me.post(`${AT}/surgeries/${first.id}/cancel`, { reason: 'Blood pressure too high' })).surgery.status, 'CANCELLED');
  assert.equal((await check(next.id, 'SIGN_IN')).status, 200);
});

test('notes: by doctors, corrected with a reason, and nurses see only what they need', async () => {
  const { nurse, surgeon, other, plan, check } = await newTheatre();
  const { surgery: { id } } = await plan();
  const url = `${AT}/surgeries/${id}`;
  await check(id, 'SIGN_IN');
  await check(id, 'TIME_OUT');
  assert.equal((await other.me.put(`${url}/notes`, { kind: 'ANAESTHESIA', type: 'SPINAL', asaClass: 2, medicines: 'Bupivacaine' })).status, 200);
  const note = { kind: 'OPERATION', procedure: 'Appendix removed', findings: 'Secret finding', bloodLossMl: 50, instructions: 'Nothing to eat until morning' };
  assert.equal((await nurse.put(`${url}/notes`, note)).status, 403);
  await surgeon.me.put(`${url}/notes`, note);
  assert.equal((await surgeon.me.put(`${url}/notes`, note)).surgery.notes.length, 2); // sent twice
  assert.equal((await surgeon.me.put(`${url}/notes`, { ...note, bloodLossMl: 80 })).code, 'CHANGED_ELSEWHERE');
  assert.equal((await surgeon.me.put(`${url}/notes`, { ...note, bloodLossMl: 80, version: 1 })).status, 400);
  assert.equal((await surgeon.me.put(`${url}/notes`, { ...note, bloodLossMl: 80, version: 1, reason: 'Measured' })).surgery.notes.length, 3);
  const seen = JSON.stringify(await nurse.get(url));
  assert.ok(seen.includes('Nothing to eat') && seen.includes('SPINAL') && !seen.includes('Secret'));
});

test('going home: not from the theatre, and what was planned is cancelled', async () => {
  const { admin, desk, surgeon, stay, plan, check } = await newTheatre();
  const { surgery: later } = await plan({ startsAt: at('15:00'), serviceId: null });
  const { surgery: now } = await plan({ serviceId: null });
  await surgeon.me.post(`/hospital/admissions/${stay.id}/summary`, { diagnosis: 'Well', editor: key() });
  const leave = () => desk.post(`/hospital/admissions/${stay.id}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: 100 } });
  await check(now.id, 'SIGN_IN');
  assert.equal((await leave()).code, 'IN_THEATRE');
  await surgeon.me.post(`${AT}/surgeries/${now.id}/cancel`, { reason: 'Not needed' });
  const left = await leave();
  assert.equal(left.status, 201, left.message);
  assert.equal((await surgeon.me.get(`${AT}/surgeries/${later.id}`)).surgery.status, 'CANCELLED');
  assert.equal((await plan()).code, 'NOT_ADMITTED');
  assert.equal((await admin.get(`${AT}/surgeries`)).status, 403);
});

test('those who would have operated hear when the patient leaves or dies before it', async () => {
  const { desk, surgeon, other, admit, plan } = await newTheatre();
  const toldOf = async (who, id) => (await who.me.get('/hospital/notifications')).rows.filter((notice) => notice.page === 'SURGERY' && notice.targetId === id && notice.text.startsWith('Operation cancelled')).length;
  const byMistake = await admit(1);
  const { surgery: first } = await plan({ admissionId: byMistake.id, serviceId: null });
  assert.equal((await desk.post(`/hospital/admissions/${byMistake.id}/cancel`, { reason: 'Wrong person' })).status, 200);
  assert.deepEqual([await toldOf(surgeon, first.id), await toldOf(other, first.id)], [1, 1]);

  const dying = await admit(2);
  const { surgery: second } = await plan({ admissionId: dying.id, serviceId: null });
  const death = { diedAt: new Date(Date.now() - 1000).toISOString(), place: 'HERE', cause: 'Sepsis' };
  assert.equal((await surgeon.me.post(`/hospital/records/${dying.patient.id}/death`, death)).status, 201);
  assert.deepEqual([await toldOf(surgeon, second.id), await toldOf(other, second.id)], [0, 1], 'not whoever wrote it down');
});
