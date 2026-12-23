import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { hoursBetween, nextDose } from '../src/utils/doseTimes.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `chart-${++keys}`;
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

/** A patient in a bed since yesterday, with two medicines ordered on a round. */
async function newStay() {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: nurse } = await newStaff(admin, 'NURSE', 'Maya');
  const doctor = await newDoctor(admin);
  const { wards } = await admin.post('/hospital/wards', { name: 'General', dailyPrice: 100, bedCount: 12 });
  const admit = async (bed = 0) => {
    const patient = await newPatient(desk);
    const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: wards[0].beds[bed].id });
    await prisma.admission.update({ where: { id: admission.id }, data: { admittedAt: new Date(Date.now() - 24 * 60 * 60_000) } });
    return admission.id;
  };
  const id = await admit();
  const stay = `/hospital/admissions/${id}`;
  await doctor.me.post(`${stay}/rounds`, { findings: 'Fever', medicines: [{ name: 'Paracetamol', dose: '1 tablet', frequency: 'Every 6 hours' }, { name: 'Ceftriaxone', dose: '1 g' }], editor: key() });
  const { medicines } = (await nurse.get(`${stay}/chart`)).chart;
  const give = (values, who = nurse) => who.post(`${stay}/chart/medicines`, { prescribedId: medicines[0].id, outcome: 'GIVEN', requestKey: key(), ...values });
  return { admin, hospitalId, desk, nurse, doctor, id, stay, medicines, give, admit };
}

test('medicines: given, held or refused, never twice by accident, and not once the doctor stopped them', async () => {
  const { nurse, doctor, stay, medicines, give } = await newStay();
  assert.deepEqual(medicines.map((row) => row.name), ['Paracetamol', 'Ceftriaxone']);
  assert.equal((await give({ outcome: 'HELD' })).message, 'Why it was not given is required');
  assert.equal((await give({ givenAt: ago(-30) })).status, 400);
  assert.equal((await give({ givenAt: ago(60 * 48) })).status, 400); // before admission
  assert.equal((await give({ prescribedId: 999999 })).status, 400);

  const first = await give({ givenAt: ago(90) });
  assert.equal(first.chart.medicines[0].entries[0].dose, '1 tablet');
  // Two nurses at the same moment: one gives it, the other is asked.
  const both = await Promise.all([give({}), give({}, doctor.me)]);
  assert.deepEqual(both.map((answer) => answer.status).sort(), [201, 409]);
  assert.equal(both.find((answer) => answer.status === 409).code, 'GIVEN_RECENTLY');
  assert.equal((await give({ again: true })).status, 201);
  const requestKey = key();
  await give({ again: true, requestKey });
  const twice = await give({ again: true, requestKey }); // the same click, sent again
  assert.equal(twice.chart.medicines[0].entries.length, 4);
  assert.equal((await give({ outcome: 'REFUSED', note: 'Felt sick' })).chart.medicines[0].entries[0].note, 'Felt sick');

  assert.equal((await nurse.post(`${stay}/chart/stops`, { prescribedId: medicines[1].id })).status, 403);
  const stopped = await doctor.me.post(`${stay}/chart/stops`, { prescribedId: medicines[1].id, reason: 'Rash' });
  assert.equal(stopped.chart.medicines[1].stop.reason, 'Rash');
  assert.equal((await give({ prescribedId: medicines[1].id })).code, 'STOPPED');
  assert.equal((await give({ prescribedId: medicines[1].id, givenAt: ago(5) })).status, 201); // given before, written down late
});

test('a mistake is cancelled with a reason and stays to be seen', async () => {
  const { nurse, stay, give } = await newStay();
  const [entry] = (await give({})).chart.medicines[0].entries;
  const cancel = (body) => nurse.post(`${stay}/chart/medicines/${entry.id}/cancel`, body);
  assert.equal((await cancel({})).status, 400);
  const [cancelled] = (await cancel({ reason: 'Wrong patient' })).chart.medicines[0].entries;
  assert.equal(cancelled.cancelReason, 'Wrong patient');
  assert.equal((await cancel({ reason: 'Again' })).status, 404);
  assert.equal((await give({})).status, 201); // it no longer counts as given
  await assert.rejects(prisma.wardMedicine.update({ where: { id: entry.id }, data: { cancelReason: 'x' } }), /cannot be changed/);
  await assert.rejects(prisma.wardMedicine.deleteMany({ where: { id: entry.id } }), /cannot be changed/);
});

