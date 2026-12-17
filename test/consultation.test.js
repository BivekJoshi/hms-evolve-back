import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offset) => localDay(new Date(Date.now() + offset * DAY_MS));
const statuses = (answers) => answers.map((answer) => answer.status).sort();

/** A hospital with everyone in it, and a patient waiting for the doctor. */
async function newWard() {
  const { admin } = await newHospital();
  const doctor = await newDoctor(admin);
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: nurse } = await newStaff(admin, 'NURSE');
  const patient = await newPatient(desk);
  const arrive = async (doctorId = doctor.id, patientId = patient.id) => {
    const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId, doctorId });
    return { id: appointment.id, visit: `/hospital/appointments/${appointment.id}/visit`, path: `/hospital/appointments/${appointment.id}` };
  };
  return { admin, desk, nurse, doctor, patient, arrive };
}

const NOTES = { complaint: 'Fever for 3 days', findings: 'Throat red', diagnosis: 'Viral fever', advice: 'Rest\nDrink water' };
const MEDICINES = [
  { name: 'Paracetamol 500 mg', dose: '1 tablet', frequency: 'Three times a day', duration: '5 days', instructions: 'After food' },
  { name: 'ORS' },
];

test('the whole visit: nurse takes readings, doctor writes, finishes, and the notes lock', async () => {
  const { nurse, doctor, desk, arrive } = await newWard();
  const { visit, path } = await arrive();

  const taken = await nurse.post(`${path}/vitals`, { systolic: '120', diastolic: '80', pulse: 72, temperature: '101.46', oxygen: 98, weight: '61.25' });
  assert.equal(taken.status, 201);
  assert.equal(taken.visit.vitals[0].temperature, 101.5);
  assert.equal(taken.visit.vitals[0].weight, 61.3);

  const opened = (await doctor.me.get(visit)).visit;
  assert.equal(opened.vitals[0].systolic, 120);
  assert.equal(opened.consultation, null);
  assert.deepEqual(opened.history, []);

  const draft = await doctor.me.put(`${path}/consultation`, { ...NOTES, diagnosis: '', medicines: MEDICINES });
  assert.equal(draft.visit.consultation.version, 1);
  assert.equal(draft.visit.appointment.status, 'CHECKED_IN');
  assert.equal((await doctor.me.put(`${path}/consultation`, { ...NOTES, diagnosis: ' ', version: 1, finish: true })).status, 400);

  const done = await doctor.me.put(`${path}/consultation`, { ...NOTES, medicines: MEDICINES, followUpOn: day(7), version: 1, finish: true });
  assert.equal(done.visit.appointment.status, 'COMPLETED');
  assert.equal(done.visit.consultation.advice, 'Rest\nDrink water');
  assert.deepEqual(done.visit.consultation.medicines.map((item) => item.name), ['Paracetamol 500 mg', 'ORS']);
  assert.equal(done.visit.consultation.medicines[1].dose, null);

  assert.equal((await doctor.me.put(`${path}/consultation`, { ...NOTES, version: 2 })).code, 'VISIT_FINISHED');
  assert.equal((await nurse.post(`${path}/vitals`, { pulse: 80 })).code, 'VISIT_FINISHED');
  const noted = await doctor.me.post(`${path}/consultation/notes`, { text: 'Called: feeling better' });
  assert.equal(noted.visit.consultation.notes[0].text, 'Called: feeling better');
  assert.equal(noted.visit.consultation.diagnosis, 'Viral fever');

  // The front desk learns when to book the next visit, and nothing else.
  const { appointment } = await desk.get(path);
  assert.equal(appointment.followUpOn, day(7));
  assert.ok(!JSON.stringify(appointment).includes('Viral'));
});

test('finished records cannot be altered, even directly in the database', async () => {
  const { nurse, doctor, arrive } = await newWard();
  const { id, path } = await arrive();
  await nurse.post(`${path}/vitals`, { pulse: 72 });
  await doctor.me.put(`${path}/consultation`, { ...NOTES, medicines: MEDICINES, finish: true });
  await doctor.me.post(`${path}/consultation/notes`, { text: 'More' });
  const { id: consultationId } = await prisma.consultation.findUnique({ where: { appointmentId: id } });

  const refused = /cannot be changed/;
  await assert.rejects(prisma.consultation.update({ where: { id: consultationId }, data: { diagnosis: 'x' } }), refused);
  await assert.rejects(prisma.consultation.delete({ where: { id: consultationId } }), refused);
  await assert.rejects(prisma.prescribedMedicine.updateMany({ where: { consultationId }, data: { dose: '9' } }), refused);
  await assert.rejects(prisma.prescribedMedicine.deleteMany({ where: { consultationId } }), refused);
  await assert.rejects(prisma.prescribedMedicine.create({ data: { consultationId, position: 9, name: 'x' } }), refused);
  await assert.rejects(prisma.vitalSigns.updateMany({ where: { appointmentId: id }, data: { pulse: 1 } }), refused);
  await assert.rejects(prisma.consultationNote.deleteMany({ where: { consultationId } }), refused);
});

