import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay, moveMonths } from '../src/utils/payMath.js';
import { newHospital, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `equipment-test-${++keys}`;
const AT = '/hospital/equipment';

test('months ahead, also from the end of a month', () => {
  assert.equal(moveMonths('2026-12-16', 6), '2027-06-16');
  assert.equal(moveMonths('2026-08-31', 6), '2027-02-28');
  assert.equal(moveMonths('2027-08-31', 6), '2028-02-29');
});

test('the register says what is due, and a service moves the date on', async () => {
  const { admin } = await newHospital();
  const today = localDay();
  const { equipment } = await admin.post(AT, { name: 'Anaesthetic machine', place: 'Theatre 1', serialNo: 'AM-1', serviceEvery: 6, calibrateEvery: 12, nextServiceOn: moveDay(today, -3) });
  assert.deepEqual([equipment.state, equipment.dueOn, equipment.nextCalibrationOn], ['LATE', moveDay(today, -3), moveMonths(today, 12)]);
  await admin.post(AT, { name: 'Stretcher' });
  const due = await admin.get(`${AT}?list=DUE`);
  assert.deepEqual([due.rows.length, due.counts.DUE, due.counts.IN_USE], [1, 1, 2]);
  assert.equal((await admin.get(`${AT}?search=theatre`)).rows.length, 1);

  const requestKey = key();
  await admin.post(`${AT}/${equipment.id}/events`, { kind: 'SERVICE', doneBy: 'Medi Service', requestKey });
  const { equipment: done } = await admin.post(`${AT}/${equipment.id}/events`, { kind: 'SERVICE', doneBy: 'Medi Service', requestKey });
  assert.deepEqual([done.nextServiceOn, done.events.length, done.state], [moveMonths(today, 6), 1, 'OK']);
  // An older one, written up later, is kept but changes nothing.
  const { equipment: older } = await admin.post(`${AT}/${equipment.id}/events`, { kind: 'SERVICE', day: '2026-01-10', requestKey: key() });
  assert.deepEqual([older.nextServiceOn, older.events.length], [moveMonths(today, 6), 2]);
  assert.equal((await admin.post(`${AT}/${equipment.id}/events`, { kind: 'SERVICE', day: moveDay(today, 1), requestKey: key() })).status, 400);
  await assert.rejects(prisma.equipmentEvent.deleteMany({ where: { equipmentId: equipment.id } }), /cannot be changed/);
});

test('anyone says that something is broken, the admin hears of it, and only the admin mends it', async () => {
  const { admin } = await newHospital();
  const { me: nurse } = await newStaff(admin, 'NURSE');
  const { me: accountant } = await newStaff(admin, 'ACCOUNTANT');
  const { equipment: { id } } = await admin.post(AT, { name: 'Patient monitor', place: 'Ward A' });
  assert.equal((await accountant.get(AT)).status, 403);
  assert.equal((await nurse.post(AT, { name: 'x' })).status, 403);
  assert.equal((await nurse.post(`${AT}/${id}/broken`, { requestKey: key() })).status, 400);
  assert.equal((await nurse.post(`${AT}/${id}/broken`, { note: 'Screen stays dark', requestKey: key() })).equipment.status, 'BROKEN');
  assert.ok((await admin.get('/hospital/notifications')).rows.some((notice) => notice.page === 'EQUIPMENT' && notice.targetId === id && /Screen stays dark/.test(notice.text)));
  assert.equal((await nurse.post(`${AT}/${id}/events`, { kind: 'REPAIR', requestKey: key() })).status, 403);
  assert.equal((await admin.post(`${AT}/${id}/events`, { kind: 'REPAIR', doneBy: 'Own technician', requestKey: key() })).equipment.status, 'IN_USE');
  assert.equal((await admin.post(`${AT}/${id}/events`, { kind: 'REPAIR', requestKey: key() })).code, 'NOT_BROKEN');
  assert.equal((await admin.post(`${AT}/${id}/events`, { kind: 'RETIRED', requestKey: key() })).status, 400);
  assert.equal((await admin.post(`${AT}/${id}/events`, { kind: 'RETIRED', note: 'Too old for parts', requestKey: key() })).equipment.status, 'RETIRED');
  assert.equal((await nurse.post(`${AT}/${id}/broken`, { note: 'x', requestKey: key() })).code, 'RETIRED');
  assert.equal((await admin.get(`${AT}?list=RETIRED`)).rows.length, 1);
});
