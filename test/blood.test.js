import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, PASSWORD, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `blood-test-${++keys}`;
const BLOOD = '/hospital/blood';
const inDays = (days) => moveDay(localDay(), days);
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}
async function refused(answer, code, status = 409) {
  const result = await answer;
  assert.deepEqual([result.status, result.code], [status, code], result.message);
  return result;
}

/** A hospital with a blood bank, a ward and someone in bed. */
async function newBank({ tests = [] } = {}) {
  const { admin, hospitalId } = await newHospital();
  const lab = (await newStaff(admin, 'LAB_TECHNICIAN')).me;
  const doctor = await newDoctor(admin);
  const nurse = await newStaff(admin, 'NURSE');
  const second = await newStaff(admin, 'NURSE');
  const desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  const { wards } = await must(admin.post('/hospital/wards', { name: 'Ward', dailyPrice: 0, bedCount: 5 }));
  const beds = wards[0].beds.map((bed) => bed.id);
  const testIds = [];
  for (const name of tests) testIds.push((await must(lab.post(`${BLOOD}/setup/tests`, { name }))).setup.tests.find((item) => item.name === name).id);
  const admit = async () => {
    const patient = await newPatient(desk);
    const { admission } = await must(desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: beds.shift() }));
    return { ...patient, admissionId: admission.id, at: `/hospital/records/${patient.id}/blood` };
  };
  return { admin, hospitalId, lab, doctor: doctor.me, doctorId: doctor.id, nurse: nurse.me, second, desk, admit, beds, testIds };
}

let bags = 0;
/** A unit from another blood bank, still to be tested. */
const receive = async (lab, values = {}) =>
  (await must(lab.post(`${BLOOD}/units`, { component: 'RED_CELLS', bloodGroup: 'O-', volumeMl: 300, source: 'Red Cross', sourceNo: `RC-${++bags}`, expiresOn: inDays(20), requestKey: key(), ...values }))).unit;
/** The same, cleared by a person: for hospitals without a list of tests. */
async function shelve(lab, values = {}) {
  const unit = await receive(lab, values);
  await must(lab.post(`${BLOOD}/units/${unit.id}/group`, { bloodGroup: unit.bloodGroup }));
  return (await must(lab.post(`${BLOOD}/units/${unit.id}/clear`, { isSafe: true, statement: 'Tested by the Red Cross, paper seen' }))).unit;
}
async function confirm(lab, patient, bloodGroup) {
  for (const minutes of [90, 30]) await must(lab.post(`${BLOOD}/samples`, { patientId: patient.id, label: key(), takenAt: minutesAgo(minutes), takenBy: 'Nurse', bloodGroup }));
}
const ask = async (doctor, patient, values = {}) =>
  (await must(doctor.post(`${patient.at}/requests`, { component: 'RED_CELLS', units: 1, reason: 'Bleeding', requestKey: key(), anyway: ['ALREADY_ASKED'], ...values }))).section.requests[0];
const match = (lab, request, unit, values = {}) => lab.post(`${BLOOD}/requests/${request.id}/matches`, { unitId: unit.id, result: 'COMPATIBLE', ...values });
const issue = (lab, matchId) => lab.post(`${BLOOD}/matches/${matchId}/issue`, { issuedTo: 'Ram, porter' });
const hang = (person, patient, matchId, unit, witness, values = {}) =>
  person.post(`${patient.at}/units/${matchId}/start`, { patientNo: patient.patientNo, unitNo: unit.unitNo, witnessId: witness.id, witnessPassword: PASSWORD, ...values });
const matchOf = ({ request }) => request.matches.at(-1);
const stateOf = async (lab, unit) => (await must(lab.get(`${BLOOD}/units/${unit.id}`))).unit.state;
/** Matched and given out: `{ request, matchId }`. */
async function bring(bank, patient, unit, values) {
  const request = await ask(bank.doctor, patient, { component: unit.component, ...values });
  const { id: matchId } = matchOf(await must(match(bank.lab, request, unit)));
  await must(issue(bank.lab, matchId));
  return { request, matchId };
}

test('from the donor to the patient, and back again', async () => {
  const bank = await newBank({ tests: ['HIV', 'Hepatitis B'] });
  const { lab, admin, testIds } = bank;
  const patient = await bank.admit();
  const { service } = await must(admin.post('/hospital/services', { name: 'Unit of blood', price: 1500 }));
  await must(admin.put(`${BLOOD}/setup/components`, { component: 'RED_CELLS', shelfLifeDays: 35, warnDays: 7, minimums: { 'A+': 2 }, serviceId: service.id }));

  const { donor } = await must(lab.post(`${BLOOD}/donors`, { name: 'Hari Thapa', gender: 'MALE', phone: '9841000001', patientNo: patient.patientNo }));
  assert.equal(donor.patient.id, patient.id);
  // Plasma has no days set, so its label is needed; the red cells keep 35 days.
  const units = [{ component: 'RED_CELLS', volumeMl: 280 }, { component: 'PLASMA', volumeMl: 200 }];
  await refused(lab.post(`${BLOOD}/donors/${donor.id}/donations`, { fitNote: 'Well', bloodGroup: 'A+', units, requestKey: key() }), 'NO_EXPIRY', 400);
  units[1].expiresOn = inDays(300);
  const requestKey = key();
  for (let i = 0; i < 2; i++) await must(lab.post(`${BLOOD}/donors/${donor.id}/donations`, { fitNote: 'Well, Hb 14', bloodGroup: 'A+', units, requestKey }));
  const [{ units: [cells, plasma] }, ...more] = (await must(lab.get(`${BLOOD}/donors/${donor.id}`))).donor.donations;
  assert.equal(more.length, 0, 'sent twice, written once');
  assert.equal(localDay(new Date(cells.expiresAt)), inDays(35));
  assert.deepEqual([cells.state, plasma.state], ['TESTING', 'TESTING']);

  // Clear only with every test and the group measured twice
  const at = `${BLOOD}/units/${cells.id}`;
  await refused(lab.post(`${at}/clear`, { isSafe: true, statement: 'I say so' }), 'GROUP_NOT_CONFIRMED');
  await must(lab.post(`${at}/group`, { bloodGroup: 'A+', wholeDonation: true }));
  await refused(lab.post(`${at}/clear`, { isSafe: true, statement: 'I say so' }), 'TESTS_MISSING');
  assert.equal((await must(lab.post(`${at}/results`, { results: [{ testId: testIds[0], isReactive: false }], wholeDonation: true }))).unit.state, 'TESTING');
  assert.equal((await must(lab.post(`${at}/results`, { results: [{ testId: testIds[1], isReactive: false }] }))).unit.state, 'AVAILABLE');
  assert.equal(await stateOf(lab, plasma), 'TESTING', 'its second test is not there yet');

  // A group typed at the desk doesn't count, and a single sample doesn't either
  await must(bank.desk.put(`/hospital/patients/${patient.id}`, { bloodGroup: 'B+' }));
  const request = await ask(bank.doctor, patient);
  assert.ok((await lab.get('/hospital/notifications')).rows.some((notice) => notice.page === 'BLOOD_REQUEST' && notice.targetId === request.id));
  await refused(match(lab, request, cells), 'GROUP_NOT_CONFIRMED');
  const sample = { patientId: patient.id, label: 'T-1', takenAt: minutesAgo(60), takenBy: 'Sita', bloodGroup: 'A+' };
  await must(lab.post(`${BLOOD}/samples`, sample));
  await refused(match(lab, request, cells), 'GROUP_NOT_CONFIRMED');
  await refused(lab.post(`${BLOOD}/samples`, { ...sample, label: 't-1', takenAt: minutesAgo(10) }), 'SAMPLE_EXISTS');
  await refused(lab.post(`${BLOOD}/samples`, { ...sample, label: 'T-2' }), 'SAME_SAMPLE');
  await must(lab.post(`${BLOOD}/samples`, { ...sample, label: 'T-2', takenAt: minutesAgo(10) }));
  assert.equal((await prisma.patient.findUnique({ where: { id: patient.id } })).bloodGroup, 'A+');
  await refused(bank.desk.put(`/hospital/patients/${patient.id}`, { bloodGroup: 'B+' }), 'GROUP_MEASURED');
  await must(bank.desk.put(`/hospital/patients/${patient.id}`, { bloodGroup: 'A+', address: 'Butwal' }));

  await refused(match(lab, request, cells, { result: 'NOT_NEEDED' }), 'NEEDS_CROSSMATCH', 400);
  const matched = matchOf(await must(match(lab, request, cells)));
  assert.equal(await stateOf(lab, cells), 'RESERVED');
  await refused(hang(bank.nurse, patient, matched.id, cells, bank.second), 'NOT_ISSUED');
  assert.equal((await lab.post(`${BLOOD}/matches/${matched.id}/issue`, {})).status, 400, 'somebody has to take it');
  await must(issue(lab, matched.id));
  await refused(issue(lab, matched.id), 'ISSUED');
  const { admission } = await must(bank.desk.get(`/hospital/admissions/${patient.admissionId}`));
  assert.deepEqual(admission.charges.map((charge) => [charge.description, charge.unitPrice]), [['Unit of blood', 1500]]);

  // At the bed: both numbers, and somebody else with a password of their own
  await refused(hang(bank.nurse, patient, matched.id, cells, bank.second, { patientNo: patient.patientNo + 1 }), 'WRONG_PATIENT');
  await refused(hang(bank.nurse, patient, matched.id, cells, bank.second, { unitNo: plasma.unitNo }), 'WRONG_UNIT');
  await refused(hang(bank.nurse, patient, matched.id, cells, bank.second, { witnessPassword: undefined }), 'WITNESS_NEEDED', 400);
  await refused(hang(bank.nurse, patient, matched.id, cells, bank.second, { witnessPassword: 'something else' }), 'WRONG_WITNESS', 403);
  await refused(hang(bank.second.me, patient, matched.id, cells, bank.second), 'WITNESS_NEEDED', 400);
  const { section } = await must(hang(bank.nurse, patient, matched.id, cells, bank.second));
  assert.deepEqual([section.requests[0].status, section.requests[0].given], ['DONE', 1]);
  await refused(hang(bank.nurse, patient, matched.id, cells, bank.second), 'STARTED');
  await refused(lab.post(`${BLOOD}/matches/${matched.id}/return`, { reason: 'x' }), 'STARTED');

  await must(bank.nurse.post(`${patient.at}/units/${matched.id}/readings`, { pulse: 80, temperature: 98.6 }));
  assert.equal((await bank.nurse.post(`${patient.at}/units/${matched.id}/end`, { volumeMl: 281 })).status, 400, 'more than was in the bag');
  const ended = (await must(bank.nurse.post(`${patient.at}/units/${matched.id}/end`, { volumeMl: 280 }))).section.requests[0].matches[0].transfusion;
  assert.deepEqual([ended.volumeMl, ended.readings.length, ended.readings[0].pulse], [280, 1, 80]);
  await refused(bank.nurse.post(`${patient.at}/units/${matched.id}/end`, { volumeMl: 280 }), 'ENDED');
  // The readings are the patient's like any others, and stay with the unit when they are put right.
  const { section: readings } = await must(bank.nurse.get(`/hospital/records/${patient.id}/readings`));
  await must(bank.nurse.post(`/hospital/records/${patient.id}/readings/${readings.rows[0].id}/correct`, { pulse: 88, reason: 'Typed wrong' }));
  assert.deepEqual((await must(bank.nurse.get(patient.at))).section.requests[0].matches[0].transfusion.readings.map((row) => row.pulse), [88]);

  const { donor: traced } = await must(lab.get(`${BLOOD}/donors/${donor.id}`));
  assert.equal(traced.donations[0].units[0].givenTo.id, patient.id);
  const { unit: back } = await must(lab.get(at));
  assert.deepEqual([back.donation.donor.name, back.matches[0].patient.id, back.sisters[0].id], ['Hari Thapa', patient.id, plasma.id]);
  const { section: timeline } = await must(bank.nurse.get(`/hospital/records/${patient.id}/timeline`));
  assert.ok(timeline.entries.some((entry) => entry.kind === 'BLOOD' && entry.code === 'RED_CELLS'));
  assert.ok(!JSON.stringify((await must(bank.doctor.get(patient.at))).section).includes('Hari'), 'the ward is not told who gave it');
});

