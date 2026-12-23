import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, PASSWORD, startApp, stopApp } from './helpers.js';

/**
 * One patient through every department, where each module has to go on where the last one
 * stopped: the emergency door, a bed, the blood bank, a birth, the kitchen, an incident, a
 * certificate, and the final bill. She came unconscious, so all of it is written about
 * "Unknown woman" first and has to follow when it turns out who she is.
 */

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `across-${++keys}`;
const BLOOD = '/hospital/blood';
const today = localDay();
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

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

/** Everybody who works in one hospital, with a ward, a priced lunch and a priced unit of blood. */
async function openHospital() {
  const { admin, hospitalId } = await newHospital();
  const people = {};
  for (const [name, role] of Object.entries({ desk: 'RECEPTIONIST', nurse: 'NURSE', lab: 'LAB_TECHNICIAN', cook: 'STAFF', accountant: 'ACCOUNTANT' })) people[name] = (await newStaff(admin, role)).me;
  const witness = await newStaff(admin, 'NURSE');
  const doctor = await newDoctor(admin, { name: 'Dr Rai', consultationFee: 500 });
  const midwife = await newDoctor(admin, { name: 'Dr Sharma' });
  const { wards: [ward] } = await must(admin.post('/hospital/wards', { name: 'General', dailyPrice: 1000, bedCount: 3 }));
  const lunch = (await must(admin.post('/hospital/services', { name: 'Lunch', price: 150 }))).service;
  const unit = (await must(admin.post('/hospital/services', { name: 'Unit of blood', price: 1500 }))).service;
  const { times } = await must(admin.get('/hospital/meals/times'));
  await must(admin.put(`/hospital/meals/times/${times[1].id}`, { name: 'Lunch', startsAt: '13:00', serviceId: lunch.id }));
  await must(admin.put(`${BLOOD}/setup/components`, { component: 'RED_CELLS', shelfLifeDays: 35, warnDays: 7, minimums: {}, serviceId: unit.id }));
  return { hospitalId, ...people, witness, doctor, midwife, ward, lunchId: times[1].id };
}

const sample = (lab, patientId, bloodGroup, minutes) => lab.post(`${BLOOD}/samples`, { patientId, label: key(), takenAt: ago(minutes), takenBy: 'Sita', bloodGroup });