test('privacy: each person sees only what their work needs', async () => {
  const { admin, desk, nurse, doctor, arrive, patient } = await newWard();
  const { visit, path } = await arrive();
  await doctor.me.put(`${path}/consultation`, { ...NOTES, finish: true });

  for (const who of [admin, desk]) {
    assert.equal((await who.get(visit)).status, 403);
    assert.equal((await who.post(`${path}/allergies`, { none: true })).status, 403);
  }
  const seenByNurse = await nurse.get(visit);
  assert.equal(seenByNurse.status, 200);
  assert.ok(!('consultation' in seenByNurse.visit) && !('history' in seenByNurse.visit));
  assert.ok(!JSON.stringify(seenByNurse).includes('Viral'));
  assert.equal((await nurse.put(`${path}/consultation`, NOTES)).status, 403);

  // Another doctor sees it only once the patient comes to them, then as history.
  const other = await newDoctor(admin);
  assert.equal((await other.me.get(visit)).status, 404);
  assert.equal((await other.me.put(`${path}/consultation`, NOTES)).status, 404);
  const next = await arrive(other.id);
  const { history, historyTotal } = (await other.me.get(next.visit)).visit;
  assert.equal(historyTotal, 1);
  assert.equal(history[0].diagnosis, 'Viral fever');
  assert.equal((await other.me.post(`${path}/consultation/notes`, { text: 'x' })).status, 404);

  // A booking that is cancelled opens no records.
  await desk.post(`${next.path}/cancel`);
  assert.equal((await other.me.get(next.visit)).code, 'NO_VISIT');

  const elsewhere = await newWard();
  assert.equal((await elsewhere.nurse.get(visit)).status, 404);
  assert.equal((await elsewhere.doctor.me.get(visit)).status, 404);
  const theirs = await elsewhere.arrive();
  assert.deepEqual((await elsewhere.doctor.me.get(theirs.visit)).visit.history, []);
  assert.ok(patient.id);
});

test('drafts stay out of the history other doctors read', async () => {
  const { admin, doctor, arrive } = await newWard();
  const first = await arrive();
  await doctor.me.put(`${first.path}/consultation`, NOTES);
  const other = await newDoctor(admin);
  const second = await arrive(other.id);
  assert.equal((await other.me.get(second.visit)).visit.historyTotal, 0);
});

test('allergies: not asked, none, and known are three different things', async () => {
  const { nurse, doctor, arrive } = await newWard();
  const { visit, path } = await arrive();
  assert.equal((await nurse.get(visit)).visit.allergiesChecked, false);
  assert.equal((await nurse.post(`${path}/allergies`, { none: true })).visit.allergiesChecked, true);

  const added = await nurse.post(`${path}/allergies`, { substance: 'Penicillin', reaction: 'Rash' });
  assert.deepEqual(added.visit.allergies.map((item) => item.substance), ['Penicillin']);
  assert.equal((await doctor.me.post(`${path}/allergies`, { substance: 'penicillin' })).status, 409);
  assert.equal((await nurse.post(`${path}/allergies`, { none: true })).code, 'HAS_ALLERGIES');
  assert.equal((await nurse.post(`${path}/allergies`, { substance: ' ' })).status, 400);

  // It follows the patient to the next visit. Removing it keeps the record, and asks again.
  const next = await arrive();
  assert.equal((await doctor.me.get(next.visit)).visit.allergies.length, 1);
  const removed = await doctor.me.delete(`${next.path}/allergies/${added.visit.allergies[0].id}`);
  assert.deepEqual([removed.visit.allergies.length, removed.visit.allergiesChecked], [0, false]);
  assert.equal(await prisma.allergy.count({ where: { id: added.visit.allergies[0].id, removedById: { not: null } } }), 1);
  assert.equal((await doctor.me.delete(`${next.path}/allergies/${added.visit.allergies[0].id}`)).status, 404);
});

test('readings: slips of the finger are refused, and a correction keeps the first reading', async () => {
  const { nurse, arrive } = await newWard();
  const { path } = await arrive();
  const take = (body) => nurse.post(`${path}/vitals`, body);
  for (const bad of [{}, { pulse: 800 }, { pulse: 'fast' }, { systolic: 120 }, { systolic: 80, diastolic: 120 }, { temperature: 37 }, { oxygen: 101 }, { weight: 0 }, { pulse: 72.5 }]) {
    assert.equal((await take(bad)).status, 400, JSON.stringify(bad));
  }
  await take({ weight: 16 });
  const { vitals } = (await take({ weight: 61 })).visit;
  assert.deepEqual(vitals.map((reading) => reading.weight), [61, 16]);
});