test('a reactive test blocks the whole donation for good, bars the donor and holds back what else they gave', async () => {
  const bank = await newBank({ tests: ['HIV'] });
  const { lab, testIds: [testId] } = bank;
  const patient = await bank.admit();
  await confirm(lab, patient, 'A+');
  const { donor } = await must(lab.post(`${BLOOD}/donors`, { name: 'Gita', gender: 'FEMALE' }));
  const give = async (day) => {
    const { donor: now } = await must(lab.post(`${BLOOD}/donors/${donor.id}/donations`, {
      donatedOn: inDays(day), fitNote: 'Well', bloodGroup: 'A+', requestKey: key(),
      units: [{ component: 'RED_CELLS', volumeMl: 280, expiresOn: inDays(20) }, { component: 'PLATELETS', volumeMl: 50, expiresOn: inDays(3) }],
    }));
    return now.donations.find((donation) => donation.donatedOn === inDays(day)).units;
  };
  const clear = async (unit) => {
    await must(lab.post(`${BLOOD}/units/${unit.id}/group`, { bloodGroup: 'A+', wholeDonation: true }));
    await must(lab.post(`${BLOOD}/units/${unit.id}/results`, { results: [{ testId, isReactive: false }], wholeDonation: true }));
  };
  const [older] = await give(-100);
  await clear(older);
  const [cells, platelets] = await give(0);
  await clear(cells);
  const { matchId } = await bring(bank, patient, cells);
  const kept = matchOf(await must(match(lab, await ask(bank.doctor, patient, { component: 'PLATELETS' }), platelets, { result: 'NOT_NEEDED' })));
  assert.equal(await stateOf(lab, platelets), 'RESERVED');

  // The test is done again, and is reactive this time
  await must(lab.post(`${BLOOD}/units/${platelets.id}/results`, { results: [{ testId, isReactive: true }] }));
  assert.deepEqual([await stateOf(lab, platelets), await stateOf(lab, cells), await stateOf(lab, older)], ['BLOCKED', 'BLOCKED', 'HELD']);
  assert.ok((await bank.doctor.get('/hospital/notifications')).rows.filter((notice) => notice.isUrgent && /not safe/.test(notice.text)).length >= 2);
  await refused(hang(bank.nurse, patient, matchId, cells, bank.second), 'BLOCKED');
  await refused(issue(lab, kept.id), 'NOT_KEPT');
  await refused(match(lab, await ask(bank.doctor, patient), older), 'HELD');
  await refused(lab.post(`${BLOOD}/donors/${donor.id}/donations`, { fitNote: 'Well', bloodGroup: 'A+', requestKey: key(), units: [{ component: 'RED_CELLS', volumeMl: 280, expiresOn: inDays(20) }] }), 'BARRED');

  // Nothing brings it back: not a clear result, not a return, not the database
  await must(lab.post(`${BLOOD}/units/${platelets.id}/results`, { results: [{ testId, isReactive: false }] }));
  assert.equal(await stateOf(lab, platelets), 'BLOCKED');
  await must(lab.post(`${BLOOD}/matches/${matchId}/return`, { reason: 'Blocked' }));
  assert.equal(await stateOf(lab, cells), 'BLOCKED');
  await refused(lab.post(`${BLOOD}/units/${cells.id}/back`, { isGood: true, note: 'Cold' }), 'NOT_RETURNED');
  await assert.rejects(prisma.bloodUnit.update({ where: { id: cells.id }, data: { status: 'AVAILABLE', blockedAt: null } }), /not allowed/);
  await must(lab.post(`${BLOOD}/units/${cells.id}/discard`, { reason: 'Reactive' }));
  assert.equal(await stateOf(lab, cells), 'DISCARDED');

  // The older unit once somebody has looked at it, and the donor once somebody says why
  const { unit } = await must(lab.get(`${BLOOD}/units/${older.id}`));
  await must(lab.post(`${BLOOD}/units/${older.id}/holds/${unit.holds[0].id}/end`, { note: 'Tested again, clear' }));
  assert.equal(await stateOf(lab, older), 'AVAILABLE');
  const { donor: barred } = await must(lab.get(`${BLOOD}/donors/${donor.id}`));
  assert.equal(barred.isBarred, true);
  assert.equal((await must(lab.post(`${BLOOD}/donors/${donor.id}/bars/${barred.bars[0].id}/end`, { note: 'False alarm, confirmed elsewhere' }))).donor.isBarred, false);
});

