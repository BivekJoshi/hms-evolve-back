import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `handover-${++keys}`;
const BOARD = '/hospital/ward-board';

async function newWard() {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const maya = await newStaff(admin, 'NURSE', 'Maya');
  const rita = await newStaff(admin, 'NURSE', 'Rita');
  const doctor = await newDoctor(admin);
  const { wards } = await admin.post('/hospital/wards', { name: 'General', dailyPrice: 100, bedCount: 6 });
  const ward = wards[0];
  const admit = async (bed, values = {}) => {
    const patient = await newPatient(desk);
    const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: ward.beds[bed].id, ...values });
    return { id: admission.id, at: `/hospital/admissions/${admission.id}`, patientId: patient.id, admission };
  };
  return { admin, hospitalId, desk, maya, rita, doctor, ward, admit };
}

test('a doctor says how soon a bed is needed, and the most urgent are at the top', async () => {
  const { desk, doctor, ward } = await newWard();
  const today = localDay();
  const ask = async (body) => {
    const patient = await newPatient(desk);
    const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
    return doctor.me.post(`/hospital/appointments/${appointment.id}/admission`, body);
  };
  assert.equal((await ask({ urgency: 'SOON' })).status, 400);
  assert.equal((await ask({ expectedDays: 0.5 })).status, 400);
  for (const body of [{}, { urgency: 'EMERGENCY', expectedDays: 3 }, { urgency: 'URGENT' }]) assert.equal((await ask(body)).status, 201);

  const { rows } = await desk.get('/hospital/admissions?status=REQUESTED');
  assert.deepEqual(rows.map((row) => row.urgency), ['EMERGENCY', 'URGENT', 'ROUTINE']);
  const { rows: notices } = await desk.get('/hospital/notifications');
  assert.deepEqual(notices.map((notice) => notice.isUrgent), [true, true, false]);

  // The day home counts from the day there was a bed.
  const { admission } = await desk.post(`/hospital/admissions/${rows[0].id}/admit`, { bedId: ward.beds[0].id });
  assert.equal(admission.homeOn, moveDay(today, 3));
  const put = (homeOn) => doctor.me.put(`/hospital/admissions/${admission.id}/home-day`, { homeOn });
  assert.equal((await put(moveDay(today, -1))).status, 400);
  assert.equal((await desk.put(`/hospital/admissions/${admission.id}/home-day`, { homeOn: today })).status, 403);
  assert.equal((await put(moveDay(today, 1))).admission.homeOn, moveDay(today, 1));
  const { wards } = await desk.get('/hospital/wards');
  assert.equal(wards[0].beds[0].patient.homeOn, moveDay(today, 1));
  assert.equal((await put(null)).admission.homeOn, null);
});

