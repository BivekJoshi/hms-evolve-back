import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { atMinute, localDay } from '../src/utils/localTime.js';
import { periodBefore } from '../src/utils/period.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const DAY = '2026-05-05';
const at = (time, day = DAY) => atMinute(day, time * 60);
const minutesAgo = (count) => new Date(Date.now() - count * 60 * 1000);
let keys = 0;
const key = () => `waiting-${++keys}`;

test('a period is compared with one that is like it', () => {
  const today = '2026-12-16';
  const before = (from, to) => Object.values(periodBefore({ from, to }, today) ?? {}).join(' ');
  assert.equal(before('2026-12-01', '2026-12-16'), '2026-11-01 2026-11-16');
  assert.equal(before('2026-12-01', '2026-12-31'), '2026-11-01 2026-11-16'); // the days to come have nothing to compare
  assert.equal(before('2026-11-01', '2026-11-30'), '2026-10-01 2026-10-31');
  assert.equal(before('2026-03-01', '2026-03-31'), '2026-02-01 2026-02-28');
  assert.equal(before('2026-03-01', '2026-03-30'), '2026-02-01 2026-02-28');
  assert.equal(before('2026-07-01', '2026-09-30'), '2026-04-01 2026-06-30');
  assert.equal(before('2026-01-01', '2026-12-16'), '2025-01-01 2025-12-16');
  assert.equal(before('2026-12-10', '2026-12-16'), '2026-12-03 2026-12-09');
  assert.equal(before('2026-12-16', '2026-12-16'), '2026-12-15 2026-12-15');
  assert.equal(before('2027-01-01', '2027-01-31'), '');
});

/** A hospital whose visits can be put at any moment. */
async function newClinic() {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const [one, two] = [await newDoctor(admin, { name: 'Dr. One' }), await newDoctor(admin, { name: 'Dr. Two' })];
  const patient = await newPatient(desk);
  /** Times as hours of the day; `wrote` and `finished` are the doctor's notes. */
  const visit = (doctor, { came, called, booked, wrote, finished, status = 'COMPLETED', day = DAY, finishedDay = day }) =>
    prisma.appointment.create({
      data: {
        hospitalId, patientId: patient.id, doctorId: doctor.id, bookingCode: `W${String(++keys).padStart(7, '0')}`, status,
        isWalkIn: booked === undefined, startsAt: at(booked ?? came, day), endsAt: at((booked ?? came) + 0.25, day),
        checkedInAt: came === undefined ? null : at(came, day), calledAt: called === undefined ? null : at(called, day),
        ...(wrote === undefined ? {} : { consultation: { create: { hospitalId, patientId: patient.id, doctorId: doctor.id, createdAt: at(wrote, finishedDay), finishedAt: at(finished, finishedDay) } } }),
      },
    });
  const report = (day = DAY) => admin.get(`/hospital/reports/waiting?from=${day}&to=${day}`);
  return { admin, hospitalId, desk, one, two, patient, visit, report };
}

test('waits are counted from when someone could be seen, until they were', async () => {
  const { one, two, visit, report } = await newClinic();
  await visit(one, { came: 9, called: 9.5, wrote: 9.6, finished: 9.75 }); // half an hour, 15 minutes with the doctor
  await visit(one, { came: 8, booked: 10, called: 10.25 }); // two hours early: a quarter of an hour
  await visit(one, { came: 11.5, booked: 11, called: 12.5 }); // late: an hour from the door
  await visit(one, { came: 13, booked: 14, called: 13.5 }); // early, and seen before the time: no wait
  await visit(two, { came: 9, wrote: 9.75, finished: 10 }); // nobody pressed "call": from the notes
  await visit(two, { came: 9, wrote: 8, finished: 9, finishedDay: '2026-05-06' }); // written the day after: not known
  await visit(two, { came: 9, called: 10, status: 'CANCELLED' });
  await visit(two, { booked: 15, status: 'NO_SHOW' });

  const { totals, doctors, hours, before: earlier } = await report();
  assert.deepEqual(totals, { came: 6, timed: 5, half: 30, most: 54, longest: 60, visit: 15, missed: 1 });
  assert.deepEqual(doctors.map(({ name, came, timed, half, longest, missed }) => [name, came, timed, half, longest, missed]), [['Dr. One', 4, 4, 22, 60, 0], ['Dr. Two', 2, 1, 45, 45, 1]]);
  assert.deepEqual(hours, [{ hour: 8, came: 1, half: 15 }, { hour: 9, came: 3, half: 38 }, { hour: 11, came: 1, half: 60 }, { hour: 13, came: 1, half: 0 }]);
  assert.deepEqual([earlier.from, earlier.totals.came, earlier.totals.half], ['2026-05-04', 0, null]);

  const next = await report('2026-05-06');
  assert.deepEqual(next.totals, { came: 0, timed: 0, half: null, most: null, longest: null, visit: null, missed: 0 });
  assert.deepEqual(next.before.totals, totals);
});