test('fluids add up by day, without what was cancelled', async () => {
  const { nurse, stay } = await newStay();
  const add = (kind, amountMl, measuredAt) => nurse.post(`${stay}/chart/fluids`, { kind, amountMl, measuredAt, requestKey: key() });
  assert.equal((await add('TEA', 100)).status, 400);
  assert.equal((await add('ORAL', 0)).status, 400);
  await add('DRIP', 500);
  await add('ORAL', 200);
  const { chart } = await add('URINE', 300);
  assert.deepEqual([chart.fluidDays[0].in, chart.fluidDays[0].out, chart.fluidDays[0].balance], [700, 300, 400]);
  const oral = chart.fluids.find((row) => row.kind === 'ORAL');
  const after = await nurse.post(`${stay}/chart/fluids/${oral.id}/cancel`, { reason: 'Other patient' });
  assert.equal(after.chart.fluidDays[0].balance, 200);
  assert.equal(after.chart.fluids.length, 3);
});

test('notes, handover and care plans; the board shows them bed by bed, and who needs readings', async () => {
  const { nurse, doctor, desk, stay, id, admit } = await newStay();
  const note = (kind, text) => nurse.post(`${stay}/chart/notes`, { kind, text, requestKey: key() });
  assert.equal((await note('HANDOVER', ' ')).status, 400);
  await note('HANDOVER', 'Watch the drip');
  await note('HANDOVER', 'Temperature at 10');
  await note('WOUND', 'Clean, 2 cm');
  const { chart } = await nurse.post(`${stay}/chart/plans`, { problem: 'Bed sores', goal: 'None', actions: 'Turn every 2 hours', requestKey: key() });
  assert.equal(chart.notes.length, 3);

  assert.equal((await nurse.put(`${stay}/chart/readings`, { hours: 30 })).status, 400);
  assert.ok((await nurse.put(`${stay}/chart/readings`, { hours: 4 })).chart.nextReadingAt);
  const tenth = await admit(9);
  const third = await admit(2);
  let [ward] = (await nurse.get('/hospital/ward-board')).wards;
  assert.deepEqual(ward.patients.map((row) => row.id), [id, third, tenth]); // bed 3 before bed 10
  const [row] = ward.patients;
  assert.deepEqual([row.handover.text, row.openPlans, row.isReadingDue, row.allergiesChecked], ['Temperature at 10', 1, true, false]);

  await nurse.post(`${stay}/vitals`, { pulse: 80, respiration: 18, pain: 0 });
  [ward] = (await doctor.me.get('/hospital/ward-board')).wards;
  assert.deepEqual([ward.patients[0].isReadingDue, ward.patients[0].vitals.respiration, ward.patients[0].vitals.pain], [false, 18, 0]);

  const plan = chart.plans[0];
  assert.equal((await nurse.post(`${stay}/chart/plans/${plan.id}/end`, { outcome: 'Skin is whole' })).chart.plans[0].outcome, 'Skin is whole');
  assert.equal((await nurse.post(`${stay}/chart/plans/${plan.id}/end`, { outcome: 'x' })).status, 404);
  assert.equal((await desk.get('/hospital/ward-board')).status, 403);
  assert.equal((await desk.get(`${stay}/chart`)).status, 403);
});

