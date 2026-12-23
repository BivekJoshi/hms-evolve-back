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
const key = () => `theatre-record-${++keys}`;
const AT = '/hospital/theatre';
const all = (step) => SURGERY_CHECKS[step].map(([name]) => name);

/** An operation that has begun, planned for half an hour ago. */
async function newOperation() {
  const { admin } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: nurse } = await newStaff(admin, 'NURSE', 'Nita Scrub');
  const { me: nurse2, id: nurse2Id } = await newStaff(admin, 'NURSE', 'Rina Runner');
  const [surgeon, other] = [await newDoctor(admin), await newDoctor(admin)];
  const { wards: [ward] } = await admin.post('/hospital/wards', { name: 'Surgical', dailyPrice: 100, bedCount: 2 });
  const patient = await newPatient(desk);
  const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: surgeon.id, bedId: ward.beds[0].id });
  const { room } = await admin.post(`${AT}/rooms`, { name: 'Theatre 1' });
  const startsAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { surgery } = await surgeon.me.post(`${AT}/surgeries`, { admissionId: admission.id, operation: 'Hip replacement', roomId: room.id, surgeonId: surgeon.id, startsAt, minutes: 60, requestKey: key() });
  const url = `${AT}/surgeries/${surgery.id}`;
  const check = (step, body) => nurse.post(`${url}/checks`, { step, confirmed: all(step), ...body });
  const begin = async () => {
    await check('SIGN_IN');
    return check('TIME_OUT');
  };
  const count = (phase, items, more) => nurse.post(`${url}/counts`, { phase, items: Object.entries(items).map(([kind, [expected, counted]]) => ({ kind, expected, counted })), countedWithId: nurse2Id, requestKey: key(), ...more });
  return { admin, desk, nurse, nurse2, nurse2Id, surgeon, other, patient, admission, surgery, url, check, begin, count };
}

test('counts: by two people, everything counted again, and the last one has to agree before sign out', async () => {
  const { nurse, url, check, begin, count, nurse2Id } = await newOperation();
  const { id: nurseId } = await prisma.user.findFirst({ where: { name: 'Nita Scrub' }, orderBy: { id: 'desc' } });
  assert.equal((await count('FIRST', { SWAB: [0, 10] }, { countedWithId: nurseId })).status, 400);
  const first = await count('FIRST', { SWAB: [0, 10], NEEDLE: [0, 4] });
  assert.equal(first.status, 201, first.message);
  assert.deepEqual([first.surgery.counts[0].agrees, first.surgery.counts[0].items[0].expected, first.surgery.counts[0].countedWith], [true, 10, 'Rina Runner']);
  assert.equal((await count('FINAL', { SWAB: [10, 10] })).code, 'WRONG_STATUS');
  await begin();

  assert.equal((await check('SIGN_OUT')).code, 'COUNT_NEEDED');
  assert.match((await count('FINAL', { SWAB: [15, 15] })).message, /Needles were counted before/);
  assert.match((await count('FINAL', { SWAB: [15, null], NEEDLE: [4, 4] }, { note: 'x' })).message, /Swabs counted must be a whole number/);
  assert.equal((await count('FINAL', { SWAB: [15, 14], NEEDLE: [4, 4] })).code, 'SAY_WHY');
  const same = { note: 'Looking under the drapes', requestKey: key() };
  await count('FINAL', { SWAB: [15, 14], NEEDLE: [4, 4] }, same);
  assert.equal((await count('FINAL', { SWAB: [15, 14], NEEDLE: [4, 4] }, same)).surgery.counts.length, 2); // sent twice
  assert.equal((await check('SIGN_OUT')).code, 'COUNT_WRONG');
  assert.equal((await count('FIRST', { SWAB: [0, 3] })).code, 'COUNT_OVER');
  assert.equal((await count('FINAL', { SWAB: [15, 15], NEEDLE: [4, 4] })).surgery.counts.at(-1).agrees, true);
  assert.equal((await check('SIGN_OUT')).surgery.status, 'RECOVERY');
  assert.equal((await count('FINAL', { SWAB: [15, 15], NEEDLE: [4, 4] })).code, 'WRONG_STATUS');
  await assert.rejects(prisma.surgeryCount.updateMany({ where: { countedWithId: nurse2Id }, data: { agrees: true } }), /cannot be changed/);
  assert.equal((await nurse.get(url)).surgery.counts.length, 3);
});

test('a patient may leave the room with something missing, when somebody writes why', async () => {
  const { check, begin, count } = await newOperation();
  await count('FIRST', { SWAB: [0, 10] });
  await begin();
  await count('FINAL', { SWAB: [10, 9] }, { note: 'X-ray ordered' });
  const without = all('SIGN_OUT').filter((item) => item !== 'counts');
  assert.equal((await check('SIGN_OUT', { confirmed: without })).status, 400);
  assert.equal((await check('SIGN_OUT', { confirmed: without, note: 'One swab missing, X-ray shows none' })).surgery.status, 'RECOVERY');
});

