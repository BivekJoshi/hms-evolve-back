import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { isStillTaken } from '../src/utils/doseTimes.js';
import { describeMedicine, inCommon, isAllergicTo, isCalled } from '../src/utils/medicineMatch.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, PASSWORD, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `prescribing-${++keys}`;

async function newClinic() {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: pharmacist, id: pharmacistId } = await newStaff(admin, 'PHARMACIST', 'Nabin');
  const doctor = await newDoctor(admin);
  const patient = await newPatient(desk);
  const visit = async (who = patient) => `/hospital/appointments/${(await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: who.id, doctorId: doctor.id })).appointment.id}`;
  const list = async (values) => (await pharmacist.post('/hospital/pharmacy/medicines', { strength: '', form: 'TABLET', price: 1, saleRule: 'ANYONE', ...values })).medicine;
  const check = async (path, names) => (await doctor.me.post(`${path}/check-medicines`, { medicines: names.map((name) => (typeof name === 'string' ? { name } : name)) })).warnings;
  const finish = (path, medicines, more) => doctor.me.put(`${path}/consultation`, { diagnosis: 'x', medicines, finish: true, ...more });
  return { admin, hospitalId, desk, pharmacist, pharmacistId, doctor, patient, visit, list, check, finish };
}

test('names: groups, spellings and what is inside, without taking one for another', () => {
  const medicine = (name, contains) => describeMedicine({ name, contains });
  const allergic = [
    ['Amoxicillin 500 mg', null, 'Penicillins'],
    ['Amoxicillin', null, 'ampicillin injection'],
    ['Moxikind-CV 625', 'Amoxicillin, Clavulanic acid', 'Penicillin'],
    ['Co-trimoxazole 960 mg', null, 'sulpha'],
    ['Ibuprofen 400mg tab', null, 'Aspirin'],
    ['Tramadol 50 mg', null, 'Penicillin, tramadol'],
    ['Morphine', null, 'Opioids'],
    // As people type: a letter wrong, too few or in the wrong place, in the allergy or in the medicine.
    ['Amoxicillin 500 mg', null, 'Penicilin'],
    ['Amoxicillin 500 mg', null, 'allergic to pencilin'],
    ['Amoxicilin 500 mg', null, 'Penicillin'],
    ['Gentamycin 80 mg', null, 'Gentamicin'],
    ['Diclofenac 50 mg', null, 'Asprin'],
    ['Metronidazole 400 mg', null, 'metrondiazole'],
    // One medicine under two names.
    ['Lidocaine 2% injection', null, 'Lignocaine'],
    ['Frusemide 40 mg', null, 'Furosemide'],
    ['Cefadroxil 500 mg', null, 'Cephalosporins'],
    ['Acetaminophen', null, 'Paracetamol'],
  ];
  for (const [name, contains, substance] of allergic) assert.ok(isAllergicTo(medicine(name, contains), substance), `${name} / ${substance}`);
  const fine = [['Ferrous sulphate 200 mg', 'Sulfa drugs'], ['Spironolactone', 'Iron'], ['Morphine', 'Tramadol'], ['Paracetamol 500 mg', 'Eggs'], ['Cefixime', 'Penicillin']];
  fine.push(['Lincomycin', 'Vancomycin'], ['Domperidone', 'Risperidone'], ['Clotrimazole', 'Cotrimoxazole'], ['Cycloserine', 'Ciclosporin'], ['Fluconazole', 'Flucloxacillin'], ['Quinine', 'Quinidine']); // near, but not the same
  for (const [name, substance] of fine) assert.ok(!isAllergicTo(medicine(name), substance), `${name} / ${substance}`);
  assert.ok(!isCalled(medicine('Nystatin drops'), 'Statin'));
  assert.ok(!isCalled(medicine('Miconazole nitrate cream'), 'Nitrate'));
  assert.ok(isCalled(medicine('Isosorbide mononitrate 20'), 'nitrates'));
  assert.equal(inCommon(medicine('Paracetamol 500 mg'), medicine('paracetamol syrup')), 'the same medicine');
  assert.equal(inCommon(medicine('Diclofenac 50'), medicine('Flexon', 'Ibuprofen, Paracetamol')), 'both NSAID');
  assert.equal(inCommon(medicine('Brand A', 'Zinc'), medicine('Brand B', 'zinc, Vitamin C')), 'both contain Zinc');
  assert.equal(inCommon(medicine('Cefixime'), medicine('Amoxicillin')), null);
  assert.equal(inCommon(medicine('Lignocaine 2%'), medicine('Lidocaine gel')), 'the same medicine');

  const ago = (days) => new Date(Date.now() - days * 24 * 60 * 60_000);
  assert.ok(isStillTaken({ duration: '5 days', orderedAt: ago(4) }));
  assert.ok(!isStillTaken({ duration: '5 days', orderedAt: ago(6) }));
  assert.ok(isStillTaken({ duration: 'Continue', orderedAt: ago(200) }));
  assert.ok(isStillTaken({ duration: null, orderedAt: ago(20) }) && !isStillTaken({ duration: null, orderedAt: ago(40) }));
  assert.ok(!isStillTaken({ frequency: 'Stat', orderedAt: ago(0) }));
});