test('without a list of tests a person vouches for the unit, by name and with a reason', async () => {
  const { lab } = await newBank();
  const unit = await receive(lab, { bloodGroup: 'B+' });
  const at = `${BLOOD}/units/${unit.id}`;
  assert.equal(unit.state, 'TESTING');
  await refused(lab.post(`${at}/clear`, { isSafe: true, statement: 'Paper seen' }), 'GROUP_NOT_CONFIRMED');
  // Another group the second time: it takes two alike in a row
  assert.match((await must(lab.post(`${at}/group`, { bloodGroup: 'O+' }))).message, /once more/);
  await refused(lab.post(`${at}/clear`, { isSafe: true, statement: 'Paper seen' }), 'GROUP_NOT_CONFIRMED');
  await must(lab.post(`${at}/group`, { bloodGroup: 'O+' }));
  await refused(lab.post(`${at}/clear`, { statement: 'Paper seen' }), 'NOT_CONFIRMED', 400);
  assert.equal((await lab.post(`${at}/clear`, { isSafe: true })).status, 400);
  const { unit: cleared } = await must(lab.post(`${at}/clear`, { isSafe: true, statement: 'Paper seen' }));
  assert.deepEqual([cleared.state, cleared.bloodGroup, cleared.clearNote], ['AVAILABLE', 'O+', 'Paper seen']);
  assert.match(cleared.clearedBy, /LAB_TECHNICIAN/);
  // Measured again as something else, a cleared unit waits
  await must(lab.post(`${at}/group`, { bloodGroup: 'A+' }));
  assert.equal(await stateOf(lab, unit), 'HELD');
});

test('the same unit of another bank comes in once, and nothing that has expired', async () => {
  const { lab } = await newBank();
  await receive(lab, { sourceNo: 'X-9' });
  const again = { component: 'RED_CELLS', bloodGroup: 'O-', volumeMl: 300, source: 'red cross', sourceNo: 'x-9', expiresOn: inDays(5), requestKey: key() };
  await refused(lab.post(`${BLOOD}/units`, again), 'UNIT_EXISTS');
  await must(lab.post(`${BLOOD}/units`, { ...again, component: 'PLASMA' }));
  await refused(lab.post(`${BLOOD}/units`, { ...again, sourceNo: 'X-10', expiresOn: inDays(-1) }), 'EXPIRED', 400);
  await refused(lab.post(`${BLOOD}/units`, { ...again, sourceNo: 'X-10', expiresOn: undefined }), 'NO_EXPIRY', 400);
});

test('groups that do not go together are refused, whatever the crossmatch says', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const patient = await bank.admit();
  await confirm(lab, patient, 'A-');
  const b = await shelve(lab, { bloodGroup: 'B-' });
  const positive = await shelve(lab, { bloodGroup: 'A+' });
  const plasma = await shelve(lab, { component: 'PLASMA', bloodGroup: 'O+' });
  const platelets = await shelve(lab, { component: 'PLATELETS', bloodGroup: 'B+' });
  const request = await ask(bank.doctor, patient);
  const { request: seen } = await must(lab.get(`${BLOOD}/requests/${request.id}`));
  assert.deepEqual(seen.fitting.map((unit) => [unit.id, unit.fit]), [[positive.id, 'ASK_RH']]);
  await refused(match(lab, request, b), 'DOES_NOT_FIT');
  await refused(match(lab, request, plasma), 'OTHER_COMPONENT', 400);
  await refused(match(lab, await ask(bank.doctor, patient, { component: 'PLASMA' }), plasma, { result: 'NOT_NEEDED' }), 'DOES_NOT_FIT');

  // Rh-positive cells only once a doctor has decided, and said why
  await refused(match(lab, request, positive), 'NEEDS_RH_DECISION');
  const decision = `${patient.at}/requests/${request.id}/decisions`;
  assert.equal((await bank.nurse.post(decision, { kind: 'RH_POSITIVE', reason: 'x' })).status, 403);
  assert.equal((await bank.doctor.post(decision, { kind: 'RH_POSITIVE' })).status, 400);
  await must(bank.doctor.post(decision, { kind: 'RH_POSITIVE', reason: 'No negative blood to be had, man of 70' }));
  await refused(bank.doctor.post(decision, { kind: 'RH_POSITIVE', reason: 'Again' }), 'DECIDED');
  assert.match(matchOf(await must(match(lab, request, positive))).warning, /Rh-positive/);

  // Platelets warn, and whoever goes on is on record with it
  const wants = await ask(bank.doctor, patient, { component: 'PLATELETS' });
  await refused(match(lab, wants, platelets, { result: 'NOT_NEEDED' }), 'NOT_BEST_GROUP');
  assert.match(matchOf(await must(match(lab, wants, platelets, { result: 'NOT_NEEDED', anyway: ['NOT_BEST_GROUP'] }))).warning, /B\+/);
});

test('without a crossmatch only a doctor decides, and only group O while the group is not known', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const patient = await bank.admit();
  const a = await shelve(lab, { bloodGroup: 'A-' });
  const o = await shelve(lab, { bloodGroup: 'O-' });
  const oPositive = await shelve(lab, { bloodGroup: 'O+' });
  const request = await ask(bank.doctor, patient, { units: 3, urgency: 'EMERGENCY' });
  assert.ok((await lab.get('/hospital/notifications')).rows[0].isUrgent);
  const byLab = (unit) => lab.post(`${BLOOD}/requests/${request.id}/release`, { unitId: unit.id, issuedTo: 'Porter' });
  const byDoctor = (unit, values) => bank.doctor.post(`${patient.at}/requests/${request.id}/release`, { unitId: unit.id, issuedTo: 'Myself', ...values });
  await refused(byLab(o), 'NEEDS_DECISION');
  assert.equal((await bank.nurse.post(`${patient.at}/requests/${request.id}/release`, { unitId: o.id, issuedTo: 'x', reason: 'x' })).status, 403);
  assert.equal((await byDoctor(o)).status, 400, 'a reason is needed');
  await refused(byDoctor(a, { reason: 'Bleeding to death' }), 'DOES_NOT_FIT');
  assert.equal(await prisma.bloodDecision.count({ where: { requestId: request.id } }), 0, 'a refusal leaves no decision');
  const fitting = await must(bank.doctor.get(`${patient.at}/requests/${request.id}/units`));
  assert.deepEqual(fitting.units.map((unit) => unit.id), [o.id, oPositive.id]);
  const { section } = await must(byDoctor(o, { reason: 'Bleeding to death' }));
  assert.deepEqual([section.requests[0].matches[0].result, section.requests[0].decisions[0].kind], ['NOT_DONE', 'NO_CROSSMATCH']);
  // Now the laboratory may as well; Rh-positive still needs its own decision
  await refused(byLab(oPositive), 'NEEDS_RH_DECISION');
  await must(hang(bank.doctor, patient, section.requests[0].matches[0].id, o, bank.second));
  // Whole blood never goes to somebody whose group nobody knows
  const whole = await shelve(lab, { component: 'WHOLE_BLOOD', bloodGroup: 'O-' });
  const wants = await ask(bank.doctor, patient, { component: 'WHOLE_BLOOD' });
  await refused(bank.doctor.post(`${patient.at}/requests/${wants.id}/release`, { unitId: whole.id, issuedTo: 'Me', reason: 'Bleeding' }), 'DOES_NOT_FIT');
});

test('two samples that disagree take the group back, also under a unit already matched', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const patient = await bank.admit();
  await confirm(lab, patient, 'A+');
  const unit = await shelve(lab, { bloodGroup: 'A+' });
  const request = await ask(bank.doctor, patient, { units: 2 });
  const { id } = matchOf(await must(match(lab, request, unit)));
  await must(lab.post(`${BLOOD}/samples`, { patientId: patient.id, label: key(), takenAt: minutesAgo(5), takenBy: 'Nurse', bloodGroup: 'B+' }));
  assert.equal((await prisma.patient.findUnique({ where: { id: patient.id } })).bloodGroup, null);
  const { section } = await must(bank.nurse.get(patient.at));
  assert.deepEqual([section.state, section.group], ['CONFLICT', null]);
  await refused(issue(lab, id), 'GROUP_CHANGED');
  await refused(match(lab, request, await shelve(lab, { bloodGroup: 'A+' })), 'GROUP_NOT_CONFIRMED');
  assert.equal((await lab.post(`${BLOOD}/samples/${section.samples[0].id}/cancel`, {})).status, 400);
  await must(lab.post(`${BLOOD}/samples/${section.samples[0].id}/cancel`, { reason: 'Tube of another patient' }));
  await must(issue(lab, id));
  await assert.rejects(prisma.bloodSample.deleteMany({ where: { patientId: patient.id } }), /cannot be changed/);
});

