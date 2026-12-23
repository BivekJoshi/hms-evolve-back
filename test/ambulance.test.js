import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

let keys = 0;
const key = () => `ambulance-${++keys}`;
const A = '/hospital/ambulances';
const T = `${A}/trips`;

let admin, desk, nurse, service, first, second;

before(async () => {
  await startApp();
  ({ admin } = await newHospital());
  desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  nurse = (await newStaff(admin, 'NURSE')).me;
  service = (await admin.post('/hospital/services', { name: 'Ambulance, per km', price: 60 })).service;
  first = (await admin.post(A, { plateNo: 'BA 1  CHA 1234', driverName: 'Ram', driverPhone: '9841000001' })).ambulance;
  second = (await admin.post(A, { plateNo: 'BA 1 CHA 5678' })).ambulance;
});
after(stopApp);

const ok = (answer, status = 200) => {
  assert.equal(answer.status, status, answer.message);
  return answer;
};
const call = async (values) => ok(await desk.post(T, { callerName: 'Gita', callerPhone: '9841999999', pickUp: 'Kalanki', destination: 'Our hospital', requestKey: key(), ...values }), 201).trip;
const step = (id, name, at) => desk.post(`${T}/${id}/times`, { step: name, at });
const stateOf = async (id) => (await nurse.get(A)).ambulances.find((item) => item.id === id).state;

test('the vehicles: one of each number plate, added by the admin, in service or not', async () => {
  assert.equal(first.plateNo, 'BA 1 CHA 1234');
  assert.equal(first.state, 'FREE');
  assert.equal((await admin.post(A, { plateNo: 'BA 1 CHA 1234' })).status, 409);
  assert.equal((await desk.post(A, { plateNo: 'X' })).status, 403);
  assert.equal(ok(await desk.patch(`${A}/${second.id}`, { isInService: false })).ambulance.state, 'OFF');
  assert.equal((await desk.post(T, { callerName: 'Gita', pickUp: 'a', destination: 'b', ambulanceId: second.id, requestKey: key() })).code, 'NOT_IN_SERVICE');
  ok(await desk.patch(`${A}/${second.id}`, { isInService: true }));
  assert.equal((await nurse.patch(`${A}/${second.id}`, { isInService: false })).status, 403);
});

test('a trip from the call until it is back, with times in order', async () => {
  const trip = await call();
  assert.equal(trip.state, 'ASKED');
  assert.equal((await step(trip.id, 'LEFT')).code, 'NO_AMBULANCE');
  assert.equal(ok(await desk.post(`${T}/${trip.id}/send`, { ambulanceId: first.id })).trip.state, 'READY');
  assert.equal(await stateOf(first.id), 'OUT', 'nobody else can choose it');
  assert.equal((await step(trip.id, 'REACHED')).code, 'NOT_LEFT');
  assert.equal((await step(trip.id, 'LEFT', new Date(Date.now() - 3600_000).toISOString())).status, 400, 'before the call');
  const left = ok(await step(trip.id, 'LEFT')).trip;
  assert.equal(left.driverName, 'Ram');
  assert.equal((await desk.post(`${T}/${trip.id}/send`, { ambulanceId: second.id })).code, 'HAS_LEFT');
  ok(await step(trip.id, 'REACHED'));
  assert.equal((await step(trip.id, 'LEFT')).code, 'TOO_LATE');
  assert.equal((await step(trip.id, 'BACK', new Date(Date.now() + 3600_000).toISOString())).status, 400);
  assert.equal(ok(await step(trip.id, 'BACK')).trip.state, 'DONE');
  assert.equal(await stateOf(first.id), 'FREE');
  assert.equal((await desk.post(`${T}/${trip.id}/cancel`, { reason: 'x' })).code, 'DONE');
  const { rows, counts } = ok(await nurse.get(`${T}?list=DONE&search=kalanki`));
  assert.equal(rows[0].id, trip.id);
  assert.equal(counts.DONE, 1);
});