test('how the patient leaves is written with the summary', async () => {
  const { desk, doctor, admit, admin } = await newWard();
  const { at, patientId } = await admit(0);
  const write = (values) => doctor.me.post(`${at}/summary`, { diagnosis: 'Pneumonia', editor: key(), ...values });
  assert.equal((await write({ outcome: 'CURED' })).status, 400);
  assert.equal((await write({ outcome: 'REFERRED' })).message, 'Where they go is required');
  assert.equal((await write({ outcome: 'DIED' })).code, 'NO_DEATH');
  const { admission } = await write({ outcome: 'AGAINST_ADVICE', outcomeNote: 'Wants to be at home' });
  assert.deepEqual([admission.outcome, admission.outcomeNote], ['AGAINST_ADVICE', 'Wants to be at home']);
  assert.equal((await doctor.me.post(`${at}/keep`)).admission.outcome, null);

  // Once the death is on record it is the only way it can end.
  assert.equal((await doctor.me.post(`/hospital/records/${patientId}/death`, { diedAt: new Date(Date.now() - 60_000).toISOString(), place: 'HERE', cause: 'Sepsis' })).status, 201);
  assert.equal((await write({ outcome: 'HOME' })).admission.outcome, 'DIED');
  const { account } = (await desk.get(at)).admission;
  assert.equal((await desk.post(`${at}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: account.total } })).status, 201);
  const today = localDay();
  assert.deepEqual((await admin.get(`/hospital/reports/beds?from=${today}&to=${today}`)).outcomes, { DIED: 1 });
});

test('a patient has one nurse at a time, and the turns are kept', async () => {
  const { desk, maya, rita, doctor, admit } = await newWard();
  const { at, id } = await admit(0);
  const give = (nurseId, who = maya.me) => who.put(`${at}/nurse`, { nurseId });
  const other = await newHospital();
  const stranger = await newStaff(other.admin, 'NURSE');
  assert.equal((await give(doctor.id)).status, 400); // not a nurse
  assert.equal((await give(stranger.id)).status, 400);
  assert.equal((await give(maya.id, desk)).status, 403);
  assert.deepEqual((await give(maya.id)).admission.nurse, { id: maya.id, name: 'Maya' });
  await Promise.all([give(rita.id), give(rita.id, rita.me)]);
  assert.deepEqual((await maya.me.get(BOARD)).wards[0].patients[0].nurse, { id: rita.id, name: 'Rita' });
  assert.equal(await prisma.patientNurse.count({ where: { admissionId: id } }), 2);
  assert.equal((await give(null)).admission.nurse, null);
  assert.deepEqual((await maya.me.get(`${BOARD}/nurses`)).nurses.map((nurse) => nurse.name), ['Maya', 'Rita']);
});

test('another doctor is responsible: the desk or a doctor says so, both hear it, and the log keeps whose turn it was', async () => {
  const { admin, desk, maya, doctor, admit } = await newWard();
  const next = await newDoctor(admin, { name: 'Dr Next' });
  const { at, id, patientId, admission } = await admit(0);
  const { doctor: first, patient } = admission;
  const give = (doctorId, who = desk) => who.put(`${at}/doctor`, { doctorId });
  const stranger = await newDoctor((await newHospital()).admin);
  assert.deepEqual([(await give(stranger.id)).status, (await give(maya.id)).status, (await give()).status], [404, 404, 400]);
  assert.equal((await give(next.id, maya.me)).status, 403);

  const given = await give(next.id);
  assert.deepEqual([given.message, given.admission.doctor], [`Dr Next is responsible now, instead of ${first.name}`, { id: next.id, name: 'Dr Next' }]);
  assert.equal((await give(next.id)).status, 200, 'twice is no harm, and no news');
  for (const { me } of [doctor, next]) {
    const { rows } = await me.get('/hospital/notifications');
    assert.deepEqual(rows.map((row) => [row.text, row.page, row.targetId]), [[`Dr Next is responsible for ${patient.name} now`, 'STAY', id]]);
  }

  assert.equal((await give(doctor.id, doctor.me)).admission.doctor.id, doctor.id, 'a doctor takes them over alone');
  assert.equal((await give(next.id, doctor.me)).admission.doctor.id, next.id, 'and hands them on');
  const { rows } = await admin.get(`/hospital/audit?patientId=${patientId}`);
  assert.deepEqual(rows.filter((row) => row.address.endsWith('/doctor') && row.text !== 'Saved').map((row) => row.text), [
    `Dr Next is responsible now, instead of ${first.name}`, `${first.name} is responsible now, instead of Dr Next`, `Dr Next is responsible now, instead of ${first.name}`,
  ]);

  await next.me.post(`${at}/summary`, { diagnosis: 'Fever', editor: key() });
  assert.equal((await desk.post(`${at}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: 100 } })).status, 201);
  assert.equal((await give(doctor.id)).code, 'NOT_ADMITTED');
  assert.deepEqual([(await next.me.get(at)).status, (await doctor.me.get(at)).status], [200, 404], 'later it is the patient of the one who had them last');
});