test('an expired unit can not be matched, given out or started, and an old crossmatch neither', async () => {
  const bank = await newBank();
  const { lab } = bank;
  await must(lab.put(`${BLOOD}/setup`, { matchHours: 72 }));
  const patient = await bank.admit();
  await confirm(lab, patient, 'O-');
  const [first, second, third, fourth] = [await shelve(lab), await shelve(lab), await shelve(lab), await shelve(lab)];
  const request = await ask(bank.doctor, patient, { units: 4 });
  const kept = matchOf(await must(match(lab, request, second)));
  const out = matchOf(await must(match(lab, request, third)));
  await must(issue(lab, out.id));
  const old = matchOf(await must(match(lab, request, fourth)));
  assert.ok(new Date(old.validUntil) > Date.now() + 71 * 60 * 60 * 1000);

  // Time passes. The guards would refuse this change, as they should, so they step aside for it.
  const past = new Date(Date.now() - 1000);
  await assert.rejects(prisma.bloodUnit.update({ where: { id: first.id }, data: { expiresAt: past } }), /not allowed/);
  await prisma.$transaction([
    prisma.$executeRaw`ALTER TABLE blood_units DISABLE TRIGGER blood_units_are_guarded`,
    prisma.$executeRaw`ALTER TABLE blood_matches DISABLE TRIGGER blood_matches_are_final`,
    prisma.bloodUnit.updateMany({ where: { id: { in: [first.id, second.id, third.id] } }, data: { expiresAt: past } }),
    prisma.bloodMatch.update({ where: { id: old.id }, data: { validUntil: past } }),
    prisma.$executeRaw`ALTER TABLE blood_units ENABLE TRIGGER blood_units_are_guarded`,
    prisma.$executeRaw`ALTER TABLE blood_matches ENABLE TRIGGER blood_matches_are_final`,
  ]);
  assert.equal(await stateOf(lab, first), 'EXPIRED');
  await refused(match(lab, request, first), 'EXPIRED');
  await refused(issue(lab, kept.id), 'EXPIRED');
  await refused(hang(bank.nurse, patient, out.id, third, bank.second), 'EXPIRED');
  await refused(issue(lab, old.id), 'MATCH_TOO_OLD');
  // Nor past the app
  const staff = await prisma.user.findMany({ where: { hospitalId: bank.hospitalId, role: 'NURSE' }, select: { id: true } });
  await assert.rejects(prisma.transfusion.create({ data: { hospitalId: bank.hospitalId, patientId: patient.id, unitId: third.id, matchId: out.id, startedById: staff[0].id, checkedById: staff[1].id } }), /cannot be given/);
  assert.equal((await must(lab.get(`${BLOOD}/units?list=EXPIRED`))).rows.length, 3);
  assert.equal((await must(lab.get(`${BLOOD}/stock`))).stock.expired, 3);
});

test('two people at once: one unit is matched, given out and started once', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const [one, two] = [await bank.admit(), await bank.admit()];
  for (const patient of [one, two]) await confirm(lab, patient, 'O-');
  const unit = await shelve(lab);
  const requests = [await ask(bank.doctor, one, { units: 3 }), await ask(bank.doctor, two, { units: 3 })];
  const codes = (answers) => answers.map((answer) => answer.code ?? answer.status).sort();

  const matches = await Promise.all([0, 1, 0, 1].map((i) => match(lab, requests[i], unit)));
  assert.deepEqual(codes(matches), [201, 'NOT_FREE', 'NOT_FREE', 'NOT_FREE']);
  const won = matches.find((answer) => answer.status === 201).request;
  const patient = won.patient.id === one.id ? one : two;
  const [{ id }] = won.matches;
  assert.deepEqual(codes(await Promise.all([issue(lab, id), issue(lab, id), issue(lab, id)])), [201, 'ISSUED', 'ISSUED']);
  const starts = await Promise.all([hang(bank.nurse, patient, id, unit, bank.second), hang(bank.doctor, patient, id, unit, bank.second), hang(bank.nurse, patient, id, unit, bank.second)]);
  assert.deepEqual(codes(starts), [201, 'STARTED', 'STARTED']);
  assert.equal(await prisma.transfusion.count({ where: { unitId: unit.id } }), 1);

  // The same with an emergency on one side, and no more units than were asked for
  const other = await shelve(lab);
  const [request] = [await ask(bank.doctor, one, { units: 1 })];
  const both = await Promise.all([match(lab, request, other), bank.doctor.post(`${two.at}/requests/${requests[1].id}/release`, { unitId: other.id, issuedTo: 'Me', reason: 'Bleeding' })]);
  assert.deepEqual(codes(both), [201, 'NOT_FREE']);
  const spare = [await shelve(lab), await shelve(lab)];
  const single = await ask(bank.doctor, two, { units: 1 });
  assert.deepEqual(codes(await Promise.all(spare.map((item) => match(lab, single, item)))), [201, 'ENOUGH']);
});

test('a unit that did not match stays free for others, and is not tried on this patient again', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const [one, two] = [await bank.admit(), await bank.admit()];
  for (const patient of [one, two]) await confirm(lab, patient, 'O+');
  const unit = await shelve(lab);
  const request = await ask(bank.doctor, one);
  assert.equal(matchOf(await must(match(lab, request, unit, { result: 'INCOMPATIBLE' }))).endReason, 'It did not match');
  assert.equal(await stateOf(lab, unit), 'AVAILABLE');
  await refused(match(lab, request, unit), 'DID_NOT_MATCH');
  await refused(bank.doctor.post(`${one.at}/requests/${request.id}/release`, { unitId: unit.id, issuedTo: 'Me', reason: 'Bleeding' }), 'DID_NOT_MATCH');
  assert.equal((await must(lab.get(`${BLOOD}/requests/${request.id}`))).request.fitting.length, 0);
  await must(match(lab, await ask(bank.doctor, two), unit));
});

test('a unit comes back unused: the lab decides, and it comes off the account', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const { service } = await must(bank.admin.post('/hospital/services', { name: 'Blood', price: 500 }));
  await must(lab.put(`${BLOOD}/setup/components`, { component: 'RED_CELLS', serviceId: service.id }));
  const patient = await bank.admit();
  await confirm(lab, patient, 'O-');
  const unit = await shelve(lab);
  const { request, matchId } = await bring(bank, patient, unit, { units: 2 });
  await refused(lab.post(`${BLOOD}/units/${unit.id}/discard`, { reason: 'x' }), 'ISSUED');
  await must(lab.post(`${BLOOD}/matches/${matchId}/return`, { reason: 'Operation put off' }));
  await refused(hang(bank.nurse, patient, matchId, unit, bank.second), 'NOT_KEPT');
  assert.ok((await prisma.admissionCharge.findFirst({ where: { admissionId: patient.admissionId } })).cancelledAt);
  assert.equal(await stateOf(lab, unit), 'RETURNED');
  await refused(match(lab, request, unit), 'NOT_FREE');
  await refused(lab.post(`${BLOOD}/units/${unit.id}/back`, { note: 'In the box' }), 'NOT_CONFIRMED', 400);
  assert.equal((await lab.post(`${BLOOD}/units/${unit.id}/back`, { isGood: true })).status, 400);
  await must(lab.post(`${BLOOD}/units/${unit.id}/back`, { isGood: true, note: 'Out for ten minutes, in the cold box' }));
  await must(match(lab, request, unit));

  // Cancelling frees what was kept, and nothing more can be given on it
  await must(bank.doctor.post(`${patient.at}/requests/${request.id}/cancel`, { reason: 'Hb is fine' }));
  assert.equal(await stateOf(lab, unit), 'AVAILABLE');
  await refused(match(lab, request, unit), 'REQUEST_CLOSED');
  const second = await bring(bank, patient, unit, { units: 2 });
  await must(lab.post(`${BLOOD}/requests/${second.request.id}/cancel`, { reason: 'Asked twice' }));
  await refused(hang(bank.nurse, patient, second.matchId, unit, bank.second), 'REQUEST_CLOSED');

  // Someone who isn't admitted pays at the desk, which is told the price and nothing medical
  const visitor = await newPatient(bank.desk);
  await must(bank.desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: visitor.id, doctorId: bank.doctorId }));
  await confirm(lab, visitor, 'O-');
  await bring(bank, { ...visitor, at: `/hospital/records/${visitor.id}/blood` }, await shelve(lab));
  const { rows: [notice] } = await bank.desk.get('/hospital/notifications');
  assert.match(notice.text, /has to pay at the desk: Blood$/);
});