test('an allergy: the doctor writes why, and what nearly killed the patient is refused', async () => {
  const { hospitalId, doctor, pharmacist, visit, check, finish, list } = await newClinic();
  const amoxicillin = await list({ name: 'Amoxicillin', strength: '500 mg', saleRule: 'PRESCRIPTION' });
  const path = await visit();
  const prescribed = [{ medicineId: amoxicillin.id, name: 'Amoxicillin 500 mg', quantity: 2 }];
  assert.deepEqual(await check(path, prescribed), []);
  await doctor.me.post(`${path}/allergies`, { substance: 'Penicillin', reaction: 'Rash' });
  const [warning] = await check(path, ['Zinc', ...prescribed]);
  assert.deepEqual([warning.kind, warning.level, warning.positions], ['ALLERGY', 'REASON', [2]]);
  assert.match(warning.text, /Amoxicillin 500 mg: the patient is allergic to Penicillin \(Rash\)/);

  assert.equal((await doctor.me.put(`${path}/consultation`, { medicines: prescribed, version: 0, editor: 'a' })).status, 200, 'a draft is never stopped');
  const asked = await finish(path, prescribed, { editor: 'a' });
  assert.equal(asked.code, 'REASON_NEEDED');
  assert.equal(asked.warnings.length, 1);
  const done = await finish(path, prescribed, { editor: 'a', warningReason: 'Only a rash as a child' });
  assert.deepEqual([done.visit.consultation.warnings, done.visit.consultation.warningReason], [[warning.text], 'Only a rash as a child']);
  assert.equal((await finish(path, prescribed, { editor: 'a', warningReason: 'Only a rash as a child' })).status, 200, 'sent again');

  // The pharmacist sees why, and still answers for their own part.
  const consultationId = done.visit.consultation.id;
  const { prescription } = await pharmacist.get(`/hospital/pharmacy/prescriptions/${consultationId}`);
  assert.equal(prescription.warningReason, 'Only a rash as a child');

  const severe = await visit();
  await doctor.me.post(`${severe}/allergies`, { substance: 'Ampicillin', reaction: 'Could not breathe', isSevere: true });
  assert.equal((await check(severe, prescribed))[0].level, 'STOP');
  const refused = await finish(severe, prescribed, { warningReason: 'I insist' });
  assert.equal(refused.code, 'SEVERE_ALLERGY');
  assert.equal((await finish(severe, [{ name: 'Azithromycin' }])).status, 200);

  await pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: amoxicillin.id, batchNo: 'A', expiresOn: '2030-01-01', quantity: 10, requestKey: key() });
  const given = await pharmacist.post('/hospital/pharmacy/dispense', { consultationId, lines: [{ medicineId: amoxicillin.id, quantity: 2, prescribedId: prescription.lines[0].id }], allergiesAsked: true, allergyReason: 'I insist', payment: { method: 'CASH', requestKey: key(), expectedTotal: 2 } });
  assert.equal(given.code, 'SEVERE_ALLERGY');
  assert.equal(await prisma.dispense.count({ where: { hospitalId } }), 0);
});