test('an old window cannot overwrite newer notes, and saving twice at once keeps one', async () => {
  const { doctor, arrive } = await newWard();
  const { path } = await arrive();
  const save = (body) => doctor.me.put(`${path}/consultation`, body);
  assert.deepEqual(statuses(await Promise.all([save({ ...NOTES, version: 0 }), save({ ...NOTES, version: 0 })])), [200, 409]);
  assert.equal((await save({ ...NOTES, complaint: 'Newer', version: 1 })).visit.consultation.version, 2);
  const old = await save({ ...NOTES, complaint: 'From the old window', version: 1 });
  assert.equal(old.code, 'CHANGED_ELSEWHERE');
  assert.equal((await doctor.me.get(`${path}/visit`)).visit.consultation.complaint, 'Newer');
});

test('a save whose reply got lost can be sent again from the same window', async () => {
  const { doctor, arrive } = await newWard();
  const { path } = await arrive();
  const save = (body) => doctor.me.put(`${path}/consultation`, { ...NOTES, medicines: MEDICINES, editor: 'window-a', ...body });
  await save({ version: 0 }); // the reply to this one never arrives, so the window still thinks version 0
  const again = await save({ version: 0, complaint: 'Typed a little more' });
  assert.equal(again.status, 200);
  assert.equal(again.visit.consultation.version, 2);
  assert.equal((await save({ version: 0, editor: 'window-b' })).code, 'CHANGED_ELSEWHERE');

  assert.equal((await save({ version: 2, finish: true })).status, 200);
  assert.equal((await save({ version: 2, finish: true })).status, 200); // same again: it had worked
  assert.equal((await save({ version: 2, finish: true, advice: 'Changed since' })).code, 'VISIT_FINISHED');
  assert.equal((await save({ version: 3 })).code, 'VISIT_FINISHED');
});

test('once the doctor has begun, the desk cannot cancel or complete the visit', async () => {
  const { desk, doctor, arrive } = await newWard();
  const { path, visit } = await arrive();
  // At the same moment: either the desk cancels or the doctor starts, never both.
  for (let i = 0; i < 6; i++) {
    const round = await arrive();
    const [cancel, start] = await Promise.all([desk.post(`${round.path}/cancel`), doctor.me.put(`${round.path}/consultation`, NOTES)]);
    assert.ok((cancel.status === 200) !== (start.status === 200), `cancel ${cancel.status}, start ${start.status}`);
  }
  await doctor.me.put(`${path}/consultation`, NOTES);
  assert.equal((await desk.post(`${path}/cancel`)).code, 'VISIT_STARTED');
  assert.equal((await desk.post(`${path}/complete`)).code, 'VISIT_STARTED');
  assert.equal((await desk.get(path)).appointment.visitStarted, true);

  // Completed by the desk without notes: the doctor can still write them up.
  const paper = await arrive();
  assert.equal((await desk.post(`${paper.path}/complete`)).status, 200);
  assert.equal((await doctor.me.put(`${paper.path}/consultation`, { ...NOTES, finish: true })).status, 200);
  assert.equal((await doctor.me.get(visit)).status, 200);
});

test('nothing is written about a patient who has not arrived, and bad input is named', async () => {
  const { desk, doctor, nurse, patient, arrive } = await newWard();
  const { slots } = await desk.get(`/hospital/doctors/${doctor.id}/slots?day=${day(1)}`);
  const { appointment } = await desk.post('/hospital/appointments', { patientId: patient.id, doctorId: doctor.id, startsAt: slots[0].startsAt });
  const booked = `/hospital/appointments/${appointment.id}`;
  assert.equal((await doctor.me.get(`${booked}/visit`)).status, 200);
  assert.equal((await doctor.me.put(`${booked}/consultation`, NOTES)).code, 'NOT_CHECKED_IN');
  assert.equal((await nurse.post(`${booked}/vitals`, { pulse: 70 })).code, 'NOT_CHECKED_IN');

  const { path } = await arrive();
  const save = (body) => doctor.me.put(`${path}/consultation`, body);
  assert.equal((await save({ followUpOn: day(-1) })).status, 400);
  assert.equal((await save({ medicines: [{ dose: '1' }] })).message, 'The name of medicine 1 is required');
  assert.equal((await save({ medicines: [null] })).status, 400);
  assert.equal((await save({ medicines: 'lots' })).status, 400);
  assert.equal((await save({ complaint: 'x'.repeat(5001) })).status, 400);
  assert.equal((await doctor.me.post(`${path}/consultation/notes`, { text: 'early' })).code, 'NOT_FINISHED');
});
