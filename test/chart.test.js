import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** The sections of a patient's page: what is written there lands in the right place, counts once, and reaches only who may see it. */

let keys = 0;
const key = () => `chart-${++keys}`;
const dayFrom = (days) => localDay(new Date(Date.now() + days * 24 * 60 * 60 * 1000));

let admin;
let hospitalId;
let desk;
let nurse;
let doctor;
let colleague;
let pharmacist;
let labWorker;
let wardId;
let beds;

before(async () => {
  await startApp();
  ({ admin, hospitalId } = await newHospital());
  desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  nurse = (await newStaff(admin, 'NURSE', 'Nurse Own')).me;
  pharmacist = (await newStaff(admin, 'PHARMACIST')).me;
  labWorker = (await newStaff(admin, 'LAB_TECHNICIAN')).me;
  doctor = await newDoctor(admin, { name: 'Dr Own' });
  colleague = await newDoctor(admin, { name: 'Dr Other' });
  const { wards } = await admin.post('/hospital/wards', { name: 'Ward C', dailyPrice: 0, bedCount: 6 });
  wardId = wards[0].id;
  beds = wards[0].beds.map((bed) => bed.id);
});
after(stopApp);

async function seen(values) {
  const patient = await newPatient(desk, { dateOfBirth: '1980-05-01', ...values });
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  return { patient, path: `/hospital/records/${patient.id}`, appointment };
}
const admit = async (patientId) => (await desk.post('/hospital/admissions', { patientId, doctorId: doctor.id, bedId: beds.shift() })).admission.id;
const finishVisit = (appointmentId, medicines) =>
  doctor.me.put(`/hospital/appointments/${appointmentId}/consultation`, { complaint: 'Cough', diagnosis: 'Secret bronchitis', medicines, finish: true, version: 0, editor: key() });

test('readings belong to the visit, the stay or neither, and corrected ones stop counting everywhere', async () => {
  const { patient, path, appointment } = await seen();
  await nurse.post(`${path}/readings`, { pulse: 80, weight: 60, height: 165 });
  assert.equal((await nurse.get(`/hospital/appointments/${appointment.id}/visit`)).visit.vitals[0].height, 165, 'taken during the visit');

  const wrong = (await nurse.post(`${path}/readings`, { pulse: 180, weight: 600 / 2 })).section.rows[0];
  assert.equal((await nurse.post(`${path}/readings/${wrong.id}/correct`, { pulse: 81, weight: 61 })).status, 400, 'says what was wrong');
  const { rows, total } = (await nurse.post(`${path}/readings/${wrong.id}/correct`, { pulse: 81, weight: 61, reason: 'Typed wrong' })).section;
  assert.equal(total, 2);
  assert.deepEqual([rows[0].pulse, rows[0].replaced.pulse, rows[0].correctReason], [81, 180, 'Typed wrong']);
  assert.equal(rows[0].createdAt, wrong.createdAt, 'taken when the wrong ones were');
  assert.equal((await nurse.post(`${path}/readings/${wrong.id}/correct`, { pulse: 82, reason: 'x' })).code, 'CORRECTED');
  await assert.rejects(prisma.vitalSigns.update({ where: { id: wrong.id }, data: { pulse: 1 } }), /cannot be changed/);
  const onVisit = (await doctor.me.get(`/hospital/appointments/${appointment.id}/visit`)).visit.vitals;
  assert.deepEqual(onVisit.map((row) => row.pulse), [81, 80]);

  // Putting an old one right doesn't make it the latest.
  const oldest = rows.at(-1);
  const after = (await nurse.post(`${path}/readings/${oldest.id}/correct`, { pulse: 79, reason: 'Misread' })).section.rows;
  assert.deepEqual(after.map((row) => row.pulse), [81, 79]);

  const stay = await admit(patient.id);
  await nurse.put(`/hospital/admissions/${stay}/chart/readings`, { hours: 4 });
  const { now } = (await nurse.get(path)).record;
  assert.equal(now.stay.id, stay);
  assert.ok(now.stay.nextReadingAt);
  await nurse.post(`${path}/readings`, { pulse: 90 });
  assert.equal((await nurse.get(`/hospital/admissions/${stay}`)).admission.care.vitals[0].pulse, 90, 'and on the ward');
  assert.ok(new Date((await nurse.get(path)).record.now.stay.nextReadingAt) > new Date(now.stay.nextReadingAt));

  assert.equal((await desk.get(`${path}/readings`)).status, 403);
  assert.equal((await desk.get(path)).record.now.stay.readingsEvery, undefined, 'the desk sees the bed only');
  const { patient: other } = await seen();
  assert.equal((await nurse.post(`/hospital/records/${other.id}/readings/${oldest.id}/correct`, { pulse: 1, reason: 'x' })).status, 400);
  assert.equal((await nurse.post(`/hospital/records/${other.id}/readings/${rows[0].id}/correct`, { pulse: 70, reason: 'x' })).status, 404, 'another patient’s');
});