test('a reaction stops the blood, tells everyone and holds back what has the same blood in it', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const [patient, other] = [await bank.admit(), await bank.admit()];
  for (const item of [patient, other]) await confirm(lab, item, 'AB+');
  const cells = await shelve(lab, { bloodGroup: 'AB+', sourceNo: 'S-1' });
  const plasma = await shelve(lab, { component: 'PLASMA', bloodGroup: 'AB+', sourceNo: 'S-1' });
  const more = await shelve(lab, { bloodGroup: 'AB+' });
  const { matchId } = await bring(bank, patient, cells, { units: 2 });
  await refused(bank.nurse.post(`${patient.at}/units/${matchId}/reaction`, { signs: 'Shivering' }), 'NOT_STARTED');
  const sister = await bring(bank, other, plasma);
  await must(hang(bank.nurse, patient, matchId, cells, bank.second));
  assert.equal((await bank.nurse.post(`${patient.at}/units/${matchId}/reaction`, {})).status, 400);
  const { section } = await must(bank.nurse.post(`${patient.at}/units/${matchId}/reaction`, { signs: 'Shivering, fever', done: 'Stopped, saline', volumeMl: 40 }));
  const given = section.requests[0].matches[0].transfusion;
  assert.deepEqual([given.volumeMl, Boolean(given.endedAt), given.reaction.signs], [40, true, 'Shivering, fever']);
  await refused(bank.nurse.post(`${patient.at}/units/${matchId}/reaction`, { signs: 'x' }), 'REPORTED');
  for (const person of [lab, bank.doctor]) assert.ok((await person.get('/hospital/notifications')).rows.some((notice) => notice.isUrgent && /reacted to/.test(notice.text)));

  // The other half of the same blood is out for someone else, and must not be hung up
  assert.equal(await stateOf(lab, plasma), 'HELD');
  await refused(hang(bank.nurse, other, sister.matchId, plasma, bank.second), 'HELD');
  // More for this patient only by a doctor who was asked
  const next = matchOf(await must(match(lab, section.requests[0], more)));
  await must(issue(lab, next.id));
  await refused(hang(bank.nurse, patient, next.id, more, bank.second), 'REACTION_DOCTOR');
  await refused(hang(bank.doctor, patient, next.id, more, bank.second), 'REACTION_OPEN');

  const { unit } = await must(lab.get(`${BLOOD}/units/${plasma.id}`));
  await refused(lab.post(`${BLOOD}/units/${plasma.id}/holds/${unit.holds[0].id}/end`, { note: 'Fine' }), 'REACTION_OPEN');
  const look = `${BLOOD}/reactions/${given.reaction.id}/look`;
  assert.equal((await lab.post(look, { finding: 'Fever only' })).status, 400, 'what becomes of the others has to be said');
  await must(lab.post(look, { finding: 'Fever only, no haemolysis', sisters: 'FREE' }));
  await refused(lab.post(look, { finding: 'Again', sisters: 'BLOCK' }), 'LOOKED_AT');
  await must(hang(bank.nurse, other, sister.matchId, plasma, bank.second));
  await must(hang(bank.nurse, patient, next.id, more, bank.second));

  // One that was unsafe after all takes the rest with it
  const twin = await shelve(lab, { component: 'PLATELETS', bloodGroup: 'AB+', sourceNo: 'S-1' });
  const { section: late } = await must(bank.nurse.post(`${other.at}/units/${sister.matchId}/reaction`, { signs: 'Rash' }));
  await must(lab.post(`${BLOOD}/reactions/${late.reactions[0].id}/look`, { finding: 'Germs in the bag', sisters: 'BLOCK' }));
  assert.equal(await stateOf(lab, twin), 'BLOCKED');
});

test('each role sees its own part, and records can not be altered', async () => {
  const bank = await newBank();
  const { lab } = bank;
  await must(lab.put(`${BLOOD}/setup/components`, { component: 'RED_CELLS', warnDays: 30, minimums: { 'O-': 2 } }));
  const patient = await bank.admit();
  await confirm(lab, patient, 'O-');
  const unit = await shelve(lab);
  const { matchId } = await bring(bank, patient, unit);
  const spare = await shelve(lab);
  const { stock } = await must(bank.admin.get(`${BLOOD}/stock`));
  assert.deepEqual(stock.components.find((row) => row.component === 'RED_CELLS').groups.find((row) => row.group === 'O-'), { group: 'O-', free: 1, soon: 1, minimum: 2, isLow: true });
  for (const [person, paths] of [
    [bank.desk, ['stock', 'setup', 'donors', 'units', 'samples', 'requests']],
    [bank.admin, ['donors', 'units', 'samples', 'requests']],
    [bank.nurse, ['setup', 'donors', 'units', 'requests']],
    [bank.doctor, ['setup', 'donors', 'units']],
  ]) for (const path of paths) assert.equal((await person.get(`${BLOOD}/${path}`)).status, 403, path);
  for (const person of [bank.desk, bank.admin, lab]) assert.equal((await person.get(patient.at)).status, 403);
  assert.equal((await bank.nurse.post(`${patient.at}/requests`, { component: 'PLASMA', units: 1, reason: 'x', requestKey: key() })).status, 403);
  const { section: line } = await must(bank.desk.get(`/hospital/records/${patient.id}/timeline`));
  assert.ok(line.hidden.includes('BLOOD'));

  await must(hang(bank.nurse, patient, matchId, unit, bank.second));
  await refused(bank.doctor.post(`${patient.at}/requests`, { component: 'RED_CELLS', units: 0, reason: 'x', requestKey: key() }), undefined, 400);
  await must(lab.post(`${BLOOD}/units/${spare.id}/discard`, { reason: 'Bag leaks' }));
  await refused(lab.post(`${BLOOD}/units/${unit.id}/discard`, { reason: 'x' }), 'GONE');
  const unitId = unit.id;
  await assert.rejects(prisma.transfusion.deleteMany({ where: { unitId } }), /cannot be changed/);
  await assert.rejects(prisma.bloodUnitTest.deleteMany({ where: { unitId } }), /cannot be changed/);
  await assert.rejects(prisma.bloodMatch.updateMany({ where: { unitId }, data: { endedAt: new Date(), endedById: 1 } }), /cannot be changed/);
  await assert.rejects(prisma.bloodUnit.update({ where: { id: unitId }, data: { status: 'AVAILABLE' } }), /not allowed/);
});

// ---------------------------------------------------------------------------
// What reviewers found
// ---------------------------------------------------------------------------

const noticesOf = async (person) => (await must(person.get('/hospital/notifications'))).rows;
const texts = async (person) => (await noticesOf(person)).map((notice) => notice.text);
const summary = { diagnosis: 'Anaemia', advice: 'Rest' };
const pay = (total) => ({ payment: { method: 'CASH', expectedTotal: total, requestKey: key() } });
/** Red cells and their price. */
async function charge(bank, price = 1500) {
  const { service } = await must(bank.admin.post('/hospital/services', { name: 'Unit of blood', price }));
  await must(bank.lab.put(`${BLOOD}/setup/components`, { component: 'RED_CELLS', serviceId: service.id }));
  return service;
}
/** Somebody who came for the day, seen by the doctor. */
async function visit(bank) {
  const patient = await newPatient(bank.desk);
  await must(bank.desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: bank.doctorId }));
  return { ...patient, at: `/hospital/records/${patient.id}/blood` };
}
async function goHome(bank, patient, total = 0) {
  await must(bank.doctor.post(`/hospital/admissions/${patient.admissionId}/summary`, { ...summary, editor: key() }));
  return bank.desk.post(`/hospital/admissions/${patient.admissionId}/discharge`, pay(total));
}

test('the audit log names no donor, and ties none to a patient', async () => {
  const bank = await newBank();
  const patient = await newPatient(bank.desk);
  const { donor } = await must(bank.lab.post(`${BLOOD}/donors`, { name: 'Gita Karki', gender: 'FEMALE', patientNo: patient.patientNo }));
  const at = `${BLOOD}/donors/${donor.id}`;
  await must(bank.lab.get(at));
  await must(bank.lab.post(`${at}/bars`, { reason: 'Reactive' }));
  const rows = await prisma.auditEntry.findMany({ where: { hospitalId: bank.hospitalId, address: { contains: '/blood/donors' } } });
  assert.equal(rows.length, 3);
  assert.deepEqual([...new Set(rows.map((row) => row.text))].sort(), ['Changed a blood donor', 'Opened a blood donor']);
  for (const row of rows) assert.deepEqual([row.patientId, row.subject, row.details], [null, 'Donor 1', null]);
  // What is switched off is named
  const { setup } = await must(bank.lab.post(`${BLOOD}/setup/tests`, { name: 'HIV' }));
  assert.match((await must(bank.lab.patch(`${BLOOD}/setup/tests/${setup.tests[0].id}`, { isActive: false }))).message, /^HIV is no longer/);
});

