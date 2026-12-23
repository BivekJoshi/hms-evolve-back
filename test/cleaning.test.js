import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `cleaning-test-${++keys}`;
const AT = '/hospital/cleaning';

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}

async function newWard() {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin);
  const people = {};
  for (const [name, role] of Object.entries({ desk: 'RECEPTIONIST', nurse: 'NURSE', cleaner: 'STAFF', colleague: 'STAFF', accountant: 'ACCOUNTANT' })) people[name] = (await newStaff(admin, role)).me;
  const { desk } = people;
  const { wards: [ward] } = await must(admin.post('/hospital/wards', { name: 'General', dailyPrice: 0, bedCount: 3 }));
  const [first, second, third] = ward.beds;
  const admit = async (bedId, more) => desk.post('/hospital/admissions', { patientId: (await newPatient(desk)).id, doctorId: doctor.id, bedId, ...more });
  const states = async () => (await must(desk.get('/hospital/wards'))).wards[0].beds.map((bed) => bed.cleaning);
  const open = async () => (await must(people.cleaner.get(AT))).wards.flatMap((place) => place.tasks);
  const leave = async (admissionId) => {
    await must(doctor.me.post(`/hospital/admissions/${admissionId}/summary`, { diagnosis: 'Better', editor: key() }));
    await must(desk.post(`/hospital/admissions/${admissionId}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: 0 } }));
  };
  return { admin, hospitalId, doctor, ...people, ward, first, second, third, admit, states, open, leave };
}

test('a bed somebody left has to be cleaned, and is given before that only to who says so', async () => {
  const { desk, nurse, cleaner, colleague, ward, first, second, admit, states, open, leave } = await newWard();
  assert.deepEqual(await states(), ['READY', 'READY', 'READY']);
  const { admission } = await must(admit(first.id));
  assert.deepEqual(await open(), []);

  await must(desk.post(`/hospital/admissions/${admission.id}/move`, { bedId: second.id }));
  assert.deepEqual(await states(), ['TO_CLEAN', 'READY', 'READY']);
  const [task] = await open();
  assert.deepEqual([task.kind, task.place, task.status, task.bed.isTaken], ['BED', 'Bed 1', 'TO_DO', false]);
  const { rows: [notice] } = await must(cleaner.get('/hospital/notifications'));
  assert.deepEqual([notice.page, notice.text], ['CLEANING', 'Bed 1 in General is empty and has to be cleaned']);

  const refused = await admit(first.id);
  assert.deepEqual([refused.status, refused.code], [409, 'BED_NOT_CLEAN']);
  await must(cleaner.post(`${AT}/${task.id}/start`));
  assert.equal((await colleague.post(`${AT}/${task.id}/start`)).code, 'STARTED');
  assert.deepEqual(await states(), ['BEING_CLEANED', 'READY', 'READY']);
  assert.match((await admit(first.id)).message, /still being cleaned/);
  await must(cleaner.post(`${AT}/${task.id}/done`, { result: 'New mattress cover' }));
  assert.equal((await cleaner.post(`${AT}/${task.id}/done`)).code, 'CLEANING_CLOSED');
  assert.deepEqual(await states(), ['READY', 'READY', 'READY']);
  await must(admit(first.id));

  // Going home leaves a bed too. An emergency gets it all the same, and it stays on the list.
  await leave(admission.id);
  assert.deepEqual(await states(), ['READY', 'TO_CLEAN', 'READY']);
  assert.equal((await admit(second.id)).code, 'BED_NOT_CLEAN');
  const { admission: urgent } = await must(admit(second.id, { anyway: ['BED_NOT_CLEAN'] }));
  const [waiting] = await open();
  assert.deepEqual([waiting.bed.name, waiting.bed.isTaken], ['2', true]);
  await must(nurse.post(`${AT}/${waiting.id}/start`));
  // They leave while it is still being cleaned: it begins again, once.
  await leave(urgent.id);
  const again = await open();
  assert.deepEqual([again.length, again[0].id, again[0].status, again[0].startedBy], [1, waiting.id, 'TO_DO', null]);

  const { rows } = await must(cleaner.get(`${AT}?list=CLOSED`));
  assert.deepEqual([rows.length, rows[0].result, rows[0].status, Boolean(rows[0].closedBy), rows[0].ward.name], [1, 'New mattress cover', 'DONE', true, ward.name]);
  await assert.rejects(prisma.cleaningTask.update({ where: { id: rows[0].id }, data: { result: 'Other' } }));
});

test('moving into a bed that is not clean asks as well', async () => {
  const { desk, first, second, third, admit, states } = await newWard();
  const { admission } = await must(admit(first.id));
  const move = (bedId, more) => desk.post(`/hospital/admissions/${admission.id}/move`, { bedId, ...more });
  await must(move(second.id));
  assert.equal((await move(first.id)).code, 'BED_NOT_CLEAN');
  assert.equal((await must(desk.get(`/hospital/admissions/${admission.id}`))).admission.bed.bedName, '2'); // nothing was changed
  await must(move(first.id, { anyway: ['BED_NOT_CLEAN'] }));
  assert.deepEqual(await states(), ['TO_CLEAN', 'TO_CLEAN', 'READY']);
  await must(move(third.id));
  assert.deepEqual(await states(), ['TO_CLEAN', 'TO_CLEAN', 'READY']);
});

test('asked for by anyone who sees it, done by who cleans, and nobody is named', async () => {
  const { admin, hospitalId, desk, nurse, cleaner, accountant, ward, third, admit, open } = await newWard();
  const { admission } = await must(admit(third.id));
  const body = { kind: 'SPILL', wardId: ward.id, place: 'By the door', isUrgent: true, note: 'Slippery', requestKey: key() };
  await must(desk.post(AT, body));
  await must(desk.post(AT, body)); // sent twice
  await must(nurse.post(AT, { kind: 'ROUND', wardId: ward.id, requestKey: key() }));
  await must(nurse.post(AT, { kind: 'OTHER', place: 'Toilet, first floor', requestKey: key() }));
  await must(nurse.post(AT, { kind: 'BED', bedId: third.id, requestKey: key() }));
  assert.equal((await nurse.post(AT, { kind: 'BED', bedId: third.id, requestKey: key() })).code, 'ALREADY_ASKED');
  for (const bad of [{ kind: 'WALL' }, { kind: 'SPILL' }, { kind: 'BED' }, { kind: 'BED', bedId: 999999 }, { kind: 'ROUND', wardId: 999999 }]) {
    assert.equal((await nurse.post(AT, { requestKey: key(), ...bad })).status, 400, JSON.stringify(bad));
  }
  const answer = await must(cleaner.get(AT));
  assert.deepEqual(answer.wards.map((place) => [place.name, place.tasks.length]), [['General', 3], [null, 1]]);
  assert.equal(answer.wards[0].tasks[0].kind, 'SPILL'); // the urgent one first
  const { name } = admission.patient;
  assert.ok(!JSON.stringify(answer).includes(name));
  assert.deepEqual((await must(cleaner.get(`${AT}/places`))).wards[0].beds.length, 3);

  const [spill] = await open();
  assert.equal((await desk.post(`${AT}/${spill.id}/done`)).status, 403);
  assert.equal((await accountant.get(AT)).status, 403);
  assert.equal((await cleaner.post(`${AT}/${spill.id}/cancel`)).status, 400);
  await must(cleaner.post(`${AT}/${spill.id}/cancel`, { reason: 'It was dry' }));
  const round = (await open()).find((task) => task.kind === 'ROUND');
  await must(cleaner.post(`${AT}/${round.id}/done`)); // without saying it began
  assert.equal((await must(admin.get(`${AT}?list=CLOSED`))).total, 2);
  assert.equal(await prisma.auditEntry.count({ where: { hospitalId, text: 'Cleaned' } }), 1);
});

test('at the same moment: one cleaner takes it, and one bed is on the list once', async () => {
  const { nurse, desk, cleaner, colleague, first, open } = await newWard();
  const asked = await Promise.all([nurse, desk, cleaner].map((person) => person.post(AT, { kind: 'BED', bedId: first.id, requestKey: key() })));
  assert.deepEqual(asked.map((answer) => answer.status).sort(), [201, 409, 409]);
  const [task] = await open();
  const started = await Promise.all([cleaner, colleague].map((person) => person.post(`${AT}/${task.id}/start`)));
  assert.deepEqual(started.map((answer) => answer.status).sort(), [200, 409]);
});

test('a patient can leave at the very moment the cleaner says that the bed is done', async () => {
  const { desk, cleaner, first, second, third, admit, open } = await newWard();
  const { admission } = await must(admit(first.id));
  const move = (bedId) => desk.post(`/hospital/admissions/${admission.id}/move`, { bedId, anyway: ['BED_NOT_CLEAN'] });
  await must(move(second.id));
  await must(move(first.id)); // into the bed that is still to be cleaned
  const task = (await open()).find((row) => row.bed.id === first.id);
  const { id: closedById } = await prisma.user.findFirst({ where: { role: 'STAFF' }, select: { id: true } });
  let left;
  await prisma.$transaction(async (tx) => {
    await tx.cleaningTask.update({ where: { id: task.id }, data: { status: 'DONE', closedAt: new Date(), closedById } });
    left = move(third.id); // sees the task still open, and waits for this
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
  await must(left);
  const again = (await open()).filter((row) => row.bed.id === first.id);
  assert.deepEqual([again.length, again[0].id === task.id, again[0].status], [1, false, 'TO_DO']);
  assert.equal((await must(cleaner.get(`${AT}?list=CLOSED`))).rows[0].id, task.id);
});