test('a care plan is started once, reviewed, held, followed again and ended', async () => {
  const { patient, path } = await seen();
  const plan = { problem: 'Pressure sore risk', goal: 'Skin stays whole', actions: 'Turn every 2 hours', reviewOn: dayFrom(2), requestKey: key() };
  await nurse.post(`${path}/care-plans`, plan);
  const { rows: [started, ...more] } = (await nurse.post(`${path}/care-plans`, plan)).section;
  assert.equal(more.length, 0, 'the same plan sent twice');
  assert.equal(started.reviewOn, dayFrom(2));

  const entry = (body) => nurse.post(`${path}/care-plans/${started.id}/entries`, body);
  assert.equal((await entry({ kind: 'REVIEW' })).status, 400);
  assert.equal((await entry({ kind: 'REVIEW', progress: 'BETTER', text: 'No redness', nextReviewOn: dayFrom(7) })).section.rows[0].reviewOn, dayFrom(7));
  assert.equal((await entry({ kind: 'RESUME' })).code, 'NOT_ON_HOLD');
  assert.ok((await entry({ kind: 'HOLD', text: 'In theatre' })).section.rows[0].heldSince);
  assert.equal((await entry({ kind: 'HOLD', text: 'Again' })).code, 'ON_HOLD');
  const resumed = (await entry({ kind: 'RESUME' })).section.rows[0];
  assert.equal(resumed.heldSince, null);
  assert.equal(resumed.reviewOn, dayFrom(7), 'holding it changes nothing about the review');
  const ended = (await nurse.post(`${path}/care-plans/${started.id}/end`, { outcome: 'Skin whole' })).section.rows[0];
  assert.equal(ended.reviewOn, null);
  assert.equal((await entry({ kind: 'REVIEW', text: 'x' })).code, 'PLAN_ENDED');
  await assert.rejects(prisma.carePlanEntry.deleteMany({ where: { carePlanId: started.id } }), /cannot be changed/);

  // During a stay it is on the ward chart too, whichever side it was started from.
  const stay = await admit(patient.id);
  await nurse.post(`${path}/care-plans`, { problem: 'Pain', actions: 'Ask every shift', requestKey: key() });
  const { chart } = await nurse.post(`/hospital/admissions/${stay}/chart/plans`, { problem: 'Falls', actions: 'Rails up', requestKey: key() });
  assert.deepEqual(chart.plans.map((row) => row.problem), ['Falls', 'Pain']);
  assert.equal((await nurse.get(`${path}/care-plans`)).section.rows.length, 3);
});

test('nurses read what nurses wrote, doctors read it all, and notes only grow', async () => {
  const { path, appointment } = await seen();
  await finishVisit(appointment.id, []);
  const call = { kind: 'PHONE', text: 'Secret call about results', requestKey: key() };
  await doctor.me.post(`${path}/notes`, call);
  const { notes: [note, ...more] } = (await doctor.me.post(`${path}/notes`, call)).section;
  assert.equal(more.length, 0);
  await doctor.me.post(`${path}/notes`, { text: 'Called back', addsToId: note.id, requestKey: key() });
  await nurse.post(`${path}/notes`, { kind: 'FAMILY', text: 'Daughter visits at 5', requestKey: key() });
  assert.equal((await nurse.post(`${path}/notes`, { text: 'x', addsToId: note.id, requestKey: key() })).status, 404);

  const forNurse = (await nurse.get(`${path}/notes`)).section;
  assert.deepEqual(forNurse.notes.map((row) => row.text), ['Daughter visits at 5']);
  assert.ok(!JSON.stringify(forNurse).includes('Secret'));
  const forDoctor = (await doctor.me.get(`${path}/notes`)).section;
  assert.equal(forDoctor.notes.length, 2);
  assert.equal(forDoctor.notes[1].additions[0].text, 'Called back');
  assert.equal(forDoctor.consultations[0].diagnosis, 'Secret bronchitis');
  await assert.rejects(prisma.patientNote.update({ where: { id: note.id }, data: { text: 'y' } }), /cannot be changed/);
});