test('a measurement or result sent twice counts once', async () => {
  const { lab, testIds: [testId] } = await newBank({ tests: ['HIV'] });
  const unit = await receive(lab, { bloodGroup: 'O+' });
  const at = `${BLOOD}/units/${unit.id}`;
  const results = { results: [{ testId, isReactive: false }], requestKey: key() };
  await Promise.all([1, 2].map(() => must(lab.post(`${at}/results`, results))));
  const wrong = { bloodGroup: 'O-', requestKey: key() };
  for (const answer of await Promise.all([1, 2, 3].map(() => lab.post(`${at}/group`, wrong)))) assert.match((await must(answer)).message, /once more/);
  const { unit: now } = await must(lab.get(at));
  assert.deepEqual([now.state, now.tests.length], ['TESTING', 3]);
  await refused(lab.post(`${at}/group`, { ...wrong, bloodGroup: 'O+' }), 'ALREADY_SENT');
  await refused(lab.post(`${at}/results`, { ...results, results: [{ testId, isReactive: true }] }), 'ALREADY_SENT');
});

test('a bag that comes in after its donation was found unsafe is stopped at once', async () => {
  const bank = await newBank({ tests: ['HIV'] });
  const { lab, testIds: [testId] } = bank;
  const cells = await receive(lab, { source: 'Red Cross Dharan', sourceNo: 'RC-900' });
  await must(lab.post(`${BLOOD}/units/${cells.id}/results`, { results: [{ testId, isReactive: true }] }));
  const plasma = { component: 'PLASMA', sourceNo: 'rc 900' };
  assert.equal((await receive(lab, { ...plasma, source: 'Red  Cross, Dharan' })).state, 'BLOCKED');
  // The same number from a bank that is written in another way: somebody is asked
  const other = { component: 'PLATELETS', bloodGroup: 'O-', volumeMl: 50, source: 'Nepal Red Cross', sourceNo: 'RC-900', expiresOn: inDays(3), requestKey: key() };
  assert.match((await refused(lab.post(`${BLOOD}/units`, other), 'SAME_NUMBER')).message, /Red Cross Dharan/);
  assert.equal((await must(lab.post(`${BLOOD}/units`, { ...other, anyway: ['SAME_NUMBER'] }))).unit.state, 'TESTING');
  await refused(lab.post(`${BLOOD}/units`, { ...other, component: 'RED_CELLS', source: 'red cross-dharan', requestKey: key() }), 'UNIT_EXISTS');
  assert.deepEqual((await must(lab.get(`${BLOOD}/setup`))).setup.sources.length, 2, 'one way of writing each bank');

  // At the same moment as the result: blocked, whichever comes first
  for (let round = 0; round < 6; round++) {
    const sourceNo = `RACE-${round}`;
    const first = await receive(lab, { sourceNo });
    const [, late] = await Promise.all([
      must(lab.post(`${BLOOD}/units/${first.id}/results`, { results: [{ testId, isReactive: true }] })),
      receive(lab, { component: 'PLASMA', sourceNo }),
    ]);
    assert.equal(await stateOf(lab, late), 'BLOCKED');
  }
});

test('a bag that comes in after a reaction to its donation waits for the laboratory, or is stopped with it', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const patient = await bank.admit();
  await confirm(lab, patient, 'AB+');
  const unit = await shelve(lab, { bloodGroup: 'AB+', sourceNo: 'R-1' });
  const { matchId } = await bring(bank, patient, unit);
  await must(hang(bank.nurse, patient, matchId, unit, bank.second));
  const { section } = await must(bank.nurse.post(`${patient.at}/units/${matchId}/reaction`, { signs: 'Fever' }));
  assert.ok((await texts(lab)).some((text) => text.includes(`unit ${unit.unitNo} (red cells, AB+)`)), 'the group keeps its capitals');
  assert.equal((await receive(lab, { component: 'PLASMA', sourceNo: 'R-1' })).state, 'HELD');
  await must(lab.post(`${BLOOD}/reactions/${section.reactions[0].id}/look`, { finding: 'Maya has antibodies', sisters: 'BLOCK' }));
  const late = await receive(lab, { component: 'PLATELETS', sourceNo: 'R-1' });
  assert.deepEqual([late.state, late.blockReason], ['BLOCKED', `After a reaction to unit ${unit.unitNo}`]);
});

test('one donation is one bar and one hold, however often it is found reactive, and a new donation waits for it', async () => {
  const { lab, testIds } = await newBank({ tests: ['HIV', 'Malaria'] });
  const { donor } = await must(lab.post(`${BLOOD}/donors`, { name: 'Ram', gender: 'MALE' }));
  const give = (values) => lab.post(`${BLOOD}/donors/${donor.id}/donations`, { fitNote: 'Well', bloodGroup: 'A+', requestKey: key(), units: [{ component: 'RED_CELLS', volumeMl: 280, expiresOn: inDays(20) }, { component: 'PLASMA', volumeMl: 200, expiresOn: inDays(90) }], ...values });
  await must(lab.put(`${BLOOD}/setup`, { donorRestDays: 90 }));
  await must(give({ donatedOn: inDays(-200) }));
  await must(give());
  await refused(give({ donatedOn: inDays(-195) }), 'TOO_SOON');
  const [latest, first] = (await must(lab.get(`${BLOOD}/donors/${donor.id}`))).donor.donations;
  for (const unit of latest.units) for (const testId of testIds) await must(lab.post(`${BLOOD}/units/${unit.id}/results`, { results: [{ testId, isReactive: true }] }));
  assert.equal((await must(lab.get(`${BLOOD}/donors/${donor.id}`))).donor.bars.length, 1);
  assert.equal((await must(lab.get(`${BLOOD}/units/${first.units[0].id}`))).unit.allHolds.length, 1);

  await must(lab.put(`${BLOOD}/setup`, { donorRestDays: '' }));
  for (let round = 0; round < 6; round++) {
    const { donor: other } = await must(lab.post(`${BLOOD}/donors`, { name: `Donor ${round}`, gender: 'MALE' }));
    const at = `${BLOOD}/donors/${other.id}`;
    const units = [{ component: 'RED_CELLS', volumeMl: 280, expiresOn: inDays(20) }];
    const { donor: { donations: [{ units: [unit] }] } } = await must(lab.post(`${at}/donations`, { donatedOn: inDays(-20), fitNote: 'Well', bloodGroup: 'A+', units, requestKey: key() }));
    const [, today] = await Promise.all([
      must(lab.post(`${BLOOD}/units/${unit.id}/results`, { results: [{ testId: testIds[0], isReactive: true }] })),
      lab.post(`${at}/donations`, { fitNote: 'Well', bloodGroup: 'A+', units, requestKey: key() }),
    ]);
    if (today.status === 201) assert.equal((await must(lab.get(at))).donor.donations[0].units[0].state, 'HELD');
    else assert.equal(today.code, 'BARRED');
  }
});

test('a barred donor is recognised by the name alone, and any other by one thing more', async () => {
  const { lab } = await newBank();
  const person = { name: 'Hari Thapa', gender: 'MALE', dateOfBirth: '1990-01-02', requestKey: key() };
  const { donor } = await must(lab.post(`${BLOOD}/donors`, person));
  assert.equal((await must(lab.post(`${BLOOD}/donors`, person))).donor.id, donor.id, 'sent twice, written once');
  await refused(lab.post(`${BLOOD}/donors`, { ...person, requestKey: key() }), 'DONOR_EXISTS');
  const namesake = { name: 'hari thapa', gender: 'MALE', phone: '9841000002' };
  await must(lab.post(`${BLOOD}/donors`, namesake));
  for (let i = 0; i < 2; i++) await must(lab.post(`${BLOOD}/donors/${donor.id}/bars`, { reason: 'Reactive' }));
  assert.equal((await must(lab.get(`${BLOOD}/donors/${donor.id}`))).donor.bars.length, 1);
  assert.match((await refused(lab.post(`${BLOOD}/donors`, { name: 'Hari Thapa', gender: 'MALE', phone: '9841000003' }), 'DONOR_EXISTS')).message, /may not give blood/);
});