test('results and medicines: from the order until they are ready', async () => {
  const { admin, hospitalId, patient, one, visit, report } = await newClinic();
  const common = { hospitalId, patientId: patient.id, orderedById: one.id, status: 'DONE' };
  let sampleNo = 0;
  const lab = (from, sampled, to, more) => prisma.labOrder.create({ data: { ...common, createdAt: at(from), doneAt: at(to), samples: { create: { hospitalId, type: 'BLOOD', sampleNo: ++sampleNo, takenById: one.id, takenAt: at(sampled) } }, ...more } });
  await lab(9, 9.5, 11);
  await lab(9, 9.25, 10, { isUrgent: true });
  const sent = await lab(9, 9.5, 20);
  const other = await prisma.outsideLab.create({ data: { hospitalId, name: 'Elsewhere' } });
  await prisma.sendOut.create({ data: { hospitalId, orderId: sent.id, labId: other.id, sentById: one.id, requestKey: key(), status: 'BACK', closedAt: at(20), closedById: one.id } });
  await prisma.imagingOrder.create({ data: { ...common, createdAt: at(10), doneAt: at(10.5) } });
  const { id } = await visit(one, { came: 9, called: 9.1, wrote: 9.2, finished: 9.5 });
  const { consultation } = await prisma.appointment.findUnique({ where: { id }, select: { consultation: { select: { id: true } } } });
  const { service } = await admin.post('/hospital/services', { name: 'Medicines', price: 10 });
  for (const time of [9.75, 15]) {
    const { bill } = await admin.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity: 1 }], method: 'CASH', requestKey: key(), expectedTotal: 10 });
    await prisma.dispense.create({ data: { hospitalId, billId: bill.id, patientId: patient.id, consultationId: consultation.id, createdById: one.id, createdAt: at(time) } });
  }

  const { ready } = await report();
  assert.deepEqual(ready.map(({ what, done, half, own }) => [what, done, half, own]), [['LAB_URGENT', 1, 60, 45], ['LAB', 1, 120, 90], ['IMAGING', 1, 30, null], ['MEDICINES', 1, 15, null]]);
  assert.equal((await admin.get('/hospital/reports/waiting?from=2026-05-06&to=2026-05-06')).ready.length, 0);
});

test('limits: set by the admin, and shown to those who can help once they are passed', async () => {
  const { admin, hospitalId, desk, one, patient } = await newClinic();
  const { me: lab } = await newStaff(admin, 'LAB_TECHNICIAN');
  assert.deepEqual((await admin.get('/hospital/warnings')).warnings, []);
  assert.deepEqual((await admin.get('/hospital/limits')).limits, { WAIT_MINUTES: null, WAITING_COUNT: null, BEDS_PERCENT: null, LAB_MINUTES: null });
  assert.equal((await desk.put('/hospital/limits', { WAIT_MINUTES: 10 })).status, 403);
  for (const bad of [{ WAIT_MINUTES: 1 }, { WAIT_MINUTES: 'soon' }, { BEDS_PERCENT: 100 }, { LAB_MINUTES: 1.5 }]) assert.equal((await admin.put('/hospital/limits', bad)).status, 400);
  const { limits } = await admin.put('/hospital/limits', { WAIT_MINUTES: '30', WAITING_COUNT: 1, BEDS_PERCENT: 50, LAB_MINUTES: 60 });
  assert.deepEqual(limits, { WAIT_MINUTES: 30, WAITING_COUNT: 1, BEDS_PERCENT: 50, LAB_MINUTES: 60 });

  const wait = (checkedInAt, more) =>
    prisma.appointment.create({ data: { hospitalId, patientId: patient.id, doctorId: one.id, bookingCode: `L${String(++keys).padStart(7, '0')}`, status: 'CHECKED_IN', isWalkIn: true, startsAt: checkedInAt, endsAt: new Date(+checkedInAt + 4 * 60 * 60 * 1000), checkedInAt, tokenDay: new Date(`${localDay()}T00:00:00Z`), tokenNo: ++keys, ...more } });
  const { id } = await wait(minutesAgo(50));
  await wait(minutesAgo(40), { calledAt: new Date() }); // with the doctor
  assert.deepEqual((await desk.get('/hospital/warnings')).warnings, [{ kind: 'WAIT_MINUTES', above: 30, count: 1, value: 50 }]);
  await wait(minutesAgo(90), { isWalkIn: false, startsAt: new Date(Date.now() + 60 * 60 * 1000) }); // came early: not waiting yet
  assert.equal((await desk.get('/hospital/warnings')).warnings.length, 1);
  await wait(minutesAgo(5));
  assert.deepEqual((await desk.get('/hospital/warnings')).warnings.at(-1), { kind: 'WAITING_COUNT', above: 1, value: 2 });

  const { wards: [ward] } = await admin.post('/hospital/wards', { name: 'General', dailyPrice: 0, bedCount: 2 });
  for (const bed of [0, 1]) {
    const { id: patientId } = await newPatient(desk);
    await desk.post('/hospital/admissions', { patientId, doctorId: one.id, bedId: ward.beds[bed].id });
  }
  await prisma.labOrder.create({ data: { hospitalId, patientId: patient.id, orderedById: one.id, status: 'SAMPLED', samples: { create: { hospitalId, type: 'BLOOD', sampleNo: 1, takenById: one.id, takenAt: minutesAgo(75) } } } });
  assert.deepEqual((await lab.get('/hospital/warnings')).warnings, [{ kind: 'LAB_MINUTES', above: 60, count: 1, value: 75 }]);
  assert.deepEqual((await admin.get('/hospital/warnings')).warnings.map(({ kind, value }) => [kind, value]), [['WAIT_MINUTES', 50], ['WAITING_COUNT', 2], ['BEDS_PERCENT', 100], ['LAB_MINUTES', 75]]);

  await one.me.post(`/hospital/appointments/${id}/call`);
  await admin.put('/hospital/limits', { WAIT_MINUTES: 30, BEDS_PERCENT: '' });
  assert.deepEqual((await admin.get('/hospital/warnings')).warnings, []);
});