test('a stopped medicine is not given out any more', async () => {
  const { path, appointment } = await seen();
  await finishVisit(appointment.id, [{ name: 'Amoxicillin 500 mg', frequency: '3 times a day', duration: '5 days', quantity: 15 }, { name: 'Paracetamol 500 mg', frequency: 'when needed', quantity: 10 }]);
  const prescription = (await doctor.me.get(`${path}/medicines`)).section.rows[0];
  assert.deepEqual(prescription.medicines.map((medicine) => medicine.isTaken), [true, true]);
  assert.equal((await nurse.get(`${path}/medicines`)).section.rows[0].diagnosis, undefined, 'nurses see what, not why');
  assert.equal((await nurse.post(`${path}/medicines/${prescription.medicines[0].id}/stop`, { reason: 'x' })).status, 403);
  const stop = () => doctor.me.post(`${path}/medicines/${prescription.medicines[0].id}/stop`, { reason: 'Rash' });
  const [stopped] = (await stop()).section.rows[0].medicines;
  assert.deepEqual([stopped.stop.reason, stopped.isTaken], ['Rash', false]);
  assert.equal((await stop()).code, 'STOPPED');

  const { prescription: atPharmacy } = await pharmacist.get(`/hospital/pharmacy/prescriptions/${prescription.id}`);
  assert.deepEqual(atPharmacy.lines.map((line) => line.remaining), [0, 10]);
  const { medicine } = await admin.post('/hospital/pharmacy/medicines', { name: 'Amoxicillin', strength: '500 mg', form: 'CAPSULE', saleRule: 'PRESCRIPTION', price: 10 });
  await admin.post('/hospital/pharmacy/stock/receive', { medicineId: medicine.id, batchNo: 'C1', expiresOn: dayFrom(400), quantity: 50, unitCost: 1, requestKey: key() });
  const give = (prescribedId) => pharmacist.post('/hospital/pharmacy/dispense', {
    consultationId: prescription.id, lines: [{ medicineId: medicine.id, quantity: 1, prescribedId }], allergiesAsked: true, payment: { method: 'CASH', requestKey: key(), expectedTotal: 10 },
  });
  assert.equal((await give(prescription.medicines[0].id)).code, 'STOPPED');

  await doctor.me.post(`${path}/medicines/${prescription.medicines[1].id}/stop`, { reason: 'Not needed' });
  const queue = await pharmacist.get('/hospital/pharmacy/prescriptions');
  assert.equal(queue.rows.find((row) => row.id === prescription.id).status, 'DONE', 'nothing is left to give');
});

test('tests ordered on the page go to the visit, the stay, or the front desk, which is not told which', async () => {
  const { test: crp } = await admin.post('/hospital/lab/tests', { name: 'Secret CRP', sample: 'BLOOD', price: 400, parts: [{ name: 'CRP', unit: 'mg/L', womenHigh: 5 }] });
  const { test: hb } = await admin.post('/hospital/lab/tests', { name: 'Haemoglobin', sample: 'BLOOD', price: 100, parts: [{ name: 'Hb', unit: 'g/dL', womenLow: 12, womenHigh: 15 }] });
  const { patient, path, appointment } = await seen();
  const [during] = (await doctor.me.post(`${path}/lab-orders`, { testIds: [hb.id] })).section.rows;
  assert.equal(during.appointmentId, appointment.id);
  assert.ok(during.isMine);
  await doctor.me.post(`${path}/lab-orders/${during.id}/cancel`, { reason: 'Not now' });
  await finishVisit(appointment.id, []);

  // In between: paid at the front desk first.
  const [between] = (await doctor.me.post(`${path}/lab-orders`, { testIds: [crp.id] })).section.rows;
  assert.deepEqual([between.appointmentId, between.admissionId, between.status], [null, null, 'UNPAID']);
  const { section: owed } = await desk.get(`${path}/bills`);
  assert.deepEqual(owed.due.map((row) => [row.kind, row.count, row.amount]), [['LAB', 1, 400]]);
  const { bill } = await desk.post(`/hospital/lab/orders/${between.id}/pay`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: 400 } });
  assert.equal(bill.lines[0].description, 'Lab test', 'the desk is not told what a doctor ordered');
  const { section: paid } = await desk.get(`${path}/bills`);
  assert.equal(paid.rows[0].billNo, bill.billNo);
  assert.equal(paid.due.length, 0);
  assert.ok(!JSON.stringify(paid).includes('Secret'));

  // The doctor is told, and led to this page.
  await labWorker.post(`/hospital/lab/orders/${between.id}/samples`, {});
  await labWorker.put(`/hospital/lab/orders/${between.id}/results`, { tests: [{ id: between.tests[0].id, values: { 1: '12' } }], controlReason: 'Control done by hand' });
  const { rows: [notice] } = await doctor.me.get('/hospital/notifications');
  assert.deepEqual([notice.page, notice.targetId], ['PATIENT_LAB', patient.id]);
  const [done] = (await doctor.me.get(`${path}/lab-orders`)).section.rows;
  assert.equal(done.tests[0].report.results[0].flag, 'HIGH');

  const stay = await admit(patient.id);
  const { section } = await doctor.me.post(`${path}/lab-orders`, { testIds: [hb.id] });
  assert.deepEqual([section.rows[0].admissionId, section.rows[0].status], [stay, 'WAITING'], 'on the account of the stay');
  assert.equal((await nurse.get(`${path}/lab-orders`)).status, 403);
  assert.equal((await colleague.me.post(`${path}/lab-orders/${section.rows[0].id}/cancel`, {})).status, 404, 'only who ordered them');
  const { patient: other } = await seen();
  assert.equal((await doctor.me.post(`/hospital/records/${other.id}/lab-orders/${section.rows[0].id}/cancel`, {})).status, 404, 'another patient’s');
});