test('a unit found unsafe after it was given: a doctor who may open the record is told for whom, and the page says so', async () => {
  const bank = await newBank({ tests: ['HIV'] });
  const { lab, admin, testIds: [testId] } = bank;
  const [onDuty, third] = [await newDoctor(admin), await newDoctor(admin)];
  const patient = await bank.admit();
  await confirm(lab, patient, 'O-');
  const given = async () => {
    const unit = await receive(lab);
    await must(lab.post(`${BLOOD}/units/${unit.id}/group`, { bloodGroup: 'O-' }));
    await must(lab.post(`${BLOOD}/units/${unit.id}/results`, { results: [{ testId, isReactive: false }] }));
    const { matchId } = await bring({ ...bank, doctor: onDuty.me }, patient, unit);
    await must(hang(bank.nurse, patient, matchId, unit, bank.second));
    await must(bank.nurse.post(`${patient.at}/units/${matchId}/end`, { volumeMl: 300 }));
    return unit;
  };
  const [first, second] = [await given(), await given()];
  const react = (unit) => must(lab.post(`${BLOOD}/units/${unit.id}/results`, { results: [{ testId, isReactive: true }] }));
  await must(await goHome(bank, patient));
  await react(first);
  for (const doctor of [bank.doctor, onDuty.me]) {
    assert.ok((await texts(doctor)).some((text) => text.startsWith(`${patient.name}, patient ${patient.patientNo}, was given unit ${first.unitNo} (red cells, O-).`) && /was not safe/.test(text)));
    const { section } = await must(doctor.get(patient.at));
    const { unit } = section.requests.at(-1).matches[0];
    assert.equal(unit.isBlocked, true);
    assert.ok(!JSON.stringify(section).includes('reactive'), 'the ward learns that, and not why');
    assert.deepEqual(['blockReason', 'holds', 'donationId', 'clearNote'].filter((field) => field in unit), []);
  }
  assert.equal((await texts(third.me)).length, 0);
  // Nobody of theirs works here any more: every doctor hears it
  await prisma.user.updateMany({ where: { id: { in: [bank.doctorId, onDuty.id] } }, data: { isActive: false } });
  await react(second);
  assert.ok((await texts(third.me)).some((text) => text.includes(patient.name) && /not safe/.test(text)));
});

test('the ward is not told why a unit is held back', async () => {
  const bank = await newBank();
  const patient = await bank.admit();
  await confirm(bank.lab, patient, 'O-');
  const unit = await shelve(bank.lab);
  const { matchId } = await bring(bank, patient, unit);
  for (let i = 0; i < 2; i++) await must(bank.lab.post(`${BLOOD}/units/${unit.id}/holds`, { reason: 'Donor Gita phoned: she has hepatitis' }));
  assert.equal((await must(bank.lab.get(`${BLOOD}/units/${unit.id}`))).unit.allHolds.length, 1);
  assert.ok(!(await refused(hang(bank.nurse, patient, matchId, unit, bank.second), 'HELD')).message.includes('Gita'));
  assert.ok(!JSON.stringify(await must(bank.nurse.get(patient.at))).includes('Gita'));
});

test('blood and money: what came back is not paid for, and the price can not vanish', async () => {
  const bank = await newBank();
  const { lab, desk, admin } = bank;
  const service = await charge(bank);
  await refused(admin.patch(`/hospital/services/${service.id}`, { isActive: false }), 'IN_USE');
  // Somebody else changes another thing from a page opened earlier
  await must(lab.put(`${BLOOD}/setup/components`, { component: 'RED_CELLS', shelfLifeDays: 35 }));
  await must(lab.put(`${BLOOD}/setup`, { matchHours: 72 }));
  await must(lab.put(`${BLOOD}/setup`, { donorRestDays: 90 }));
  const { setup } = await must(lab.get(`${BLOOD}/setup`));
  const { serviceId, shelfLifeDays } = setup.components.find((row) => row.component === 'RED_CELLS');
  assert.deepEqual([serviceId, shelfLifeDays, setup.matchHours, setup.donorRestDays], [service.id, 35, 72, 90]);

  const visitor = await visit(bank);
  await confirm(lab, visitor, 'O-');
  const back = (matchId) => lab.post(`${BLOOD}/matches/${matchId}/return`, { reason: 'Not needed' });
  await must(back((await bring(bank, visitor, await shelve(lab))).matchId));
  assert.match((await texts(desk))[0], /does not have to pay for one “Unit of blood”/);

  const patient = await bank.admit();
  await confirm(lab, patient, 'O-');
  // Taken off the account by hand first: the desk is not sent to look for money nobody asked for
  const byHand = await bring(bank, patient, await shelve(lab));
  const [{ id: chargeId }] = (await must(desk.get(`/hospital/admissions/${patient.admissionId}`))).admission.charges;
  await must(desk.post(`/hospital/admissions/${patient.admissionId}/charges/${chargeId}/cancel`, { reason: 'It goes back' }));
  const told = (await texts(desk)).length;
  await must(back(byHand.matchId));
  assert.equal((await texts(desk)).length, told);

  // Paid with the final bill, and brought back after it
  const { matchId } = await bring(bank, patient, await shelve(lab));
  const { bill } = await must(await goHome(bank, patient, 1500));
  assert.match((await must(back(matchId))).message, /given back/);
  const accountant = (await newStaff(admin, 'ACCOUNTANT')).me;
  assert.ok((await noticesOf(admin)).some((notice) => notice.page === 'BILL' && notice.targetId === bill.id && /1500/.test(notice.text)));
  await must(accountant.post(`/hospital/bills/${bill.id}/refund`, { reason: 'Blood not used', method: 'CASH' }));
  assert.equal((await must(desk.get(`/hospital/admissions/${patient.admissionId}`))).admission.account.total, 0, 'it is not on the next bill');
});

test('a unit given out and brought back at the same moment is not left on the account', async () => {
  const bank = await newBank();
  await charge(bank);
  const patient = await bank.admit();
  await confirm(bank.lab, patient, 'O-');
  for (let round = 0; round < 6; round++) {
    const { id } = matchOf(await must(match(bank.lab, await ask(bank.doctor, patient), await shelve(bank.lab))));
    const [, back] = await Promise.all([must(issue(bank.lab, id)), bank.lab.post(`${BLOOD}/matches/${id}/return`, { reason: 'x' })]);
    if (back.status === 200) assert.equal(await prisma.admissionCharge.count({ where: { requestKey: `blood-${id}`, cancelledAt: null } }), 0);
  }
});

test('nobody is discharged while blood runs; whoever goes home or dies leaves no unit kept', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const patient = await bank.admit();
  await confirm(lab, patient, 'O-');
  const [running, out, kept] = [await shelve(lab), await shelve(lab), await shelve(lab)];
  const { matchId, request } = await bring(bank, patient, running, { units: 4 });
  await must(hang(bank.nurse, patient, matchId, running, bank.second));
  await must(issue(lab, matchOf(await must(match(lab, request, out))).id));
  await must(match(lab, request, kept));
  assert.ok(!/blood/i.test((await refused(goHome(bank, patient), 'STILL_RUNNING')).message), 'the desk is not told what it is');
  const { admission: desk } = await must(bank.desk.get(`/hospital/admissions/${patient.admissionId}`));
  assert.deepEqual([desk.leaving.isRunning, desk.leaving.blood], [true, undefined]);
  const { admission: ward } = await must(bank.nurse.get(`/hospital/admissions/${patient.admissionId}`));
  assert.deepEqual(ward.leaving.blood, { running: 1, out: 1 });
  await must(bank.nurse.post(`${patient.at}/units/${matchId}/end`, { volumeMl: 300 }));
  await must(bank.desk.post(`/hospital/admissions/${patient.admissionId}/discharge`, pay(0)));
  assert.deepEqual([await stateOf(lab, kept), await stateOf(lab, out)], ['AVAILABLE', 'ISSUED']);
  assert.equal((await must(lab.get(`${BLOOD}/requests/${request.id}`))).request.status, 'CANCELLED');
  const [notice] = await noticesOf(lab);
  assert.ok(notice.isUrgent && notice.text.includes(`to be brought back: unit ${out.unitNo}.`) && /kept for them is free/.test(notice.text), notice.text);
  // A reaction can come hours later, when the patient is at home already
  assert.equal((await bank.nurse.post(`${patient.at}/units/${matchId}/readings`, { temperature: 101 })).status, 201);
  await must(bank.nurse.post(`${patient.at}/units/${matchId}/reaction`, { signs: 'Fever at home' }));

  const dying = await bank.admit();
  await confirm(lab, dying, 'O-');
  const last = await ask(bank.doctor, dying);
  await must(match(lab, last, kept));
  await must(bank.doctor.post(`/hospital/records/${dying.id}/death`, { diedAt: new Date().toISOString(), place: 'HERE', cause: 'Bleeding' }));
  assert.equal(await stateOf(lab, kept), 'AVAILABLE');
  assert.match((await texts(lab))[0], /has died/);
});