test('one ambulance, two calls at once: one gets it; cancelling frees it', async () => {
  const trips = await Promise.all([call(), call()]);
  const answers = await Promise.all(trips.map((trip) => desk.post(`${T}/${trip.id}/send`, { ambulanceId: first.id })));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  assert.equal(answers.find((answer) => answer.status === 409).code, 'AMBULANCE_OUT');
  const winner = trips[answers.findIndex((answer) => answer.status === 200)];
  assert.equal((await desk.post(`${T}/${winner.id}/cancel`, {})).status, 400);
  assert.equal(ok(await desk.post(`${T}/${winner.id}/cancel`, { reason: 'Went by taxi' })).trip.state, 'CANCELLED');
  assert.equal(await stateOf(first.id), 'FREE');
  assert.equal((await step(winner.id, 'LEFT')).code, 'CANCELLED');
  const requestKey = key();
  const [one, two] = await Promise.all([call({ requestKey }), call({ requestKey })]);
  assert.equal(one.id, two.id);
});

test('on its way to our emergency department, and the arrival it brought', async () => {
  const trip = await call({ comesHere: true, ambulanceId: first.id, patientName: 'A young man' });
  const coming = async () => ok(await nurse.get('/hospital/emergency')).coming.map((item) => item.id);
  assert.ok(!(await coming()).includes(trip.id));
  const arrive = (values) => nurse.post('/hospital/emergency', { unknown: { gender: 'MALE', roughAge: 20 }, complaint: 'Road accident', tripId: trip.id, requestKey: key(), ...values });
  assert.equal((await arrive()).code, 'NOT_GONE');
  ok(await step(trip.id, 'LEFT'));
  assert.ok((await coming()).includes(trip.id));
  const { visit } = ok(await arrive(), 201);
  assert.equal(visit.cameBy, 'AMBULANCE');
  assert.equal(visit.trip.id, trip.id);
  assert.ok(!(await coming()).includes(trip.id));
  const linked = ok(await desk.get(`${T}/${trip.id}`)).trip;
  assert.equal(linked.patient.id, visit.patient.id);
  assert.equal(linked.emergencyVisits[0].id, visit.id);
  assert.equal((await desk.post(`${T}/${trip.id}/cancel`, { reason: 'x' })).code, 'HAS_PATIENT');

  // The patient turns out to be somebody we know: the trip goes along
  const real = await newPatient(desk, { gender: 'MALE' });
  ok(await desk.post(`/hospital/emergency/${visit.id}/identify`, { patientId: real.id, reason: 'Licence in his pocket' }));
  assert.equal(ok(await desk.get(`${T}/${trip.id}`)).trip.patient.id, real.id);
  ok(await step(trip.id, 'BACK'));
});

test('the charge is an ordinary bill for a registered patient, once, and again after a refund', async () => {
  const pay = (more) => ({ payment: { method: 'CASH', requestKey: key(), expectedTotal: 600, services: [{ serviceId: service.id, quantity: 10 }], ...more } });
  const trip = await call({ ambulanceId: first.id });
  assert.equal((await desk.post(`${T}/${trip.id}/bill`, pay())).code, 'NO_PATIENT');
  const patient = await newPatient(desk);
  const { callerName, pickUp, destination } = trip;
  ok(await desk.put(`${T}/${trip.id}`, { callerName, pickUp, destination, patientId: patient.id }));
  assert.equal((await desk.post(`${T}/${trip.id}/bill`, pay())).code, 'NOT_LEFT');
  ok(await step(trip.id, 'LEFT'));
  assert.equal((await nurse.post(`${T}/${trip.id}/bill`, pay())).status, 403);
  const both = await Promise.all([desk.post(`${T}/${trip.id}/bill`, pay()), desk.post(`${T}/${trip.id}/bill`, pay())]);
  assert.deepEqual(both.map((answer) => answer.status).sort(), [201, 409]);
  const { bill } = both.find((answer) => answer.status === 201);
  assert.equal(bill.total, 600);
  assert.equal(bill.patient.id, patient.id);
  assert.equal((await desk.put(`${T}/${trip.id}`, { callerName, pickUp, destination })).code, 'PAID');
  ok(await admin.post(`/hospital/bills/${bill.id}/refund`, { method: 'CASH', reason: 'Wrong distance' }));
  assert.equal(ok(await desk.get(`${T}/${trip.id}`)).trip.paidBill, null);
  ok(await desk.post(`${T}/${trip.id}/bill`, pay()), 201);
});