test('nothing is written once the patient has gone, and another stay cannot be reached through mine', async () => {
  const { desk, doctor, nurse, stay, id, give, admit } = await newStay();
  const other = await admit(1);
  const [entry] = (await give({})).chart.medicines[0].entries;
  assert.equal((await nurse.post(`/hospital/admissions/${other}/chart/medicines/${entry.id}/cancel`, { reason: 'x' })).status, 404);

  await doctor.me.post(`${stay}/summary`, { diagnosis: 'Better', editor: key() });
  const { account } = (await desk.get(stay)).admission;
  assert.equal((await desk.post(`${stay}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: account.total } })).status, 201);
  assert.equal((await give({})).status, 404); // nurses only see who is here
  assert.equal((await give({}, doctor.me)).code, 'NOT_ADMITTED');
  assert.equal((await doctor.me.get(`${stay}/chart`)).chart.isHere, false);
  assert.ok(id);
});

test('how often a medicine is given, read from the words of the doctor', () => {
  const hours = (text) => hoursBetween(text);
  assert.deepEqual(['Once a day', 'OD', 'Twice a day', 'twice daily', 'BD', 'Three times a day', 'TDS', '4 times a day', 'qid', 'Every 6 hours', 'q8h', '4-hourly', 'At bedtime'].map(hours), [24, 24, 12, 12, 12, 8, 8, 6, 6, 6, 8, 4, 24]);
  assert.deepEqual(['When needed', 'SOS', 'Every 4 hours when needed', 'Alternate days', 'Stat', '', null, 'Every 0 hours'].map(hours), Array(8).fill(null));
  // In other words, and by the numbers for morning, noon and night.
  assert.deepEqual(['Three times daily', '2 times daily', 'thrice a day', 'Every morning and evening', 'morning, noon and night', 'b.d.', 'Every six hours', '1-0-1', '1+1+1 after food', '½ - 0 - ½', '0-0-1'].map(hours), [8, 12, 8, 12, 8, 12, 6, 12, 8, 12, 24]);
  assert.deepEqual(['5 times daily', 'Twice weekly', 'Once daily on alternate days', 'Every 3 days', 'Morning or night', '0-0-0', '12-12-2026'].map(hours), Array(7).fill(null), 'not guessed at');

  const at = (hour) => new Date(Date.UTC(2026, 0, 1, hour));
  const next = (values, now) => nextDose({ frequency: 'Every 8 hours', orderedAt: at(0), ...values }, at(now));
  assert.deepEqual(next({}, 1), { dueAt: at(0), isLate: false });
  assert.equal(next({}, 3).isLate, true, 'a quarter of the time between doses');
  assert.deepEqual(next({ lastAt: at(4) }, 13), { dueAt: at(12), isLate: false });
  assert.equal(next({ duration: '1 day', lastAt: at(15) }, 23)?.dueAt.getTime(), at(23).getTime());
  assert.equal(next({ duration: '1 day', lastAt: at(17) }, 30), null, 'it has ended');
  assert.equal(next({ frequency: 'At bedtime' }, 12).isLate, false);
  const after = (minutes) => nextDose({ frequency: 'Every 8 hours', orderedAt: at(0), isTimeCritical: true }, new Date(at(0).getTime() + minutes * 60_000)).isLate;
  assert.deepEqual([after(30), after(31)], [false, true], 'half an hour when it matters');
});

test('what the pharmacist marks as time-critical is late after half an hour, on the chart and on the board', async () => {
  const { admin, nurse, stay, give } = await newStay();
  const { me: pharmacist } = await newStaff(admin, 'PHARMACIST');
  const { medicine } = await pharmacist.post('/hospital/pharmacy/medicines', { name: 'Paracetamol', form: 'TABLET', price: 1 });
  const { medicine: phenytoin } = await pharmacist.post('/hospital/pharmacy/medicines', { name: 'Phenytoin', strength: '100 mg', form: 'TABLET', price: 1 });
  // Every 6 hours and the last 6 hours and 40 minutes ago: usually late after an hour and a half.
  await give({ givenAt: ago(6 * 60 + 40) });
  const late = async () => {
    const [{ chart }, { wards }] = [await nurse.get(`${stay}/chart`), await nurse.get('/hospital/ward-board')];
    const [{ doses, lateDoses }] = wards[0].patients;
    return [chart.medicines[0].isTimeCritical, chart.medicines[0].due.isLate, doses[0].isTimeCritical, lateDoses.length];
  };
  assert.deepEqual(await late(), [false, false, false, 0]);

  const mark = (who, isTimeCritical) => who.put('/hospital/pharmacy/safety/time-critical', { medicineIds: [medicine.id], isTimeCritical });
  assert.equal((await mark(nurse, true)).status, 403);
  assert.deepEqual((await pharmacist.get('/hospital/pharmacy/safety')).usualTimeCritical.map((row) => row.id), [phenytoin.id]);
  const { timeCritical, highAlert } = await mark(pharmacist, true);
  assert.deepEqual([timeCritical.map((row) => row.id), highAlert], [[medicine.id], []]);
  assert.deepEqual(await late(), [true, true, true, 1]);
  await mark(pharmacist, false);
  assert.deepEqual(await late(), [false, false, false, 0]);
});

test('a late dose shows on the chart and on the board, until it is written down or stopped', async () => {
  const { hospitalId, nurse, doctor, stay, medicines, give } = await newStay();
  const board = async () => (await nurse.get('/hospital/ward-board')).wards[0].patients[0].lateDoses.map((row) => row.name);
  const lastGiven = async (hours) => {
    await prisma.$executeRaw`ALTER TABLE ward_medicines DISABLE TRIGGER USER`;
    await prisma.wardMedicine.updateMany({ where: { hospitalId }, data: { givenAt: new Date(Date.now() - hours * 60 * 60_000) } });
    await prisma.$executeRaw`ALTER TABLE ward_medicines ENABLE TRIGGER USER`;
  };
  const due = async () => (await nurse.get(`${stay}/chart`)).chart.medicines.map((row) => row.due?.isLate ?? null);
  assert.deepEqual([await board(), await due()], [[], [false, null]], 'ordered just now; the other says nothing about how often');

  await give({ givenAt: ago(60 * 5) });
  assert.deepEqual([await board(), await due()], [[], [false, null]]);
  // The last one was 8 hours ago, and it is every 6 hours.
  await lastGiven(8);
  assert.deepEqual([await board(), await due()], [['Paracetamol'], [true, null]]);
  await give({ outcome: 'HELD', note: 'Asleep' });
  assert.deepEqual(await board(), [], 'held is an answer too');

  // Ordered again on the next round: only the new order counts, even once it is stopped.
  await lastGiven(20);
  assert.deepEqual(await board(), ['Paracetamol']);
  await doctor.me.post(`${stay}/rounds`, { findings: 'Better', medicines: [{ name: 'paracetamol', dose: '1 tablet', frequency: 'Twice a day' }], editor: key() });
  assert.deepEqual(await board(), []);
  const [again] = (await nurse.get(`${stay}/chart`)).chart.medicines;
  await doctor.me.post(`${stay}/chart/stops`, { prescribedId: again.id, reason: 'No fever' });
  assert.deepEqual(await board(), []);
  assert.ok(medicines.length);
});

test('a medicine ordered again is the same medicine: due after the last dose, and asked about when just given', async () => {
  const { nurse, doctor, stay, give } = await newStay();
  await give({ givenAt: ago(20) });
  const reorder = await doctor.me.post(`${stay}/rounds`, { findings: 'Same', medicines: [{ name: 'Paracetamol', dose: '2 tablets', frequency: 'Every 6 hours' }], editor: key() });
  assert.equal(reorder.status, 201);
  const [again] = (await nurse.get(`${stay}/chart`)).chart.medicines;
  const hoursTo = (dueAt) => Math.round((new Date(dueAt) - Date.now()) / 3_600_000);
  assert.equal(hoursTo(again.due.dueAt), 6);
  assert.equal(hoursTo((await nurse.get('/hospital/ward-board')).wards[0].patients[0].doses[0].dueAt), 6, 'and on the board');
  assert.equal((await give({ prescribedId: again.id })).code, 'GIVEN_RECENTLY');
  assert.equal((await give({ prescribedId: again.id, again: true })).status, 201);
});

test('a dose written down late is held against every dose around that time, not only the last one', async () => {
  const { give } = await newStay();
  await give({ givenAt: ago(8 * 60) });
  await give({ givenAt: ago(60) });
  assert.equal((await give({ givenAt: ago(8 * 60 + 10) })).code, 'GIVEN_RECENTLY');
  assert.equal((await give({ givenAt: ago(4 * 60) })).status, 201);
});
