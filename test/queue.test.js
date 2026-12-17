import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { browser, HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

async function newQueue(count = 3) {
  const { admin } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const doctor = await newDoctor(admin);
  const visits = [];
  for (let i = 0; i < count; i += 1) {
    const patient = await newPatient(desk, { name: `Private name ${i}` });
    visits.push((await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id, reason: 'Private reason' })).appointment);
  }
  return { admin, desk, doctor, visits };
}

test('calling: in token order, each token once, and again by name', async () => {
  const { desk, doctor, visits } = await newQueue();
  const both = await Promise.all([doctor.me.post('/hospital/appointments/call-next'), desk.post('/hospital/appointments/call-next', { doctorId: doctor.id })]);
  assert.deepEqual(both.map((answer) => answer.appointment.tokenNo).sort(), [1, 2]);
  assert.equal((await doctor.me.post('/hospital/appointments/call-next')).appointment.tokenNo, 3);
  assert.equal((await doctor.me.post('/hospital/appointments/call-next')).code, 'QUEUE_EMPTY');
  const again = await desk.post(`/hospital/appointments/${visits[0].id}/call`);
  assert.equal(again.status, 200);
  assert.ok(again.appointment.calledAt);
  await desk.post(`/hospital/appointments/${visits[0].id}/complete`);
  assert.equal((await desk.post(`/hospital/appointments/${visits[0].id}/call`)).code, 'WRONG_STATUS');
  assert.equal((await desk.post('/hospital/appointments/call-next')).status, 400);
});

test("a doctor calls only their own patients, and a nurse calls nobody", async () => {
  const { admin, visits } = await newQueue(1);
  const other = await newDoctor(admin);
  const { me: nurse } = await newStaff(admin, 'NURSE');
  assert.equal((await other.me.post(`/hospital/appointments/${visits[0].id}/call`)).status, 404);
  assert.equal((await other.me.post('/hospital/appointments/call-next')).code, 'QUEUE_EMPTY');
  assert.equal((await nurse.post(`/hospital/appointments/${visits[0].id}/call`)).status, 403);
});

test('the screen: open to anyone with its address, tokens and rooms only', async () => {
  const { admin, desk, doctor, visits } = await newQueue(8);
  const visitor = browser();
  assert.equal((await admin.get('/hospital/waiting-room')).waitingRoom.code, null);
  const { code } = (await admin.post('/hospital/waiting-room')).waitingRoom;
  assert.equal(code.length, 20);
  assert.equal((await desk.post('/hospital/waiting-room')).status, 403);

  await doctor.me.post('/hospital/appointments/call-next');
  await desk.post(`/hospital/appointments/${visits[1].id}/call`);
  const answer = await visitor.get(`/board/${code}`);
  const [room] = answer.board.rooms;
  assert.deepEqual([room.token, room.next, room.more], [2, [3, 4, 5, 6, 7], 1]);
  assert.ok(!JSON.stringify(answer).includes('Private'));

  const { doctor: profile } = await admin.get(`/hospital/doctors/${doctor.id}`);
  const saved = await admin.put(`/hospital/doctors/${doctor.id}`, { ...profile, departmentId: null, room: 'Room 4' });
  assert.equal(saved.doctor.room, 'Room 4');
  assert.equal((await visitor.get(`/board/${code}`)).board.rooms[0].room, 'Room 4');

  const next = (await admin.post('/hospital/waiting-room')).waitingRoom.code;
  assert.equal((await visitor.get(`/board/${code}`)).status, 404);
  assert.equal((await visitor.get(`/board/${next}`)).status, 200);
  await admin.delete('/hospital/waiting-room');
  assert.equal((await visitor.get(`/board/${next}`)).status, 404);
  assert.equal((await visitor.get('/board/null')).status, 404);
});