test('the timeline shows everyone only their part, and says what it leaves out', async () => {
  const { patient, path, appointment } = await seen();
  await nurse.post(`${path}/readings`, { pulse: 70 });
  await nurse.post(`${path}/vaccinations`, { vaccine: 'Tetanus', givenOn: '2020-01-01', givenHere: false });
  await doctor.me.post(`${path}/problems`, { name: 'Secret asthma' });
  await finishVisit(appointment.id, [{ name: 'Salbutamol' }]);
  const stay = await admit(patient.id);

  const forDoctor = (await doctor.me.get(`${path}/timeline`)).section;
  assert.deepEqual(forDoctor.entries.map((entry) => entry.kind).sort(), ['CONSULTATION', 'PRESCRIPTION', 'PROBLEM', 'READINGS', 'STAY', 'VACCINATION', 'VISIT']);
  assert.equal(forDoctor.entries.at(-1).kind, 'VACCINATION', 'newest first');
  assert.deepEqual(forDoctor.entries.find((entry) => entry.kind === 'STAY').target, { page: 'STAY', id: stay });
  assert.deepEqual(forDoctor.hidden, ['BILL', 'DEPOSIT']);
  assert.deepEqual(forDoctor.cut, []);

  const forNurse = (await nurse.get(`${path}/timeline`)).section;
  assert.ok(!JSON.stringify(forNurse).includes('Secret'));
  assert.ok(forNurse.hidden.includes('CONSULTATION'));
  const forDesk = (await desk.get(`${path}/timeline`)).section;
  assert.deepEqual([...new Set(forDesk.entries.map((entry) => entry.kind))].sort(), ['STAY', 'VISIT']);

  const then = (await doctor.me.get(`${path}/timeline?from=2020-01-01&to=2020-01-01`)).section.entries;
  assert.deepEqual(then.map((entry) => [entry.kind, entry.hasNoTime]), [['VACCINATION', true]]);
  await prisma.vitalSigns.createMany({ data: Array.from({ length: 100 }, (_, i) => ({ hospitalId, patientId: patient.id, pulse: 60 + i, recordedById: doctor.id })) });
  assert.deepEqual((await doctor.me.get(`${path}/timeline`)).section.cut, ['READINGS']);
  assert.equal((await colleague.me.get(`/hospital/records/${(await seen()).patient.id}/timeline`)).status, 404);
});

test('one ID card is one patient, and only the desk sees the number', async () => {
  const { patient, path } = await seen({ name: 'Gita Rana', nationalId: '12-34', bloodGroup: 'O+', email: 'Gita@Mail.test' });
  assert.deepEqual([patient.nationalId, patient.bloodGroup, patient.email], ['12-34', 'O+', 'gita@mail.test']);
  const again = await desk.post('/hospital/patients', { name: 'Geeta', gender: 'FEMALE', nationalId: '12-34' });
  assert.deepEqual([again.code, again.patient.id], ['PATIENT_EXISTS', patient.id]);
  assert.equal((await desk.post('/hospital/patients', { name: 'X', gender: 'MALE', bloodGroup: 'C+' })).status, 400);
  assert.equal((await desk.put(`/hospital/patients/${patient.id}`, { ...patient, name: 'Gita R' })).status, 200, 'their own card');
  assert.equal((await desk.get(path)).record.patient.nationalId, '12-34');
  const forNurse = (await nurse.get(path)).record.patient;
  assert.deepEqual([forNurse.bloodGroup, forNurse.nationalId], ['O+', undefined]);
});

test('stays and opened sections', async () => {
  const { patient, path } = await seen();
  const stay = await admit(patient.id);
  const forDesk = (await desk.get(`${path}/stays`)).section;
  assert.deepEqual([forDesk.rows[0].id, forDesk.rows[0].bed.wardName, forDesk.rows[0].total], [stay, 'Ward C', 0]);
  const forDoctor = (await doctor.me.get(`${path}/stays`)).section;
  assert.equal(forDoctor.rows[0].total, undefined, 'money is for the desk');
  assert.deepEqual(forDoctor.operations, []);
  await doctor.me.get(`${path}/readings`);
  await doctor.me.get(`${path}/notes`);
  assert.equal(await prisma.auditEntry.count({ where: { userId: doctor.id, patientId: patient.id, kind: 'OPENED' } }), 1, 'one page, one opening');
  assert.ok(wardId);
});