test('the team: colleagues and people from outside, and who is on it may open the operation', async () => {
  const { admin, nurse, nurse2, nurse2Id, surgeon, other, desk, admission, url } = await newOperation();
  assert.equal((await nurse.get(`${AT}/staff`)).people.length, 4);
  const { surgery } = await nurse.post(`${url}/team`, { role: 'ASSISTANT', userId: other.id });
  assert.equal(surgery.members[0].userId, other.id);
  assert.ok((await other.me.get('/hospital/notifications')).rows.some((notice) => /take part in an operation/.test(notice.text)));
  assert.equal((await nurse.post(`${url}/team`, { role: 'SCRUB_NURSE', userId: other.id })).code, 'ALREADY_THERE');
  assert.equal((await nurse.post(`${url}/team`, { role: 'ASSISTANT', userId: surgeon.id })).code, 'ALREADY_THERE');
  await nurse.post(`${url}/team`, { role: 'RUNNING_NURSE', userId: nurse2Id });
  const { surgery: full } = await nurse2.post(`${url}/team`, { role: 'PERFUSIONIST', name: 'Visiting Expert' });
  assert.equal(full.members.length, 3);
  // When the patient has gone home it still opens for those who took part, and for no other nurse.
  const left = await nurse.delete(`${url}/team/${full.members.find((member) => member.name === 'Visiting Expert').id}`);
  assert.equal(left.surgery.members.length, 2);
  await prisma.admission.update({ where: { id: admission.id }, data: { status: 'DISCHARGED', dischargedAt: new Date() } });
  assert.equal((await other.me.get(url)).status, 200);
  assert.equal((await nurse2.get(url)).status, 200);
  assert.equal((await nurse.get(url)).status, 404);
  assert.equal((await desk.post(`${url}/team`, { role: 'OTHER', name: 'x' })).status, 403);
  assert.equal((await admin.get(url)).status, 403);
});

test('implants are found again by batch, also by someone who may not open the operation', async () => {
  const { nurse, other, url, begin, patient } = await newOperation();
  const implant = { name: 'Hip stem', maker: 'Orthoworks', batchNo: 'LOT-7781', serialNo: 'SN1', expiresOn: localDay(), place: 'Left hip' };
  assert.equal((await nurse.post(`${url}/implants`, { ...implant, requestKey: key() })).code, 'WRONG_STATUS');
  await begin();
  const requestKey = key();
  await nurse.post(`${url}/implants`, { ...implant, requestKey });
  const { surgery } = await nurse.post(`${url}/implants`, { ...implant, requestKey });
  assert.equal(surgery.implants.length, 1);
  assert.equal(surgery.implants[0].expiresOn, localDay());
  await nurse.post(`${url}/implants`, { name: 'Hip cup', batchNo: 'LOT-9', requestKey: key() });

  const found = await other.me.get(`${AT}/implants?search=lot-7781`);
  assert.deepEqual([found.rows.length, found.rows[0].patient.name, found.rows[0].place], [1, patient.name, 'Left hip']);
  assert.equal((await nurse.post(`${url}/implants/${surgery.implants[0].id}/remove`, {})).status, 400);
  const crossed = await nurse.post(`${url}/implants/${surgery.implants[0].id}/remove`, { reason: 'Other size used' });
  assert.equal(crossed.surgery.implants[0].removeReason, 'Other size used');
  assert.equal((await nurse.post(`${url}/implants/${surgery.implants[0].id}/remove`, { reason: 'x' })).status, 404);
  assert.equal((await other.me.get(`${AT}/implants?search=lot-7781`)).rows.length, 0);
  assert.equal((await other.me.get(`${AT}/implants`)).rows.length, 1);
});