test('a stay in which blood was given or asked for is not cancelled as a mistake', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const cancel = (patient) => bank.desk.post(`/hospital/admissions/${patient.admissionId}/cancel`, { reason: 'By mistake' });
  const patient = await bank.admit();
  const request = await ask(bank.doctor, patient);
  await refused(cancel(patient), 'HAS_RECORDS');
  await must(bank.doctor.post(`${patient.at}/requests/${request.id}/cancel`, { reason: 'Wrong patient' }));
  await must(cancel(patient));

  // Asked for before the stay: it may still be needed, so the laboratory is told to ask
  const visitor = await visit(bank);
  await confirm(lab, visitor, 'O-');
  const unit = await shelve(lab);
  const before = await ask(bank.doctor, visitor);
  const matchId = matchOf(await must(match(lab, before, unit))).id;
  const admit = async () => (await must(bank.desk.post('/hospital/admissions', { patientId: visitor.id, doctorId: bank.doctorId, bedId: bank.beds.shift() }))).admission.id;
  await must(cancel({ admissionId: await admit() }));
  assert.match((await texts(lab))[0], /Ask whether the blood is still needed/);
  assert.equal(await stateOf(lab, unit), 'RESERVED');
  const admissionId = await admit();
  await must(issue(lab, matchId));
  await must(hang(bank.nurse, visitor, matchId, unit, bank.second));
  await refused(cancel({ admissionId }), 'HAS_RECORDS');
});

test('what was changed before sending again is not said to be saved', async () => {
  const bank = await newBank();
  const patient = await bank.admit();
  const requestKey = key();
  const body = { component: 'RED_CELLS', units: 1, reason: 'Bleeding', requestKey };
  for (let i = 0; i < 2; i++) await must(bank.doctor.post(`${patient.at}/requests`, body));
  assert.match((await refused(bank.doctor.post(`${patient.at}/requests`, { ...body, units: 4, urgency: 'EMERGENCY' }), 'ALREADY_SENT')).message, /1 of red cells, not urgent/);
  const bag = { component: 'RED_CELLS', bloodGroup: 'B+', volumeMl: 300, source: 'Red Cross', sourceNo: 'AS-1', expiresOn: inDays(5), requestKey: key() };
  for (let i = 0; i < 2; i++) await must(bank.lab.post(`${BLOOD}/units`, bag));
  await refused(bank.lab.post(`${BLOOD}/units`, { ...bag, bloodGroup: 'O+' }), 'ALREADY_SENT');
  assert.equal((await receive(bank.lab)).unitNo, 2, 'no number is skipped');
});

test('two people at once hear the same plain sentence as one after the other', async () => {
  const bank = await newBank();
  const { lab } = bank;
  const [one, two] = [await bank.admit(), await bank.admit()];
  const codes = (answers) => answers.map((answer) => answer.code ?? answer.status).sort();
  for (let round = 0; round < 5; round++) {
    const label = `SAME-${round}`;
    const takenAt = minutesAgo(100 + round * 5);
    assert.deepEqual(codes(await Promise.all([one, two].map((patient) => lab.post(`${BLOOD}/samples`, { patientId: patient.id, label, takenAt, takenBy: 'Nurse', bloodGroup: 'A+' })))), [201, 'SAMPLE_EXISTS']);
    assert.deepEqual(codes(await Promise.all([lab, bank.admin].map((person) => person.post(`${BLOOD}/setup/tests`, { name: label })))), [201, 'TEST_EXISTS']);
  }
});

test('a year typed wrong does not keep a unit on the shelf for good', async () => {
  const { lab } = await newBank();
  const bag = { component: 'RED_CELLS', bloodGroup: 'B+', volumeMl: 300, source: 'Red Cross', sourceNo: 'Y-1', expiresOn: inDays(400), requestKey: key() };
  await refused(lab.post(`${BLOOD}/units`, { ...bag, expiresOn: inDays(5000) }), 'CHECK_YEAR', 400);
  await must(lab.put(`${BLOOD}/setup/components`, { component: 'RED_CELLS', shelfLifeDays: 35 }));
  await refused(lab.post(`${BLOOD}/units`, bag), 'KEEPS_TOO_LONG');
  await refused(lab.post(`${BLOOD}/units`, { ...bag, expiresOn: inDays(30), collectedOn: inDays(-10) }), 'KEEPS_TOO_LONG');
  await must(lab.post(`${BLOOD}/units`, { ...bag, anyway: ['KEEPS_TOO_LONG'] }));
});

test('blood found unsafe long after, when its doctors have left the hospital: whoever is told can open the record', async () => {
  const bank = await newBank({ tests: ['HIV'] });
  const { lab, testIds: [testId] } = bank;
  const third = await newDoctor(bank.admin);
  const patient = await bank.admit();
  await confirm(lab, patient, 'O-');
  const unit = await receive(lab);
  await must(lab.post(`${BLOOD}/units/${unit.id}/group`, { bloodGroup: 'O-' }));
  await must(lab.post(`${BLOOD}/units/${unit.id}/results`, { results: [{ testId, isReactive: false }] }));
  const { matchId } = await bring(bank, patient, unit);
  await must(hang(bank.nurse, patient, matchId, unit, bank.second));
  await must(bank.nurse.post(`${patient.at}/units/${matchId}/end`, { volumeMl: 300 }));
  await must(await goHome(bank, patient));
  // Three days ago; the guard of the table is off for this one connection only
  await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    prisma.$executeRaw`UPDATE transfusions SET started_at = started_at - interval '3 days', ended_at = ended_at - interval '3 days' WHERE match_id = ${matchId}`,
  ]);
  await prisma.user.update({ where: { id: bank.doctorId }, data: { isActive: false } });
  assert.equal((await third.me.get(patient.at)).status, 404);
  await must(lab.post(`${BLOOD}/units/${unit.id}/results`, { results: [{ testId, isReactive: true }] }));
  assert.ok((await texts(third.me)).some((text) => /was not safe/.test(text)));
  await must(third.me.get(patient.at));
  assert.equal((await bank.nurse.get(patient.at)).status, 404);
});

test('a donation or a bag sent again with another group, date or bank is not said to be saved', async () => {
  const { lab } = await newBank();
  const { donor } = await must(lab.post(`${BLOOD}/donors`, { name: 'Ram', gender: 'MALE' }));
  const at = `${BLOOD}/donors/${donor.id}/donations`;
  const units = [{ component: 'RED_CELLS', volumeMl: 280, expiresOn: inDays(20) }];
  const body = { fitNote: 'Well', bloodGroup: 'A+', requestKey: key(), units };
  await must(lab.post(at, body));
  await refused(lab.post(at, { ...body, bloodGroup: 'O+' }), 'ALREADY_SENT');
  await refused(lab.post(at, { ...body, units: [{ ...units[0], expiresOn: inDays(30) }] }), 'ALREADY_SENT');
  // The same form, also when the group was put right since
  const [{ units: [unit] }] = (await must(lab.get(`${BLOOD}/donors/${donor.id}`))).donor.donations;
  await must(lab.post(`${BLOOD}/units/${unit.id}/group`, { bloodGroup: 'B+' }));
  assert.equal((await must(lab.post(at, body))).donor.donations.length, 1);
  const bag = { component: 'RED_CELLS', bloodGroup: 'B+', volumeMl: 300, source: 'Red Cross', sourceNo: 'AS-2', expiresOn: inDays(5), requestKey: key() };
  for (let i = 0; i < 2; i++) await must(lab.post(`${BLOOD}/units`, bag));
  await refused(lab.post(`${BLOOD}/units`, { ...bag, source: 'Army Hospital' }), 'ALREADY_SENT');
});

test('leaving the emergency department frees what was kept, and waits for blood that runs', async () => {
  const bank = await newBank();
  const { lab, doctor, nurse, desk } = bank;
  const { id } = await newPatient(desk);
  const { patientNo } = await prisma.patient.findUnique({ where: { id }, select: { patientNo: true } });
  const patient = { id, patientNo, at: `/hospital/records/${id}/blood` };
  const { visit } = await must(desk.post('/hospital/emergency', { patientId: id, complaint: 'Bleeding', cameBy: 'WALKED', requestKey: key() }));
  const taken = (await must(doctor.post(`/hospital/emergency/${visit.id}/take`, { fromDoctorId: null }))).visit;
  await confirm(lab, patient, 'O-');
  const [running, kept] = [await shelve(lab), await shelve(lab)];
  const { matchId, request } = await bring(bank, patient, running, { units: 2 });
  await must(match(lab, request, kept));
  await must(hang(nurse, patient, matchId, running, bank.second));
  await must(doctor.put(`/hospital/appointments/${taken.appointmentId}/consultation`, { diagnosis: 'Bleeding', finish: true }));
  const leave = () => doctor.post(`/hospital/emergency/${visit.id}/end`, { outcome: 'HOME' });
  await refused(leave(), 'STILL_RUNNING');
  await must(nurse.post(`${patient.at}/units/${matchId}/end`, { volumeMl: 300 }));
  await must(leave());
  assert.equal(await stateOf(lab, kept), 'AVAILABLE');
  assert.match((await texts(lab))[0], /has left the hospital/);
});