test('an allergy counts as it was written down: misspelt, by its other name, or by the brand on the box', async () => {
  const { doctor, visit, check, finish, list } = await newClinic();
  await list({ name: 'Flexon', contains: 'Ibuprofen, Paracetamol' });
  const path = await visit();
  for (const substance of ['Penicilin', 'Lignocaine', 'Flexon tablet']) await doctor.me.post(`${path}/allergies`, { substance, reaction: 'Rash' });
  assert.deepEqual((await check(path, ['Amoxicillin 500 mg', 'Lidocaine 2%', 'Diclofenac 50 mg', 'Azithromycin', 'Zinc'])).map(({ text }) => text), [
    'Amoxicillin 500 mg: the patient is allergic to Penicilin (Rash)',
    'Lidocaine 2%: the patient is allergic to Lignocaine (Rash)',
    'Diclofenac 50 mg: the patient is allergic to Flexon tablet, which contains Ibuprofen (Rash)',
  ]);
  await doctor.me.post(`${path}/allergies`, { substance: 'Cefriaxone', isSevere: true });
  assert.equal((await finish(path, [{ name: 'Ceftriaxone 1 g' }], { warningReason: 'I insist' })).code, 'SEVERE_ALLERGY');
});

test("pairs: the pharmacist's list, against this prescription and what the patient already takes", async () => {
  const { admin, pharmacist, doctor, desk, visit, check, finish, list } = await newClinic();
  const safety = await pharmacist.get('/hospital/pharmacy/safety');
  assert.deepEqual([safety.pairs, safety.usualPairs.length > 10], [[], true]);
  assert.equal((await doctor.me.get('/hospital/pharmacy/safety')).status, 403);
  const first = await visit();
  assert.deepEqual(await check(first, ['Warfarin 5 mg', 'Ibuprofen 400 mg']), [], 'the app warns of no pair by itself');

  const { pairs, usualPairs } = await admin.post('/hospital/pharmacy/safety/pairs', { usual: true });
  assert.deepEqual([pairs.length, usualPairs], [safety.usualPairs.length, []]);
  assert.equal((await pharmacist.post('/hospital/pharmacy/safety/pairs', { first: 'nsaids', second: 'warfarin', effect: 'x' })).status, 409, 'the same the other way round');
  assert.equal((await pharmacist.post('/hospital/pharmacy/safety/pairs', { first: '5 mg', second: 'warfarin', effect: 'x' })).status, 400);
  await pharmacist.post('/hospital/pharmacy/safety/pairs', { first: 'Brufen', second: 'Zinc', effect: 'Only a test' });

  const [found] = await check(first, ['Warfarin 5 mg', 'Ibuprofen 400 mg', 'Zinc']);
  assert.deepEqual([found.kind, found.level, found.positions], ['PAIR', 'REASON', [1, 2]]);
  assert.equal((await finish(first, [{ name: 'Warfarin 5 mg', duration: 'Continue' }])).status, 200);

  // Weeks later: what she was given then still counts. A brand counts by what is in it.
  const flexon = await list({ name: 'Flexon', contains: 'Ibuprofen, Paracetamol' });
  const second = await visit();
  const texts = (await check(second, [{ medicineId: flexon.id, name: 'Flexon' }, 'Paracetamol 500 mg', 'Warfarin 5 mg'])).map(({ level, text }) => `${level} ${text}`);
  assert.deepEqual(texts, [
    'REASON Flexon with Warfarin 5 mg: Bleeding, above all from the stomach',
    'REASON Flexon with Warfarin 5 mg, which the patient already takes: Bleeding, above all from the stomach',
    'NOTE Flexon and Paracetamol 500 mg: both Paracetamol',
    'NOTE Warfarin 5 mg and Warfarin 5 mg, which the patient already takes: the same medicine',
  ]);

  // Over the counter: nobody has looked at it yet, so the pharmacist does.
  await pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: flexon.id, batchNo: 'A', expiresOn: '2030-01-01', quantity: 10, requestKey: key() });
  const { patient: { id: patientId } } = (await doctor.me.get(`${second}/visit`)).visit.appointment;
  const sell = (more) => pharmacist.post('/hospital/pharmacy/dispense', { lines: [{ medicineId: flexon.id, quantity: 1 }], allergiesAsked: true, payment: { method: 'CASH', requestKey: key(), expectedTotal: 1 }, ...more });
  assert.equal((await sell({ patientId })).code, 'ALLERGY_MATCH');
  assert.equal((await sell({ patientId, allergyReason: 'Warfarin was stopped last week' })).status, 201);
  assert.equal((await sell({ patientId: (await newPatient(desk)).id })).status, 201);

  const pair = pairs.find((row) => row.first === 'Warfarin' && row.second === 'NSAID');
  const changed = await pharmacist.patch(`/hospital/pharmacy/safety/pairs/${pair.id}`, { isActive: false });
  assert.equal(changed.pairs.at(-1).isActive, false);
  assert.ok(!(await check(second, ['Warfarin 5 mg', 'Ibuprofen'])).some((warning) => warning.kind === 'PAIR'));
});