test('samples go to the lab together, on the account of the stay, and then stay as they are', async () => {
  const { admin, desk, nurse, surgeon, url, begin, admission } = await newOperation();
  const { test: histology } = await admin.post('/hospital/lab/tests', { name: 'Histology', sample: 'OTHER', price: 500, parts: [{ name: 'Findings' }] });
  await begin();
  await nurse.post(`${url}/samples`, { name: 'Femoral head', note: 'In formalin', requestKey: key() });
  await nurse.post(`${url}/samples`, { name: 'Wrong label', requestKey: key() });
  const { surgery } = await nurse.post(`${url}/samples`, { name: 'Synovial tissue', requestKey: key() });
  const [head, wrong, tissue] = surgery.samples;
  await nurse.post(`${url}/samples/${wrong.id}/remove`, { reason: 'Written twice' });
  const send = (who, sampleIds) => who.post(`${url}/samples/send`, { sampleIds, testIds: [histology.id] });
  assert.equal((await send(nurse, [head.id])).status, 403);
  assert.equal((await send(desk, [head.id])).status, 403);
  assert.equal((await send(surgeon.me, [head.id, wrong.id])).code, 'CHANGED_ELSEWHERE');
  const sent = await send(surgeon.me, [head.id, tissue.id]);
  assert.equal(sent.status, 201, sent.message);
  const order = await prisma.labOrder.findUnique({ where: { id: sent.surgery.samples[0].labOrder.id } });
  assert.deepEqual([order.admissionId, order.note], [admission.id, 'Operation 1: Femoral head, Synovial tissue']);
  assert.equal((await send(surgeon.me, [head.id])).code, 'CHANGED_ELSEWHERE');
  assert.equal((await nurse.post(`${url}/samples/${head.id}/remove`, { reason: 'x' })).status, 404);
  assert.equal((await desk.get(`/hospital/admissions/${admission.id}`)).admission.account.total, 600);

  // Another piece for the same test, while the lab still has the first.
  const more = (await nurse.post(`${url}/samples`, { name: 'Bone marrow', requestKey: key() })).surgery.samples.at(-1);
  assert.equal((await send(surgeon.me, [more.id])).code, 'ALREADY_ORDERED');
  const { surgery: after } = await surgeon.me.post(`${url}/samples/send`, { sampleIds: [more.id], testIds: [histology.id], anyway: ['ALREADY_ORDERED'] });
  assert.equal(new Set(after.samples.filter((row) => row.labOrder).map((row) => row.labOrder.id)).size, 2);
});

test('readings and the recovery score, which holds a patient back until somebody says why', async () => {
  const { nurse, url, check, begin } = await newOperation();
  const read = (body) => nurse.post(`${url}/readings`, { pulse: 80, requestKey: key(), ...body });
  const score = (awake) => ({ movement: 2, breathing: 2, circulation: 2, awake, oxygen: 1 });
  assert.equal((await read()).code, 'WRONG_STATUS');
  await begin();
  assert.equal((await read({ takenAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() })).status, 400);
  const during = await read({ systolic: 120, diastolic: 80, oxygen: 98, carbonDioxide: 36 });
  assert.deepEqual([during.surgery.readings[0].inRecovery, during.surgery.readings[0].carbonDioxide], [false, 36]);
  await check('SIGN_OUT');
  assert.equal((await read({ score: { movement: 2 } })).status, 400);
  const low = (await read({ score: score(0) })).surgery.readings.at(-1);
  assert.deepEqual([low.scoreTotal, low.inRecovery], [7, true]);
  assert.equal((await nurse.post(`${url}/back-on-ward`)).code, 'LOW_SCORE');
  assert.equal((await nurse.post(`${url}/readings/${low.id}/cancel`, { reason: 'Wrong patient' })).surgery.readings.at(-1).cancelReason, 'Wrong patient');
  await read({ score: score(1) });
  assert.equal((await nurse.post(`${url}/back-on-ward`)).code, 'LOW_SCORE');
  const { surgery } = await nurse.post(`${url}/back-on-ward`, { note: 'Goes to intensive care' });
  assert.deepEqual([surgery.status, surgery.recoveryNote], ['DONE', 'Goes to intensive care']);
});

test('a difficult airway warns whoever sees the patient next', async () => {
  const { surgeon, url, begin, patient } = await newOperation();
  await begin();
  const note = { kind: 'ANAESTHESIA', type: 'GENERAL', airwayIs: 'DIFFICULT' };
  assert.equal((await surgeon.me.put(`${url}/notes`, note)).status, 400);
  const { surgery } = await surgeon.me.put(`${url}/notes`, { ...note, airway: 'Third attempt, video scope and bougie' });
  assert.deepEqual(surgery.alerts.warnings.map(({ kind, detail }) => [kind, detail]), [['AIRWAY', 'Third attempt, video scope and bougie']]);
  await surgeon.me.put(`${url}/notes`, { ...note, airway: 'Third attempt, video scope and bougie', events: 'None', version: 1, reason: 'Added events' });
  assert.equal(await prisma.patientWarning.count({ where: { patientId: patient.id } }), 1);
});

test('the report says how the rooms were used, and names nobody', async () => {
  const { admin, nurse, begin, check, patient } = await newOperation();
  await begin();
  await check('SIGN_OUT');
  const report = await admin.get('/hospital/reports/theatre');
  assert.deepEqual([report.rooms.length, report.totals.done, report.totals.late, report.rooms[0].averageDelay], [1, 1, 1, 30]);
  assert.equal(report.totals.plannedMinutes, 60);
  assert.ok(!JSON.stringify(report).includes(patient.name));
  assert.equal((await nurse.get('/hospital/reports/theatre')).status, 403);
});