test('an unknown woman through every department, and then it turns out who she is', async () => {
  const { hospitalId, desk, nurse, lab, cook, accountant, witness, doctor, midwife, ward, lunchId } = await openHospital();
  const [bed] = ward.beds;

  // The people she might be: one with another blood group, and the right one, whose pregnancy is followed here
  const other = await newPatient(desk, { name: 'Mina Thapa' });
  for (const minutes of [9000, 8000]) await must(sample(lab, other.id, 'B+', minutes));
  const real = await newPatient(desk, { name: 'Mina Magar', phone: '9841555666', address: 'Tansen', dateOfBirth: '1999-02-03' });
  await must(sample(lab, real.id, 'A+', 7000));
  await must(desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: real.id, doctorId: midwife.id }));
  const { section: { pregnancies: [followed] } } = await must(midwife.me.post(`/hospital/records/${real.id}/maternity`, { lastPeriodOn: moveDay(today, -250), requestKey: key() }));

  // The door, a doctor and a bed
  const { visit } = await must(desk.post('/hospital/emergency', { unknown: { gender: 'FEMALE', roughAge: 25 }, cameBy: 'AMBULANCE', complaint: 'Found on the road', requestKey: key() }));
  const her = visit.patient;
  const at = `/hospital/records/${her.id}`;
  await must(nurse.post(`/hospital/emergency/${visit.id}/triage`, { priority: 1, requestKey: key() }));
  await must(doctor.me.post(`/hospital/emergency/${visit.id}/take`, {}));
  const { visit: { admission } } = await must(doctor.me.post(`/hospital/emergency/${visit.id}/end`, { outcome: 'ADMITTED' }));
  await must(desk.post(`/hospital/admissions/${admission.id}/admit`, { bedId: bed.id }));

  // Blood: two samples, a unit that fits, given at the bed by two people
  for (const minutes of [60, 20]) await must(sample(lab, her.id, 'A+', minutes));
  const { section: { requests: [asked] } } = await must(doctor.me.post(`${at}/blood/requests`, { component: 'RED_CELLS', units: 1, reason: 'Bleeding', requestKey: key() }));
  const bag = (await must(lab.post(`${BLOOD}/units`, { component: 'RED_CELLS', bloodGroup: 'A+', volumeMl: 300, source: 'Red Cross', sourceNo: 'RC-1', expiresOn: moveDay(today, 20), requestKey: key() }))).unit;
  await must(lab.post(`${BLOOD}/units/${bag.id}/group`, { bloodGroup: 'A+' }));
  await must(lab.post(`${BLOOD}/units/${bag.id}/clear`, { isSafe: true, statement: 'Tested by the Red Cross, paper seen' }));
  const { request: { matches: [match] } } = await must(lab.post(`${BLOOD}/requests/${asked.id}/matches`, { unitId: bag.id, result: 'COMPATIBLE' }));
  await must(lab.post(`${BLOOD}/matches/${match.id}/issue`, { issuedTo: 'Ram, porter' }));
  await must(nurse.post(`${at}/blood/units/${match.id}/start`, { patientNo: her.patientNo, unitNo: bag.unitNo, witnessId: witness.id, witnessPassword: PASSWORD }));

  // The birth of a child who becomes a patient
  const { section: { pregnancies: [pregnancy] } } = await must(nurse.post(`${at}/maternity`, { datesUnknown: true, requestKey: key() }));
  const { section: { pregnancies: [{ birth: { babies: [baby] } }] } } = await must(
    nurse.post(`${at}/maternity/${pregnancy.id}/births`, { bornAt: ago(10), way: 'NORMAL', deliveredBy: 'Nurse', babies: [{ sex: 'FEMALE', isAlive: true, weight: 2900 }], requestKey: key() }),
  );
  await must(nurse.post(`${at}/babies/${baby.id}/register`, { name: 'Girl born on the ward' }));
  const { patientId: childId } = await prisma.baby.findUnique({ where: { id: baby.id } });

  // The kitchen, an incident, a complaint and a certificate
  await must(nurse.post(`${at}/diet`, { diet: 'SOFT' }));
  await must(cook.post('/hospital/meals/marks', { mealId: lunchId, day: today, marks: [{ admissionId: admission.id, isTaken: true }] }));
  await must(nurse.post('/hospital/incidents', { kind: 'FALL', harm: 'NO_HARM', happenedAt: ago(5), place: 'Ward', text: 'Slid from the bed', patientNo: her.patientNo, requestKey: key() }));
  await must(desk.post('/hospital/complaints', { isPraise: false, about: 'STAFF', fromName: 'A visitor', text: 'Nobody told us anything', patientNo: her.patientNo, requestKey: key() }));
  await must(doctor.me.post(`${at}/certificates`, { kind: 'OTHER', title: 'For the police', text: 'Is treated here', requestKey: key() }));
  await must(desk.post(`/hospital/deposits/${her.id}`, { treatment: 500, method: 'CASH', requestKey: key() }));

  // Who is she? Not somebody with another blood group
  const identify = (patientId) => desk.post(`/hospital/emergency/${visit.id}/identify`, { patientId, reason: 'Her brother came' });
  const wrong = await refused(identify(other.id), 'OTHER_BLOOD_GROUP');
  assert.match(wrong.message, /A\+ here and B\+ for Mina Thapa/);
  await must(identify(real.id));

  // Everything is hers now
  const hers = `/hospital/records/${real.id}`;
  const section = async (name, person = nurse) => (await must(person.get(`${hers}/${name}`))).section;
  assert.equal((await section('blood', doctor.me)).requests[0].id, asked.id);
  const { pregnancies } = await section('maternity');
  assert.deepEqual(pregnancies.map((item) => item.id).sort(), [followed.id, pregnancy.id].sort());
  assert.equal((await section('diet')).current.diet, 'SOFT');
  assert.equal((await section('certificates')).rows.length, 1);
  assert.equal((await prisma.incident.findFirst({ where: { hospitalId } })).patientId, real.id);
  assert.equal((await prisma.complaint.findFirst({ where: { hospitalId } })).patientId, real.id);
  assert.equal((await prisma.patient.findUnique({ where: { id: real.id } })).bloodGroup, 'A+', 'three samples agree');
  const { entries } = await section('timeline', doctor.me);
  for (const kind of ['EMERGENCY', 'BLOOD', 'MATERNITY']) assert.ok(entries.some((entry) => entry.kind === kind), `no ${kind} in ${[...new Set(entries.map((entry) => entry.kind))]}`);
  const child = await must(nurse.get(`/hospital/records/${childId}/maternity`));
  assert.match(JSON.stringify(child.section), /Mina Magar/, 'the child has a mother with a name');
  const { list } = await must(cook.get(`/hospital/meals?mealId=${lunchId}&day=${today}`));
  assert.deepEqual(list.wards[0].patients.map((row) => [row.name, row.serving.isTaken]), [['Mina Magar', true]]);

  // The old number leads to the new one, and nothing more can be written there
  const old = await refused(lab.post(`${BLOOD}/samples`, { patientNo: her.patientNo, label: key(), takenAt: ago(1), takenBy: 'Sita', bloodGroup: 'A+' }), 'JOINED', 404);
  assert.match(old.message, new RegExp(`patient ${real.patientNo}\\b`));
  await refused(desk.post(`/hospital/deposits/${her.id}`, { treatment: 500, method: 'CASH', requestKey: key() }), 'JOINED', 404);
  assert.deepEqual((await must(desk.get('/hospital/deposits?search=Unknown'))).rows, []);
  await assert.rejects(prisma.vitalSigns.create({ data: { hospitalId, patientId: her.id, pulse: 80, recordedById: witness.id } }), /JOINED_PATIENT/);
  await assert.rejects(prisma.patient.update({ where: { id: her.id }, data: { name: 'x' } }), /JOINED_PATIENT/);

  // She goes home: a night, a lunch and a unit of blood, less what was paid in advance
  await must(nurse.post(`${hers}/blood/units/${match.id}/end`, { volumeMl: 300 }));
  await must(doctor.me.post(`/hospital/admissions/${admission.id}/summary`, { diagnosis: 'Bleeding after a birth on the road', editor: key() }));
  const { bill } = await must(desk.post(`/hospital/admissions/${admission.id}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: 2650, fromDeposit: 500 } }));
  assert.deepEqual([bill.total, bill.patient.id], [2650, real.id]);
  const { wards } = await must(cook.get('/hospital/cleaning'));
  assert.deepEqual(wards.flatMap((place) => place.tasks.map((task) => task.place)), ['Bed 1']);

  // And the books agree with all of it
  const { report } = await must(accountant.get('/hospital/accounts/trial-balance'));
  assert.equal(report.debit, report.credit);
  const { accounts } = await must(accountant.get('/hospital/accounts/chart'));
  const held = Object.fromEntries(accounts.filter((account) => account.balance).map((account) => [account.role ?? account.name, account.balance]));
  assert.equal(held.DEPOSITS ?? 0, 0);
  assert.equal(held.CASH, 2650);
});

test('two pregnancies being followed at once are for the ward to sort out before two records become one', async () => {
  const { desk, nurse, doctor, midwife } = await openHospital();
  const real = await newPatient(desk);
  await must(desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: real.id, doctorId: midwife.id }));
  await must(midwife.me.post(`/hospital/records/${real.id}/maternity`, { lastPeriodOn: moveDay(today, -200), requestKey: key() }));
  const { visit } = await must(desk.post('/hospital/emergency', { unknown: { gender: 'FEMALE' }, cameBy: 'WALKED', complaint: 'Confused', requestKey: key() }));
  await must(doctor.me.post(`/hospital/emergency/${visit.id}/take`, {}));
  const { section: { pregnancies: [open] } } = await must(doctor.me.post(`/hospital/records/${visit.patient.id}/maternity`, { datesUnknown: true, requestKey: key() }));
  const identify = () => nurse.post(`/hospital/emergency/${visit.id}/identify`, { patientId: real.id, reason: 'Her card' });
  await refused(identify(), 'TWO_PREGNANCIES');
  const toDesk = await refused(desk.post(`/hospital/emergency/${visit.id}/identify`, { patientId: real.id, reason: 'Her card' }), 'ASK_A_NURSE');
  assert.ok(!/pregnan/i.test(JSON.stringify(toDesk)), 'the desk does not learn it from the refusal');
  await must(doctor.me.post(`/hospital/records/${visit.patient.id}/maternity/${open.id}/end`, { endedAs: 'MISTAKE', note: 'Is followed on her own record' }));
  await must(identify());
});

test('every rule on a table that names a patient lets a join through, and refuses what comes after it', async () => {
  const names = await prisma.$queryRaw`
    SELECT c.relname AS name,
           (SELECT array_agg(t.tgname::text) FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND (t.tgtype & 16) <> 0 AND p.prosrc NOT LIKE '%is_joining_patients%') AS blocks,
           EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE t.tgrelid = c.oid AND p.proname = 'refuse_joined_patient') AS "isClosed"
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND a.attname = 'patient_id' AND NOT a.attisdropped AND c.relname <> 'audit_entries'`;
  assert.ok(names.length > 35, 'found the tables');
  assert.deepEqual(names.filter((table) => table.blocks).map((table) => [table.name, table.blocks]), [], 'would stop a join');
  assert.deepEqual(names.filter((table) => !table.isClosed).map((table) => table.name), [], 'could still get something new about a joined record');
});