test('on the ward: a round is checked against what is ordered, and a high-alert dose by two people', async () => {
  const { admin, desk, doctor, pharmacist, patient, list } = await newClinic();
  const { me: nurse, id: nurseId } = await newStaff(admin, 'NURSE', 'Maya');
  const { id: otherId } = await newStaff(admin, 'NURSE', 'Sita');
  const { id: deskId } = await newStaff(admin, 'RECEPTIONIST');
  const insulin = await list({ name: 'Insulin glargine', form: 'INJECTION' });
  await list({ name: 'Cetirizine' });
  await admin.post('/hospital/pharmacy/safety/pairs', { first: 'Insulin', second: 'Prednisolone', effect: 'Blood sugar rises' });
  const { usualHighAlert } = await pharmacist.get('/hospital/pharmacy/safety');
  assert.deepEqual(usualHighAlert.map((row) => row.name), ['Insulin glargine']);
  const { highAlert } = await pharmacist.put('/hospital/pharmacy/safety/high-alert', { medicineIds: [insulin.id], isHighAlert: true });
  assert.deepEqual(highAlert.map((row) => row.id), [insulin.id]);

  const { wards } = await admin.post('/hospital/wards', { name: 'General', dailyPrice: 100, bedCount: 1 });
  const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: wards[0].beds[0].id });
  const stay = `/hospital/admissions/${admission.id}`;
  // Written by hand, it is still the insulin of the list.
  await doctor.me.post(`${stay}/rounds`, { medicines: [{ name: 'Insulin 10 units' }, { name: 'Cetirizine' }], editor: key() });
  const round = (more) => doctor.me.post(`${stay}/rounds`, { medicines: [{ name: 'Prednisolone 20 mg' }], editor: key(), ...more });
  assert.match((await doctor.me.post(`${stay}/check-medicines`, { kind: 'ROUND', medicines: [{ name: 'Prednisolone 20 mg' }] })).warnings[0].text, /Blood sugar rises/);
  assert.deepEqual((await doctor.me.post(`${stay}/check-medicines`, { kind: 'DISCHARGE', medicines: [{ name: 'Prednisolone 20 mg' }] })).warnings, [], 'what is given on the ward ends there');
  assert.equal((await round()).code, 'REASON_NEEDED');
  assert.equal((await round({ warningReason: 'Short course, sugar checked' })).status, 201);

  const { chart } = await nurse.get(`${stay}/chart`);
  assert.deepEqual(chart.medicines.map((row) => [row.name, row.isHighAlert]), [['Prednisolone 20 mg', false], ['Insulin 10 units', true], ['Cetirizine', false]]);
  assert.ok(chart.checkers.some((person) => person.id === otherId) && !chart.checkers.some((person) => [nurseId, deskId].includes(person.id)));
  const give = (index, more) => nurse.post(`${stay}/chart/medicines`, { prescribedId: chart.medicines[index].id, outcome: 'GIVEN', requestKey: key(), ...more });
  assert.equal((await give(2)).status, 201);
  assert.equal((await give(1)).code, 'WITNESS_NEEDED');
  assert.equal((await give(1, { witnessId: nurseId, witnessPassword: PASSWORD })).code, 'WITNESS_NEEDED');
  assert.equal((await give(1, { witnessId: deskId, witnessPassword: PASSWORD })).code, 'WRONG_WITNESS');
  assert.equal((await give(1, { witnessId: otherId, witnessPassword: 'wrong' })).code, 'WRONG_WITNESS');
  assert.equal((await give(1, { outcome: 'HELD', note: 'Sugar is low' })).status, 201, 'nothing to check when it is not given');
  const given = await give(1, { witnessId: otherId, witnessPassword: PASSWORD });
  assert.deepEqual([given.chart.medicines[1].entries[0].needsCheck, given.chart.medicines[1].entries[0].checkedBy], [true, 'Sita']);
  assert.equal((await give(1, { again: true, notChecked: true })).status, 400);
  const alone = await give(1, { again: true, notChecked: true, note: 'Alone at night' });
  assert.deepEqual([alone.chart.medicines[1].entries[0].needsCheck, alone.chart.medicines[1].entries[0].checkedBy], [true, null]);
});