test('a ward is handed over with what is late and why, and the next nurse signs for it', async () => {
  const { hospitalId, admin, maya, rita, doctor, desk, ward, admit } = await newWard();
  const hand = (values = {}, who = maya.me) => who.post(`${BOARD}/handovers`, { wardId: ward.id, requestKey: key(), ...values });
  assert.equal((await hand()).code, 'WARD_EMPTY');
  const [one, two] = [await admit(0), await admit(1)];
  await maya.me.put(`${one.at}/nurse`, { nurseId: maya.id });
  await rita.me.put(`${two.at}/nurse`, { nurseId: rita.id });
  await maya.me.post(`${one.at}/chart/notes`, { kind: 'HANDOVER', text: 'Watch the drip', requestKey: key() });

  // A dose is due now; two hours later it is late.
  await doctor.me.post(`${one.at}/rounds`, { findings: 'Fever', medicines: [{ name: 'Paracetamol', dose: '1 tablet', frequency: 'Every 6 hours' }, { name: 'Zinc', frequency: 'When needed' }], editor: key() });
  const doses = async () => (await maya.me.get(BOARD)).wards[0].patients[0].doses;
  assert.deepEqual((await doses()).map(({ name, isLate }) => [name, isLate]), [['Paracetamol', false]]);
  await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    prisma.$executeRaw`UPDATE consultations SET finished_at = finished_at - interval '3 hours' WHERE admission_id = ${one.id}`,
    prisma.$executeRaw`UPDATE admissions SET admitted_at = admitted_at - interval '4 hours' WHERE id = ${one.id}`,
  ]);
  assert.equal((await doses())[0].isLate, true);

  // Rita is on the roster for this ward.
  await admin.post('/hospital/hr/roster', { staffIds: [rita.id], wardId: ward.id, days: [localDay()], start: '00:00', end: '23:59' });
  assert.equal((await hand()).code, 'SAY_WHY');
  assert.equal((await hand({}, desk)).status, 403);
  const requestKey = key();
  const both = await Promise.all([1, 2].map(() => hand({ note: 'Quiet night', lateReason: 'Not in the pharmacy', requestKey })));
  assert.deepEqual(both.map((answer) => answer.status), [201, 201]);
  assert.equal(await prisma.wardHandover.count({ where: { hospitalId } }), 1);

  const { handover } = (await rita.me.get(BOARD)).wards[0];
  assert.deepEqual([handover.givenBy, handover.note, handover.lateReason, handover.takenBy, handover.canTake], ['Maya', 'Quiet night', 'Not in the pharmacy', null, true]);
  assert.equal((await rita.me.get('/hospital/notifications')).rows[0].page, 'WARD_BOARD');
  const take = (who) => who.post(`${BOARD}/handovers/${handover.id}/take`);
  assert.equal((await take(maya.me)).status, 400);
  const taken = await Promise.all([take(rita.me), take(doctor.me)]);
  assert.deepEqual(taken.map((answer) => answer.status).sort(), [200, 409]);

  // Maya's patients are Rita's now, if it was Rita who signed.
  const board = (await rita.me.get(BOARD)).wards[0];
  assert.equal(board.patients[0].nurse.name, board.handover.takenBy === 'Rita' ? 'Rita' : 'Maya');
  assert.equal(board.patients[1].nurse.name, 'Rita');

  const { handovers } = await rita.me.get(`/hospital/wards/${ward.id}/handovers`);
  assert.deepEqual(handovers[0].lines.map((line) => [line.bedName, line.lateDoses, line.note]), [['1', ['Paracetamol'], 'Watch the drip'], ['2', [], null]]);
  await assert.rejects(prisma.wardHandover.update({ where: { id: handover.id }, data: { note: 'x' } }), /cannot be changed/);
  await assert.rejects(prisma.wardHandoverLine.deleteMany({ where: { handoverId: handover.id } }), /cannot be changed/);
});