test('an allergy written down after the order: the doctors hear of it, and the next dose is asked about', async () => {
  const { admin, desk, doctor, patient } = await newClinic();
  const { me: nurse } = await newStaff(admin, 'NURSE', 'Maya');
  const onCall = await newDoctor(admin);
  const { wards } = await admin.post('/hospital/wards', { name: 'General', dailyPrice: 100, bedCount: 1 });
  const { admission } = await desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: wards[0].beds[0].id });
  const stay = `/hospital/admissions/${admission.id}`;
  await onCall.me.post(`${stay}/rounds`, { medicines: [{ name: 'Amoxicillin 500 mg', duration: '5 days' }, { name: 'Zinc' }], editor: key() });
  const give = async (name, more) => {
    const { chart } = await nurse.get(`${stay}/chart`);
    return nurse.post(`${stay}/chart/medicines`, { prescribedId: chart.medicines.find((row) => row.name === name).id, outcome: 'GIVEN', requestKey: key(), ...more });
  };
  const newest = async (who) => (await who.get('/hospital/notifications')).rows[0];
  assert.equal((await give('Amoxicillin 500 mg')).status, 201);
  await nurse.post(`${stay}/allergies`, { substance: 'Dust' });
  assert.equal(await newest(doctor.me), undefined, 'nothing ordered goes against it');

  await nurse.post(`${stay}/allergies`, { substance: 'Penicillin', reaction: 'Rash' });
  for (const who of [doctor.me, onCall.me]) {
    const { text, page, targetId, isUrgent } = await newest(who);
    assert.match(text, /Amoxicillin 500 mg: the patient is allergic to Penicillin \(Rash\)/);
    assert.deepEqual([page, targetId, isUrgent], ['STAY', admission.id, true]);
  }
  const again = { again: true };
  const asked = await give('Amoxicillin 500 mg', again);
  assert.equal(asked.code, 'ALLERGY_MATCH');
  assert.match(asked.message, /allergic to Penicillin \(Rash\).*before you give it/);
  assert.equal((await give('Zinc')).status, 201);
  assert.equal((await give('Amoxicillin 500 mg', { ...again, outcome: 'HELD', note: 'Asked the doctor' })).status, 201);
  const anyway = { ...again, anyway: ['ALLERGY_MATCH'] };
  assert.equal((await give('Amoxicillin 500 mg', anyway)).status, 400, 'what the doctor said is written down');
  assert.equal((await give('Amoxicillin 500 mg', { ...anyway, note: 'On the phone: only a rash as a child' })).status, 201);

  // Ordered by a doctor who knew: they have written why, and nobody is asked again.
  await doctor.me.post(`${stay}/rounds`, { medicines: [{ name: 'Ampicillin 1 g' }], warningReason: 'Only a rash as a child', editor: key() });
  assert.equal((await give('Ampicillin 1 g')).status, 201);
});

test("templates: the doctor's own, shared if they like, and changed by nobody else", async () => {
  const { admin, doctor, desk } = await newClinic();
  const colleague = await newDoctor(admin);
  const path = '/hospital/note-templates';
  assert.equal((await desk.get(path)).status, 403);
  assert.equal((await doctor.me.post(path, { name: 'Fever' })).status, 400, 'nothing in it');
  const fever = { name: 'Fever', complaint: 'Fever for … days', medicines: [{ name: 'Paracetamol 500 mg', frequency: 'Every 6 hours' }] };
  const { templates } = await doctor.me.post(path, fever);
  assert.deepEqual([templates[0].medicines[0].name, templates[0].isMine], ['Paracetamol 500 mg', true]);
  assert.deepEqual((await colleague.me.get(path)).templates, []);
  assert.equal((await doctor.me.post(path, { ...fever, name: 'fever' })).code, 'SAME_NAME');
  assert.equal((await doctor.me.post(path, { ...fever, name: 'fever', isShared: true, replace: true })).templates.length, 1);
  const { templates: shared } = await colleague.me.get(path);
  assert.deepEqual([shared.length, shared[0].isMine], [1, false]);
  assert.equal((await colleague.me.delete(`${path}/${shared[0].id}`)).status, 404);
  assert.deepEqual((await doctor.me.delete(`${path}/${shared[0].id}`)).templates, []);
});
