import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

let keys = 0;
const key = () => `emergency-${++keys}`;
const pay = (expectedTotal, more) => ({ payment: { method: 'CASH', requestKey: key(), expectedTotal, ...more } });
const E = '/hospital/emergency';

let admin, hospitalId, desk, nurse, lab, radiology, rai, thapa, blood, chest, service, bed;

before(async () => {
  await startApp();
  ({ admin, hospitalId } = await newHospital());
  desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  nurse = (await newStaff(admin, 'NURSE')).me;
  lab = (await newStaff(admin, 'LAB_TECHNICIAN')).me;
  radiology = (await newStaff(admin, 'RADIOGRAPHER')).me;
  rai = await newDoctor(admin, { name: 'Dr Rai', consultationFee: 500 });
  thapa = await newDoctor(admin, { name: 'Dr Thapa', consultationFee: 700 });
  blood = (await admin.post('/hospital/lab/tests', { name: 'Blood count', sample: 'BLOOD', price: 200, parts: [{ name: 'Haemoglobin', unit: 'g/dL' }] })).test;
  chest = (await admin.post('/hospital/imaging/studies', { name: 'Chest X-ray', kind: 'XRAY', price: 300 })).study;
  service = (await admin.post('/hospital/services', { name: 'Dressing', price: 50 })).service;
  bed = (await admin.post('/hospital/wards', { name: 'General', dailyPrice: 100, bedCount: 5 })).wards[0].beds[0];
});
after(stopApp);

const ok = (answer, status = 200) => {
  assert.equal(answer.status, status, answer.message);
  return answer;
};
const arrive = async (values, who = desk) => ok(await who.post(E, { cameBy: 'WALKED', complaint: 'Fell from a tree', requestKey: key(), ...values }), 201).visit;
const triage = async (id, priority, values, who = nurse) => ok(await who.post(`${E}/${id}/triage`, { priority, requestKey: key(), ...values }), 201).visit;
const take = async (id, doctor = rai, fromDoctorId = null) => ok(await doctor.me.post(`${E}/${id}/take`, { fromDoctorId })).visit;
const visitOf = ({ appointmentId }) => `/hospital/appointments/${appointmentId}`;
const finish = async (visit, doctor = rai, more = {}) => ok(await doctor.me.put(`${visitOf(visit)}/consultation`, { diagnosis: 'Broken wrist', finish: true, ...more }));
const board = async (who = nurse) => ok(await who.get(E));

test('until the hospital sets targets nobody is overdue, and the targets are its own', async () => {
  const start = ok(await admin.get(`${E}/setup`)).setup;
  assert.deepEqual(start, { minutes: { 1: null, 2: null, 3: null, 4: null, 5: null }, fee: null, places: [] });
  const patient = await newPatient(desk);
  const { id } = await arrive({ patientId: patient.id, arrivedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() });
  await triage(id, 3);
  assert.equal((await board()).visits.find((visit) => visit.id === id).dueAt, null);

  assert.equal((await nurse.put(`${E}/setup`, {})).status, 403);
  assert.equal((await admin.put(`${E}/setup`, { minutes: { 1: 20, 2: 10 } })).status, 400, 'more urgent waits no longer');
  assert.equal((await admin.put(`${E}/setup`, { minutes: { 2: 1.5 } })).status, 400);
  const { setup } = ok(await admin.put(`${E}/setup`, { minutes: { 1: 0, 3: 30 }, places: ['Bed 1', ' Bed 1 ', '', 'Corridor'] }));
  assert.deepEqual(setup, { minutes: { 1: 0, 2: null, 3: 30, 4: null, 5: null }, fee: null, places: ['Bed 1', 'Corridor'] });
  const late = (await board()).visits.find((visit) => visit.id === id);
  assert.equal(new Date(late.dueAt) - new Date(late.arrivedAt), 30 * 60 * 1000);
  assert.ok(new Date(late.dueAt) < new Date(), 'overdue');
  await take(id);
  assert.equal((await board()).visits.find((visit) => visit.id === id).dueAt, null, 'a doctor is there');
  await admin.put(`${E}/setup`, {});
});

test('an arrival: known, new or unknown, once however often it is sent', async () => {
  const known = await newPatient(desk, { name: 'Sita Karki' });
  const requestKey = key();
  const first = await arrive({ patientId: known.id, requestKey, isPoliceCase: true, policeNo: 'KTM-12', cameBy: 'POLICE', broughtBy: 'Traffic police' });
  assert.equal((await arrive({ patientId: known.id, requestKey })).id, first.id);
  assert.equal(first.policeNo, 'KTM-12');
  const twice = await desk.post(E, { patientId: known.id, cameBy: 'WALKED', complaint: 'x', requestKey: key() });
  assert.equal(twice.code, 'ALREADY_HERE');
  assert.equal(twice.emergencyId, first.id);

  const fresh = await arrive({ patient: { name: 'Hari Lama', gender: 'MALE', phone: '9841555555' } }, nurse);
  assert.equal(fresh.patient.name, 'Hari Lama');
  assert.equal(fresh.emergencyNo, first.emergencyNo + 1);
  const again = await nurse.post(E, { patient: { name: 'Hari Lama', gender: 'MALE', phone: '9841555555' }, cameBy: 'WALKED', complaint: 'x', requestKey: key() });
  assert.equal(again.code, 'PATIENT_EXISTS');

  const unknownKey = key();
  const unknown = await arrive({ unknown: { gender: 'MALE', roughAge: 40 }, requestKey: unknownKey });
  assert.equal(unknown.patient.name, 'Unknown man, about 40');
  assert.equal(unknown.patient.isUnknown, true);
  assert.equal(unknown.patient.dateOfBirth, null, 'no birthday is made up');
  assert.equal((await arrive({ unknown: { gender: 'MALE', roughAge: 40 }, requestKey: unknownKey })).patient.id, unknown.patient.id, 'one patient, not two');
  assert.equal((await arrive({ unknown: { gender: 'FEMALE', roughAge: 6 } })).patient.name, 'Unknown girl, about 6');
  assert.equal((await arrive({ unknown: { gender: 'OTHER' } })).patient.name, 'Unknown person');

  for (const wrong of [{ patientId: known.id, complaint: '' }, { patientId: known.id, cameBy: 'FLEW' }, {}, { unknown: { gender: 'MALE', roughAge: 200 } }, { patientId: known.id, arrivedAt: new Date(Date.now() + 3600_000).toISOString() }, { patientId: known.id, arrivedAt: new Date(Date.now() - 48 * 3600_000).toISOString() }]) {
    assert.equal((await desk.post(E, { cameBy: 'WALKED', complaint: 'x', requestKey: key(), ...wrong })).status, 400, JSON.stringify(wrong));
  }
  assert.equal((await lab.post(E, { unknown: { gender: 'MALE' }, cameBy: 'WALKED', complaint: 'x', requestKey: key() })).status, 403);
});

test('two desks writing down one patient at once make one visit', async () => {
  const patient = await newPatient(desk);
  const answers = await Promise.all([1, 2, 3].map(() => desk.post(E, { patientId: patient.id, cameBy: 'WALKED', complaint: 'x', requestKey: key() })));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [201, 409, 409]);
  const sameKey = key();
  const other = await newPatient(desk);
  const double = await Promise.all([1, 2, 3].map(() => desk.post(E, { patientId: other.id, cameBy: 'WALKED', complaint: 'x', requestKey: sameKey })));
  assert.deepEqual(double.map((answer) => answer.status), [201, 201, 201]);
  assert.equal(new Set(double.map((answer) => answer.visit.id)).size, 1);
});

test('triage: readings reused, the earlier one kept, the board in order, and level 1 told to the doctors', async () => {
  await prisma.emergencyVisit.updateMany({ where: { hospitalId, endedAt: null }, data: { endedAt: new Date(), outcome: 'HOME' } });
  const [a, b, c, d] = await Promise.all([1, 2, 3, 4].map(async (n) => newPatient(desk, { name: `Board ${n}` })));
  const four = await arrive({ patientId: a.id });
  const notLooked = await arrive({ patientId: b.id });
  const two = await arrive({ patientId: c.id });
  const one = await arrive({ patientId: d.id });
  await triage(four.id, 2, { readings: { pulse: 90, systolic: 120, diastolic: 80 }, note: 'Pain in the arm' });
  const lowered = await triage(four.id, 4, { readings: { pulse: 80 }, note: 'Better' });
  assert.deepEqual(lowered.triages.map((item) => [item.priority, item.note, item.vitals.pulse]), [[4, 'Better', 80], [2, 'Pain in the arm', 90]]);
  await triage(two.id, 2);
  await triage(one.id, 1);
  assert.deepEqual((await board()).visits.map((visit) => visit.id), [one.id, notLooked.id, two.id, four.id]);
  const notices = ok(await rai.me.get('/hospital/notifications')).rows;
  assert.ok(notices.some((notice) => notice.page === 'EMERGENCY' && notice.targetId === one.id && notice.isUrgent));

  const sameKey = key();
  await triage(two.id, 3, { requestKey: sameKey });
  assert.equal((await triage(two.id, 3, { requestKey: sameKey })).triages.length, 2, 'sent twice, once written');
  assert.equal((await nurse.post(`${E}/${two.id}/triage`, { priority: 6, requestKey: key() })).status, 400);
  assert.equal((await nurse.post(`${E}/${two.id}/triage`, { priority: 2, readings: { pulse: 9000 }, requestKey: key() })).status, 400);
  assert.equal((await desk.post(`${E}/${two.id}/triage`, { priority: 2, requestKey: key() })).status, 403);
  await assert.rejects(prisma.emergencyTriage.updateMany({ where: { visitId: two.id }, data: { priority: 1 } }), /medical record/);

  // The visit the doctor opens has the readings of the triage, corrected ones too
  const visit = await take(four.id);
  const [wrong] = ok(await rai.me.get(`${visitOf(visit)}/visit`)).visit.vitals.filter((row) => row.pulse === 90);
  assert.ok(wrong, 'taken before there was a doctor');
  ok(await nurse.post(`/hospital/records/${a.id}/readings/${wrong.id}/correct`, { pulse: 95, reason: 'Misread' }), 201);
  assert.deepEqual(ok(await rai.me.get(`${visitOf(visit)}/visit`)).visit.vitals.map((row) => row.pulse).sort(), [80, 95]);
  assert.equal(ok(await nurse.get(`${E}/${four.id}`)).visit.triages[1].vitals.pulse, 95);
});

test('the front desk and the admin see arrivals and money, never the medical part', async () => {
  const patient = await newPatient(desk);
  const { id } = await arrive({ patientId: patient.id });
  await triage(id, 2, { note: 'Smells of kerosene', readings: { pulse: 133 } });
  const visit = await take(id);
  await rai.me.put(`${visitOf(visit)}/consultation`, { diagnosis: 'Poisoning', finish: true });
  await rai.me.post(`${visitOf(visit)}/lab-orders`, { testIds: [blood.id] });
  ok(await rai.me.post(`${E}/${id}/end`, { outcome: 'AGAINST_ADVICE', note: 'Fears the cost' }));
  for (const who of [desk, admin]) {
    for (const path of [E, `${E}/ended`, `${E}/${id}`, `${E}/owing`, `/hospital/records/${patient.id}/timeline`]) {
      const answer = JSON.stringify(ok(await who.get(path)));
      for (const secret of ['kerosene', '133', 'Poisoning', 'Fears', 'Blood count', '"priority"', '"triages"', '"dueAt"', '"allergies"']) assert.ok(!answer.includes(secret), `${path} shows ${secret}`);
    }
  }
  assert.equal(ok(await desk.get(`${E}/${id}`)).visit.outcome, 'AGAINST_ADVICE');
  assert.match(JSON.stringify(ok(await nurse.get(`${E}/${id}`))), /kerosene/);
  assert.equal(ok(await nurse.get(`${E}/${id}`)).visit.account, null, 'and nurses no money');
  assert.equal((await lab.get(E)).status, 403);
});

test('who may open a visit: everyone on duty while it lasts, then only the doctors who had the patient', async () => {
  const patient = await newPatient(desk);
  assert.equal((await nurse.get(`/hospital/records/${patient.id}`)).status, 404);
  const { id } = await arrive({ patientId: patient.id });
  ok(await nurse.get(`/hospital/records/${patient.id}`));
  ok(await thapa.me.get(`/hospital/records/${patient.id}`));
  const visit = await take(id);
  await finish(visit);
  ok(await rai.me.post(`${E}/${id}/end`, { outcome: 'HOME' }));
  ok(await nurse.get(`${E}/${id}`));
  await prisma.emergencyVisit.update({ where: { id }, data: { endedAt: new Date(Date.now() - 25 * 3600_000), arrivedAt: new Date(Date.now() - 26 * 3600_000) } });
  for (const who of [nurse, thapa.me]) {
    assert.equal((await who.get(`${E}/${id}`)).status, 404);
  }
  assert.equal((await thapa.me.get(`/hospital/records/${patient.id}`)).status, 404);
  ok(await rai.me.get(`${E}/${id}`));
  ok(await desk.get(`${E}/${id}`));
});

test('a doctor takes the patient: an ordinary visit without paying, no token, and one doctor at a time', async () => {
  const patient = await newPatient(desk);
  const { id } = await arrive({ patientId: patient.id });
  const both = await Promise.all([rai, thapa].map((doctor) => doctor.me.post(`${E}/${id}/take`, { fromDoctorId: null })));
  assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 409]);
  const loser = both.find((answer) => answer.status === 409);
  assert.equal(loser.code, 'TAKEN');
  const [first, second] = both[0].status === 200 ? [rai, thapa] : [thapa, rai];
  const { visit } = both.find((answer) => answer.status === 200);
  assert.equal(visit.doctor.id, first.id);
  const { visit: opened } = ok(await first.me.get(`${visitOf(visit)}/visit`));
  assert.equal(opened.appointment.tokenNo, null);
  assert.equal(opened.appointment.status, 'CHECKED_IN');
  assert.equal(opened.appointment.emergencyId, id);

  // The next shift takes over with the notes that were begun
  ok(await first.me.put(`${visitOf(visit)}/consultation`, { complaint: 'Pain' }));
  assert.equal((await second.me.get(`${visitOf(visit)}/visit`)).status, 404);
  const over = await take(id, second, first.id);
  assert.deepEqual(over.doctors.map((item) => item.doctorId), [first.id, second.id]);
  assert.equal(over.seenAt, visit.seenAt, 'seen when the first came');
  assert.equal(ok(await second.me.get(`${visitOf(visit)}/visit`)).visit.consultation.complaint, 'Pain');
  assert.equal((await first.me.post(`${E}/${id}/end`, { outcome: 'HOME' })).code, 'NOT_YOURS');
  ok(await first.me.get(`${E}/${id}`));

  // It is ended on its own page, not at the desk
  assert.equal((await desk.post(`${visitOf(visit)}/cancel`, {})).code, 'EMERGENCY_VISIT');
  assert.equal((await desk.post(`${visitOf(visit)}/complete`)).code, 'EMERGENCY_VISIT');
  assert.equal((await second.me.post(`${E}/${id}/end`, { outcome: 'HOME' })).code, 'NOT_FINISHED');
  ok(await second.me.put(`${visitOf(visit)}/consultation`, { diagnosis: 'Sprain', finish: true, version: 1 }));
  const done = ok(await second.me.post(`${E}/${id}/end`, { outcome: 'HOME' })).visit;
  assert.equal(done.outcome, 'HOME');
  assert.equal(done.place, null);
  assert.equal((await second.me.post(`${E}/${id}/end`, { outcome: 'HOME' })).code, 'ENDED');
  assert.equal((await nurse.post(`${E}/${id}/triage`, { priority: 2, requestKey: key() })).code, 'ENDED');
});

test('tests are done before they are paid, and one bill pays for all of it afterwards', async () => {
  const patient = await newPatient(desk);
  const visit = await take((await arrive({ patientId: patient.id })).id);
  const { id } = visit;
  ok(await rai.me.post(`${visitOf(visit)}/lab-orders`, { testIds: [blood.id] }), 201);
  ok(await rai.me.post(`${visitOf(visit)}/imaging-orders`, { studyIds: [chest.id] }), 201);
  const order = await prisma.labOrder.findFirst({ where: { patientId: patient.id } });
  const scan = await prisma.imagingOrder.findFirst({ where: { patientId: patient.id }, include: { studies: true } });
  assert.equal(order.status, 'WAITING');
  ok(await lab.post(`/hospital/lab/orders/${order.id}/samples`), 201);
  ok(await radiology.post(`/hospital/imaging/orders/${scan.id}/studies/${scan.studies[0].id}/pictures`), 201);

  const { account } = ok(await desk.get(`${E}/${id}`)).visit;
  assert.equal(account.total, 1000);
  assert.deepEqual(account.lines.map((line) => line.description), ['Consultation: Dr Rai', 'Lab test', 'X-ray or scan']);
  assert.ok(ok(await desk.get(`${E}/owing`)).rows.some((row) => row.id === id && row.total === 1000));
  assert.equal((await desk.post(`${E}/${id}/bill`, pay(900))).code, 'TOTAL_CHANGED');
  assert.equal((await nurse.post(`${E}/${id}/bill`, pay(1000))).status, 403);

  const body = pay(1050, { services: [{ serviceId: service.id, quantity: 1 }] });
  const paid = await Promise.all([1, 2].map(() => desk.post(`${E}/${id}/bill`, body)));
  assert.deepEqual(paid.map((answer) => answer.status), [201, 201]);
  assert.equal(paid[0].bill.id, paid[1].bill.id, 'the same payment twice is one bill');
  assert.equal(paid[0].bill.total, 1050);
  assert.equal(paid[0].visit.account.total, 0);
  assert.equal((await prisma.labOrder.findUnique({ where: { id: order.id } })).status, 'SAMPLED', 'the lab goes on as it was');
  assert.equal(ok(await lab.get(`/hospital/lab/orders/${order.id}`)).order.paidBill.id, paid[0].bill.id);
  assert.ok(!ok(await desk.get(`${E}/owing`)).rows.some((row) => row.id === id));

  // Something more is ordered: only that is owed now
  const { test: urine } = ok(await admin.post('/hospital/lab/tests', { name: `Urine ${key()}`, sample: 'URINE', price: 80, parts: [{ name: 'Look', isText: true }] }), 201);
  ok(await rai.me.post(`${visitOf(visit)}/lab-orders`, { testIds: [urine.id] }), 201);
  assert.equal(ok(await desk.get(`${E}/${id}`)).visit.account.total, 80);

  // A refund, even while the patient is still here, makes all of it owed again
  ok(await admin.post(`/hospital/bills/${paid[0].bill.id}/refund`, { method: 'CASH', reason: 'Wrong amount' }));
  const after = ok(await desk.get(`${E}/${id}`)).visit.account;
  assert.equal(after.total, 1080);
  assert.equal(after.bills[0].isRefunded, true);
  // One order can be paid on its own page as well
  ok(await desk.post(`/hospital/lab/orders/${order.id}/pay`, pay(200)), 201);
  assert.equal(ok(await desk.get(`${E}/${id}`)).visit.account.total, 880);
  assert.equal((await desk.post(`/hospital/lab/orders/${order.id}/pay`, pay(200))).code, 'NOT_PAYABLE');
});

test('outside the emergency department patients still pay first', async () => {
  const patient = await newPatient(desk);
  const unpaid = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: rai.id });
  assert.equal(unpaid.code, 'PAYMENT_REQUIRED');
  const { appointment } = ok(await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: rai.id, ...pay(500) }), 201);
  assert.equal(appointment.emergencyId, null);
  ok(await rai.me.post(`/hospital/appointments/${appointment.id}/lab-orders`, { testIds: [blood.id] }), 201);
  const order = await prisma.labOrder.findFirst({ where: { patientId: patient.id } });
  assert.equal(order.status, 'UNPAID');
  assert.equal(order.payLater, false);
  assert.equal((await lab.post(`/hospital/lab/orders/${order.id}/samples`)).code, 'PAYMENT_REQUIRED');
  // Not even while the same patient is in the emergency department with another doctor
  const visit = await take((await arrive({ patientId: patient.id })).id, thapa);
  assert.equal((await lab.post(`/hospital/lab/orders/${order.id}/samples`)).code, 'PAYMENT_REQUIRED');
  assert.equal(ok(await desk.get(`${E}/${visit.id}`)).visit.account.total, 700);
});

test('the hospital can set one fee for every emergency visit', async () => {
  ok(await admin.put(`${E}/setup`, { fee: 150 }));
  const visit = await take((await arrive({ patientId: (await newPatient(desk)).id })).id);
  ok(await admin.put(`${E}/setup`, { fee: 999 }));
  assert.equal(ok(await desk.get(`${E}/${visit.id}`)).visit.account.total, 150, 'as it was when the doctor came');
  assert.equal(ok(await desk.get(visitOf(visit))).appointment.amountDue, 150);
  ok(await admin.put(`${E}/setup`, {}));
});

test('admitted: a bed is asked for, the patient waits on the board, and the tests go on the stay', async () => {
  const patient = await newPatient(desk);
  const visit = await take((await arrive({ patientId: patient.id })).id);
  const { id } = visit;
  ok(await rai.me.post(`${visitOf(visit)}/lab-orders`, { testIds: [blood.id] }), 201);
  const ended = ok(await rai.me.post(`${E}/${id}/end`, { outcome: 'ADMITTED', bedNote: 'Near the nurses' })).visit;
  assert.equal(ended.admission.status, 'REQUESTED');
  assert.equal(ended.notesFinished, false, 'the notes can be finished later');
  assert.ok((await board()).waitingForBed.some((row) => row.id === id));
  const stay = await prisma.admission.findUnique({ where: { id: ended.admission.id } });
  assert.deepEqual([stay.urgency, stay.note, stay.appointmentId], ['EMERGENCY', 'Near the nurses', visit.appointmentId]);
  assert.equal((await desk.post(`${E}/${id}/put-on-stay`)).code, 'NOT_ADMITTED');

  ok(await desk.post(`/hospital/admissions/${stay.id}/admit`, { bedId: bed.id }));
  assert.ok(!(await board()).waitingForBed.some((row) => row.id === id));
  const moved = ok(await desk.post(`${E}/${id}/put-on-stay`)).visit;
  assert.equal(moved.account.total, 500, 'the fee of the doctor is still paid here');
  assert.equal((await prisma.admissionCharge.findMany({ where: { admissionId: stay.id } })).length, 1);
  assert.equal((await desk.post(`${E}/${id}/put-on-stay`)).code, 'NOTHING_DUE');
  await finish(visit);
});

test('left without being seen, referred, and what was written by mistake', async () => {
  const patient = await newPatient(desk);
  const { id } = await arrive({ patientId: patient.id });
  assert.equal((await desk.post(`${E}/${id}/end`, { outcome: 'HOME' })).status, 403);
  // A doctor took them on the screen, and they had gone
  await take(id);
  const gone = ok(await desk.post(`${E}/${id}/end`, { outcome: 'LEFT_UNSEEN' })).visit;
  assert.equal(gone.seenAt, null);
  assert.equal(gone.account.total, 0, 'nothing to pay');
  assert.equal((await prisma.appointment.findFirst({ where: { patientId: patient.id } })).status, 'CANCELLED');
  assert.equal((await desk.post(`${E}/${id}/take-back`, {})).status, 400);
  const back = ok(await desk.post(`${E}/${id}/take-back`, { reason: 'Was outside smoking' })).visit;
  assert.equal(back.outcome, null);
  assert.deepEqual(back.takenBack.map((item) => [item.outcome, item.undoReason]), [['LEFT_UNSEEN', 'Was outside smoking']]);

  const visit = await take(id);
  ok(await rai.me.post(`${visitOf(visit)}/lab-orders`, { testIds: [blood.id] }), 201);
  assert.equal((await desk.post(`${E}/${id}/end`, { outcome: 'LEFT_UNSEEN' })).code, 'WAS_SEEN');
  await finish(visit);
  assert.equal((await rai.me.post(`${E}/${id}/end`, { outcome: 'REFERRED' })).status, 400, 'where to?');
  ok(await rai.me.post(`${E}/${id}/end`, { outcome: 'REFERRED', note: 'Bir Hospital' }));
  assert.equal((await desk.post(`${E}/${id}/take-back`, { reason: 'x' })).status, 403);
  await arrive({ patientId: patient.id });
  assert.equal((await rai.me.post(`${E}/${id}/take-back`, { reason: 'x' })).code, 'ALREADY_HERE');
});

test('a death is written in the record first, also for somebody dead on arrival', async () => {
  const patient = await newPatient(desk);
  const { id } = await arrive({ patientId: patient.id, cameBy: 'AMBULANCE' });
  assert.equal((await rai.me.post(`${E}/${id}/end`, { outcome: 'DIED' })).code, 'NO_DEATH');
  ok(await rai.me.post(`/hospital/records/${patient.id}/death`, { diedAt: new Date().toISOString(), place: 'ON_ARRIVAL', cause: 'Unknown' }), 201);
  assert.equal((await rai.me.post(`${E}/${id}/end`, { outcome: 'LEFT_UNSEEN' })).code, 'PATIENT_DIED');
  assert.equal(ok(await rai.me.post(`${E}/${id}/end`, { outcome: 'DIED' })).visit.outcome, 'DIED');
  assert.equal((await desk.post(E, { patientId: patient.id, cameBy: 'WALKED', complaint: 'x', requestKey: key() })).code, 'PATIENT_DIED');
});

test('an unknown patient turns out to have a record: everything written is there, word for word', async () => {
  const real = await newPatient(desk, { name: 'Bishnu Gurung', phone: '9841777777' });
  ok(await desk.post(`/hospital/deposits/${real.id}`, { method: 'CASH', requestKey: key(), treatment: 100 }), 201);
  const visit = await arrive({ unknown: { gender: 'FEMALE', roughAge: 50 } });
  const { id, patient } = visit;
  await triage(id, 2, { readings: { pulse: 101 } });
  const seen = await take(id);
  ok(await rai.me.post(`${visitOf(seen)}/allergies`, { substance: 'Penicillin' }), 201);
  ok(await rai.me.post(`${visitOf(seen)}/lab-orders`, { testIds: [blood.id] }), 201);
  await finish(seen, rai, { medicines: [{ name: 'Paracetamol' }] });
  ok(await nurse.post(`/hospital/records/${patient.id}/notes`, { text: 'Speaks Gurung', requestKey: key() }), 201);
  ok(await desk.post(`/hospital/deposits/${patient.id}`, { method: 'CASH', requestKey: key(), treatment: 2000 }), 201);
  const { bill } = ok(await desk.post(`${E}/${id}/bill`, pay(700, { fromDeposit: 700 })), 201);
  const before = await prisma.vitalSigns.findFirst({ where: { patientId: patient.id } });

  // Not for anyone but the join
  await assert.rejects(prisma.vitalSigns.updateMany({ where: { id: before.id }, data: { patientId: real.id } }), /medical record/);
  await assert.rejects(prisma.bill.updateMany({ where: { id: bill.id }, data: { patientId: real.id } }), /financial record/);
  assert.equal((await desk.post(`${E}/${id}/identify`, { patientId: real.id })).status, 400, 'how do they know?');
  assert.equal((await desk.post(`${E}/${id}/identify`, { patientId: patient.id, reason: 'x' })).status, 400);

  const { visit: known } = ok(await desk.post(`${E}/${id}/identify`, { patientId: real.id, reason: 'Her son brought the citizenship card' }));
  assert.equal(known.patient.id, real.id);
  assert.equal(known.emergencyNo, visit.emergencyNo);
  const { patientId: _was, ...reading } = before;
  const { patientId: now, ...same } = await prisma.vitalSigns.findUnique({ where: { id: before.id } });
  assert.equal(now, real.id);
  assert.deepEqual(same, reading);
  const { record } = ok(await rai.me.get(`/hospital/records/${real.id}`));
  assert.match(JSON.stringify(record), /Penicillin/);
  const { entries } = ok(await rai.me.get(`/hospital/records/${real.id}/timeline`)).section;
  for (const kind of ['EMERGENCY', 'CONSULTATION', 'PRESCRIPTION', 'READINGS', 'NOTE', 'LAB', 'ALLERGY']) assert.ok(entries.some((entry) => entry.kind === kind), `no ${kind} in ${entries.map((entry) => entry.kind)}`);
  const { deposit } = ok(await desk.get(`/hospital/deposits/${real.id}`));
  assert.match(JSON.stringify(deposit), /1400/);
  assert.equal(ok(await desk.get(`/hospital/bills/${bill.id}`)).bill.patient.name, 'Bishnu Gurung');

  // The empty record says where to look, and is found nowhere
  const old = await desk.get(`/hospital/records/${patient.id}`);
  assert.deepEqual([old.status, old.code, old.patientId], [404, 'JOINED', real.id]);
  assert.equal((await desk.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity: 1 }], ...pay(50).payment })).status, 404);
  assert.ok(!ok(await desk.get(`/hospital/patients?search=${encodeURIComponent('Unknown woman')}`)).rows.some((row) => row.id === patient.id));
  const [join] = await prisma.patientJoin.findMany({ where: { fromPatientId: patient.id } });
  assert.deepEqual(join.moved.vital_signs, [before.id]);
  assert.ok(join.moved.bills.includes(bill.id) && join.moved.deposit_entries.length === 2);
  assert.equal((await desk.post(`${E}/${id}/identify`, { patientId: real.id, reason: 'x' })).code, 'NOT_UNKNOWN');
  await assert.rejects(prisma.vitalSigns.updateMany({ where: { id: before.id }, data: { pulse: 60 } }), /medical record/);
});

test('an unknown patient without a record, or tied to somebody it can not be', async () => {
  const visit = await arrive({ unknown: { gender: 'MALE' } });
  const { visit: named } = ok(await nurse.post(`${E}/${visit.id}/identify`, { patient: { name: 'Kiran Magar', phone: '9841222333' } }));
  assert.deepEqual([named.patient.id, named.patient.name, named.patient.isUnknown, named.patient.gender], [visit.patient.id, 'Kiran Magar', false, 'MALE']);

  const taken = await arrive({ unknown: { gender: 'MALE' } });
  const twin = await nurse.post(`${E}/${taken.id}/identify`, { patient: { name: 'Kiran Magar', phone: '9841222333' } });
  assert.equal(twin.code, 'PATIENT_EXISTS');
  assert.equal(twin.patient.id, named.patient.id);
  assert.equal((await nurse.post(`${E}/${taken.id}/identify`, { patientId: named.patient.id, reason: 'His brother says so' })).code, 'ALREADY_HERE', 'he lies in the next bed');
  const other = await arrive({ unknown: { gender: 'MALE' } });
  assert.equal((await nurse.post(`${E}/${taken.id}/identify`, { patientId: other.patient.id, reason: 'x' })).code, 'STILL_UNKNOWN');
  // Naming them on the patient list does the same
  ok(await desk.put(`/hospital/patients/${taken.patient.id}`, { name: 'Prem Tamang' }));
  assert.equal(ok(await desk.get(`${E}/${taken.id}`)).visit.patient.isUnknown, false);
});

test('every table that names a patient is moved by a join, or left behind on purpose', async () => {
  const tables = await prisma.$queryRaw`SELECT DISTINCT table_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'patient_id'`;
  const unknown = await arrive({ unknown: { gender: 'MALE' } });
  const real = await newPatient(desk, { gender: 'MALE' });
  ok(await desk.post(`${E}/${unknown.id}/identify`, { patientId: real.id, reason: 'Card' }));
  for (const { name } of tables.filter((table) => table.name !== 'audit_entries')) {
    const [{ count }] = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS count FROM "${name}" WHERE patient_id = $1`, unknown.patient.id);
    assert.equal(count, 0, name);
  }
});

test('where they lie and the police number can change; finding who arrives', async () => {
  const patient = await newPatient(desk, { name: 'Laxmi Bhatta' });
  const { id } = await arrive({ patientId: patient.id });
  const changed = ok(await nurse.patch(`${E}/${id}`, { place: 'Bed 3', isPoliceCase: true, policeNo: '77' })).visit;
  assert.deepEqual([changed.place, changed.policeNo, changed.complaint], ['Bed 3', '77', 'Fell from a tree']);
  assert.equal(ok(await nurse.patch(`${E}/${id}`, { isPoliceCase: false })).visit.policeNo, null);
  const found = ok(await nurse.get(`${E}/patients?search=laxmi`)).patients;
  assert.deepEqual(Object.keys(found[0]).sort(), ['address', 'dateOfBirth', 'diedAt', 'gender', 'id', 'isUnknown', 'name', 'patientNo', 'phone']);
});

test('the report: arrivals, priorities, time to the doctor and outcomes', async () => {
  const { admin: boss } = await newHospital();
  const clerk = (await newStaff(boss, 'RECEPTIONIST')).me;
  const sister = (await newStaff(boss, 'NURSE')).me;
  const doctor = await newDoctor(boss);
  await boss.put(`${E}/setup`, { minutes: { 2: 10 } });
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const come = async (minutes, cameBy) => (await clerk.post(E, { unknown: { gender: 'MALE' }, cameBy, complaint: 'x', arrivedAt: ago(minutes), requestKey: key() })).visit.id;
  const ids = [await come(30, 'WALKED'), await come(5, 'AMBULANCE'), await come(8, 'WALKED')];
  await sister.post(`${E}/${ids[0]}/triage`, { priority: 2, requestKey: key() });
  await sister.post(`${E}/${ids[1]}/triage`, { priority: 2, requestKey: key() });
  await sister.post(`${E}/${ids[1]}/triage`, { priority: 4, requestKey: key() });
  for (const id of ids.slice(0, 2)) await doctor.me.post(`${E}/${id}/take`, {});
  await clerk.post(`${E}/${ids[2]}/end`, { outcome: 'LEFT_UNSEEN' });
  const report = ok(await boss.get('/hospital/reports/emergency'));
  assert.deepEqual([report.totals.came, report.totals.seen, report.totals.stillHere, report.totals.inTime, report.totals.withTarget], [3, 2, 2, 1, 2]);
  const two = report.priorities.find((row) => row.priority === 2);
  assert.deepEqual([two.came, two.seen, two.longest, two.inTime, two.minutes], [2, 2, 30, 1, 10], 'by the first triage');
  assert.equal(report.priorities.find((row) => row.priority === null).came, 1);
  assert.deepEqual([report.cameBy.WALKED, report.cameBy.AMBULANCE, report.outcomes.LEFT_UNSEEN], [2, 1, 1]);
  assert.equal((await clerk.get('/hospital/reports/emergency')).status, 403);
  // They don't count as waiting at the doctor's door
  assert.equal(ok(await boss.get('/hospital/reports/waiting')).totals.came, 0);
});

// What the reviewers found -----------------------------------------------------

const setBack = (id, hours) => prisma.emergencyVisit.update({ where: { id }, data: { endedAt: new Date(Date.now() - hours * 3600_000), arrivedAt: new Date(Date.now() - (hours + 1) * 3600_000) } });
const noticesOf = async ({ me }) => ok(await me.get('/hospital/notifications')).rows;
const timelineOf = async (who, patientId) => ok(await who.get(`/hospital/records/${patientId}/timeline`)).section.entries;

test('who waits for a bed is still here: opened, looked at and taken over by whoever is on duty, however long it takes', async () => {
  const patient = await newPatient(desk);
  const visit = await take((await arrive({ patientId: patient.id, place: 'Bed 9' })).id);
  const { id } = visit;
  ok(await rai.me.post(`${E}/${id}/end`, { outcome: 'ADMITTED' }));
  await setBack(id, 25);
  for (const who of [nurse, thapa.me]) {
    ok(await who.get(`${E}/${id}`));
    ok(await who.get(`/hospital/records/${patient.id}`));
  }
  const waiting = (await board()).waitingForBed.find((row) => row.id === id);
  assert.deepEqual([waiting.place, waiting.isStillThere], ['Bed 9', true]);
  const left = async () => ok(await desk.get(`${E}/ended?search=${encodeURIComponent(`#${patient.patientNo}`)}`)).rows.length;
  assert.equal(await left(), 0, 'not among those who left');
  await triage(id, 2, { note: 'Worse' });
  assert.equal(ok(await nurse.patch(`${E}/${id}`, { place: 'Bed 1' })).visit.place, 'Bed 1');
  const { now } = ok(await nurse.get(`/hospital/records/${patient.id}`)).record;
  assert.deepEqual([now.emergency.id, now.emergency.place, now.emergency.doctor], [id, 'Bed 1', 'Dr Rai']);

  const over = ok(await thapa.me.post(`${E}/${id}/take`, { fromDoctorId: rai.id }));
  assert.match(over.message, /taken over .* from Dr Rai/);
  const stay = await prisma.admission.findFirst({ where: { patientId: patient.id } });
  assert.equal(stay.doctorId, thapa.id, 'the bed is for a patient of theirs now');
  ok(await thapa.me.get(`${visitOf(visit)}/visit`));

  // The desk finds no bed after all: only the doctor can say what now
  ok(await desk.post(`/hospital/admissions/${stay.id}/cancel`, { reason: 'All full' }));
  assert.ok((await noticesOf(thapa)).some((notice) => notice.page === 'EMERGENCY' && notice.targetId === id && /All full/.test(notice.text)));
  assert.equal(await left(), 1);
  assert.equal((await nurse.get(`${E}/${id}`)).status, 404, 'a day after the end, as for everybody else');
});

test('leaving after a bed was asked for: nobody goes on looking for one', async () => {
  const patient = await newPatient(desk);
  const visit = await take((await arrive({ patientId: patient.id })).id);
  ok(await rai.me.post(`${visitOf(visit)}/admission`, {}), 201);
  assert.equal((await desk.post(`${E}/${visit.id}/end`, { outcome: 'LEFT_UNSEEN' })).code, 'WAS_SEEN');
  await finish(visit);
  ok(await rai.me.post(`${E}/${visit.id}/end`, { outcome: 'HOME' }));
  assert.equal((await prisma.admission.findFirst({ where: { patientId: patient.id } })).status, 'CANCELLED');

  const second = await take((await arrive({ patientId: patient.id })).id);
  ok(await rai.me.post(`${visitOf(second)}/admission`, {}), 201);
  const stay = await prisma.admission.findFirst({ where: { patientId: patient.id, status: 'REQUESTED' } });
  const free = (await prisma.bed.findMany({ where: { ward: { hospitalId }, stays: { none: {} } } }))[0];
  ok(await desk.post(`/hospital/admissions/${stay.id}/admit`, { bedId: free.id }));
  const { visit: visitNow, stay: stayNow } = ok(await nurse.get(`/hospital/records/${patient.id}`)).record.now;
  assert.deepEqual([visitNow.isEmergency, stayNow.id], [true, stay.id]);
  await finish(second);
  assert.equal((await rai.me.post(`${E}/${second.id}/end`, { outcome: 'HOME' })).code, 'HAS_BED');
  assert.equal(ok(await rai.me.post(`${E}/${second.id}/end`, { outcome: 'ADMITTED' })).visit.place, null);

  // The desk sees on the stay that the emergency visit is not paid, and nurses don't
  const { admission } = ok(await desk.get(`/hospital/admissions/${stay.id}`));
  assert.deepEqual([admission.emergencyDue.id, admission.emergencyDue.total], [second.id, 500]);
  assert.equal(ok(await nurse.get(`/hospital/admissions/${stay.id}`)).admission.emergencyDue, undefined);
  ok(await desk.post(`${E}/${second.id}/bill`, pay(500)), 201);
  assert.equal(ok(await desk.get(`/hospital/admissions/${stay.id}`)).admission.emergencyDue, null);
});

test('after a take-over the doctor who has the patient hears of a critical result, and sees it at once', async () => {
  const { test: potassium } = ok(await admin.post('/hospital/lab/tests', { name: 'Potassium', sample: 'BLOOD', price: 0, parts: [{ name: 'Potassium', unit: 'mmol/L', criticalHigh: 6 }] }), 201);
  const patient = await newPatient(desk, { name: 'Taken Over' });
  const visit = await take((await arrive({ patientId: patient.id })).id);
  ok(await rai.me.post(`${visitOf(visit)}/lab-orders`, { testIds: [potassium.id] }), 201);
  const order = await prisma.labOrder.findFirst({ where: { patientId: patient.id }, include: { tests: true } });
  await take(visit.id, thapa, rai.id);
  ok(await lab.post(`/hospital/lab/orders/${order.id}/samples`), 201);
  ok(await lab.put(`/hospital/lab/orders/${order.id}/results`, { controlReason: 'New', tests: [{ id: order.tests[0].id, values: { 1: '7.1' } }] }));
  assert.ok((await noticesOf(thapa)).some((notice) => /Critical: Taken Over/.test(notice.text) && notice.page === 'VISIT'));
  const { rows } = ok(await thapa.me.get('/hospital/lab/critical'));
  assert.equal(rows.find((row) => row.patient.id === patient.id).doctor.name, 'Dr Thapa');
  assert.ok(ok(await rai.me.get('/hospital/lab/critical')).rows.some((row) => row.patient.id === patient.id), 'and whoever ordered it');
});

test('somebody who left unseen is nobody\'s patient, and an end is taken back within a day', async () => {
  const patient = await newPatient(desk);
  const { id } = await arrive({ patientId: patient.id }, rai.me);
  await take(id);
  ok(await rai.me.get(`/hospital/records/${patient.id}`));
  ok(await desk.post(`${E}/${id}/end`, { outcome: 'LEFT_UNSEEN' }));
  for (const who of [rai.me, thapa.me, nurse]) assert.equal((await who.get(`/hospital/records/${patient.id}`)).status, 404);
  assert.equal(ok(await nurse.get(`${E}/${id}`)).visit.canOpenRecord, false, 'the visit is still there to be put right');
  await setBack(id, 25);
  assert.equal((await desk.post(`${E}/${id}/take-back`, { reason: 'x' })).code, 'TOO_LATE');
});

test('what the doctor wrote on the record counts as treating', async () => {
  const patient = await newPatient(desk);
  const visit = await arrive({ patientId: patient.id });
  await triage(visit.id, 3, { readings: { pulse: 80 } });
  await take(visit.id);
  ok(await nurse.post(`/hospital/records/${patient.id}/notes`, { text: 'Waits quietly', requestKey: key() }), 201);
  ok(await rai.me.post(`/hospital/records/${patient.id}/notes`, { text: 'Wound cleaned and stitched', requestKey: key() }), 201);
  assert.equal((await desk.post(`${E}/${visit.id}/end`, { outcome: 'LEFT_UNSEEN' })).code, 'WAS_SEEN');
});

test('the next doctor reads that they were in the emergency department, and how it ended', async () => {
  const patient = await newPatient(desk);
  const { id } = await arrive({ patientId: patient.id, complaint: 'Chest pain' });
  await triage(id, 2, { note: 'Grey and sweating' });
  ok(await nurse.post(`${E}/${id}/end`, { outcome: 'LEFT_UNSEEN', note: 'Told to come back' }));
  await setBack(id, 48);
  ok(await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: thapa.id, ...pay(700) }), 201);
  const mine = (await timelineOf(thapa.me, patient.id)).filter((entry) => entry.kind.startsWith('EMERGENCY'));
  assert.deepEqual(mine.map(({ code, title, detail, target }) => [code, title, detail, target]).sort(), [['LEFT_UNSEEN', null, 'Told to come back', null], ['WALKED', 'Chest pain', 'Priority 2: Grey and sweating', null]]);
  const theirs = (await timelineOf(desk, patient.id)).filter((entry) => entry.kind.startsWith('EMERGENCY'));
  assert.ok(theirs.every((entry) => entry.detail === null && entry.target.id === id));
});

test('a join is seen on the record and in the log, fills in what was missing, and leaves nothing behind', async () => {
  const { insurer } = ok(await admin.post('/hospital/insurers', { name: `Board ${key()}`, kind: 'GOVERNMENT', claimedBy: 'HOSPITAL', patientPercent: 10 }), 201);
  const real = await newPatient(desk, { name: 'Dil Rana', gender: 'MALE', address: 'Pokhara' });
  const { patient, id } = await arrive({ unknown: { gender: 'MALE', roughAge: 40 } });
  ok(await desk.put(`/hospital/patients/${patient.id}`, { phone: '9841000111', address: 'Butwal', nationalId: '55-66', bloodGroup: 'O-', dateOfBirth: '1985-02-03' }));
  for (const patientId of [real.id, patient.id]) ok(await desk.post(`/hospital/patients/${patientId}/insurance`, { insurerId: insurer.id, memberNo: '1' }), 201);
  ok(await nurse.get(`/hospital/records/${patient.id}`));
  const joined = ok(await nurse.post(`${E}/${id}/identify`, { patientId: real.id, reason: 'His son brought the card' }));
  assert.equal(joined.message, `Patient ${patient.patientNo} was joined to patient ${real.patientNo}, Dil Rana`);

  const { patient: now } = ok(await desk.get(`/hospital/records/${real.id}`)).record;
  assert.deepEqual([now.phone, now.address, now.nationalId, now.bloodGroup, now.dateOfBirth], ['9841000111', 'Pokhara', '55-66', 'O-', '1985-02-03']);
  assert.equal(await prisma.patientInsurance.count({ where: { patientId: real.id } }), 2);
  assert.equal(await prisma.patientInsurance.count({ where: { patientId: real.id, removedAt: null } }), 1);
  const entries = (await timelineOf(thapa.me, real.id)).filter((entry) => entry.kind === 'JOINED');
  assert.equal(entries.length, 1);
  assert.match(entries[0].title, new RegExp(`Patient ${patient.patientNo},`));
  assert.match(entries[0].detail, /His son brought the card\nThe address written there: Butwal/);
  const log = ok(await admin.get(`/hospital/audit?patientId=${real.id}&pageSize=100`)).rows;
  assert.ok(log.some((entry) => entry.text === joined.message));
  assert.ok(log.some((entry) => entry.patient?.id === patient.id && entry.kind === 'OPENED'), 'who opened the old one');
  // The wristband still has the old number
  for (const search of [`#${patient.patientNo}`, `No. ${patient.patientNo}`]) {
    assert.deepEqual(ok(await nurse.get(`${E}/patients?search=${encodeURIComponent(search)}`)).patients.map((row) => row.id), [real.id]);
  }
});

test('a join that looks wrong is asked about first', async () => {
  const girl = await newPatient(desk, { name: 'Little Girl', gender: 'FEMALE', dateOfBirth: '2020-01-01', bloodGroup: 'A+' });
  const { id, patient } = await arrive({ unknown: { gender: 'MALE', roughAge: 40 } });
  ok(await desk.put(`/hospital/patients/${patient.id}`, { bloodGroup: 'O+' }));
  const asked = await nurse.post(`${E}/${id}/identify`, { patientId: girl.id, reason: 'x' });
  assert.equal(asked.code, 'DIFFERENT');
  assert.match(asked.message, /male, about 40, blood group O\+\. Little Girl is female, 6, blood group A\+/);
  ok(await nurse.post(`${E}/${id}/identify`, { patientId: girl.id, reason: 'Written down wrongly', anyway: ['DIFFERENT'] }));
});

test('a record that began as unknown can be joined after somebody gave it a name', async () => {
  const real = await newPatient(desk, { name: 'Hari Prasad Lama', gender: 'MALE' });
  const { id } = await arrive({ unknown: { gender: 'MALE' } });
  const named = ok(await nurse.post(`${E}/${id}/identify`, { patient: { name: 'Hari B Lama', gender: 'MALE' } }));
  assert.equal(named.message, 'The unknown patient is Hari B Lama');
  assert.equal(named.visit.patient.beganUnknown, true);
  assert.equal((await nurse.post(`${E}/${id}/identify`, { patient: { name: 'Somebody Else', gender: 'MALE' } })).code, 'NOT_UNKNOWN');
  assert.equal(ok(await desk.post(`${E}/${id}/identify`, { patientId: real.id, reason: 'Hospital card' })).visit.patient.id, real.id);
  const known = await arrive({ patientId: (await newPatient(desk)).id });
  assert.equal((await desk.post(`${E}/${known.id}/identify`, { patientId: real.id, reason: 'x' })).code, 'NOT_UNKNOWN', 'nobody else');
});

test('what stood under a police case is kept when it is changed, and a number can come after the end', async () => {
  const { id } = await arrive({ patientId: (await newPatient(desk)).id, isPoliceCase: true, policeNo: 'KTM-555', broughtBy: 'Constable Rai' });
  ok(await desk.post(`${E}/${id}/end`, { outcome: 'LEFT_UNSEEN' }));
  assert.equal(ok(await nurse.patch(`${E}/${id}`, { isPoliceCase: true })).visit.policeNo, 'KTM-555', 'nothing was said about the number');
  const { visit } = ok(await nurse.patch(`${E}/${id}`, { isPoliceCase: false, broughtBy: '', reason: 'Wrong patient' }));
  assert.deepEqual(visit.changes.map(({ isPoliceCase, policeNo, broughtBy, reason }) => [isPoliceCase, policeNo, broughtBy, reason]), [[true, 'KTM-555', 'Constable Rai', 'Wrong patient']]);
  assert.equal(ok(await desk.patch(`${E}/${id}`, { isPoliceCase: true, policeNo: 'KTM-556' })).visit.policeNo, 'KTM-556');
  await assert.rejects(prisma.emergencyChange.deleteMany({ where: { visitId: id } }), /medical record/);
});

test('the desk sees that an end was taken back, and not the doctor\'s words', async () => {
  const visit = await take((await arrive({ patientId: (await newPatient(desk)).id })).id);
  await finish(visit);
  ok(await rai.me.post(`${E}/${visit.id}/end`, { outcome: 'HOME' }));
  ok(await rai.me.post(`${E}/${visit.id}/take-back`, { reason: 'Pulse came back' }));
  assert.equal(ok(await desk.get(`${E}/${visit.id}`)).visit.takenBack[0].undoReason, null);
  assert.equal(ok(await nurse.get(`${E}/${visit.id}`)).visit.takenBack[0].undoReason, 'Pulse came back');
});

test('"already registered" says no more of a patient here than the search does', async () => {
  await newPatient(desk, { name: 'Card Holder', nationalId: '12-34-56', bloodGroup: 'AB-' });
  const refused = await nurse.post(E, { patient: { name: 'zz', gender: 'MALE', nationalId: '12-34-56' }, cameBy: 'WALKED', complaint: 'x', requestKey: key() });
  assert.equal(refused.code, 'PATIENT_EXISTS');
  assert.deepEqual(Object.keys(refused.patient).sort(), ['address', 'dateOfBirth', 'diedAt', 'gender', 'id', 'isUnknown', 'name', 'patientNo', 'phone']);
});

test('a number read from a wristband finds that patient and nobody else', async () => {
  const patient = await newPatient(desk, { name: 'Wrist Band' });
  const { patientNo } = patient;
  await newPatient(desk, { name: 'Phone Owner', phone: `98410${String(patientNo).padStart(5, '1')}` });
  assert.ok(ok(await desk.get(`/hospital/patients?search=${patientNo}`)).total > 1, 'a bare number may be a phone');
  for (const typed of [`#${patientNo}`, ` # ${patientNo} `, `No. ${patientNo}`, `no ${patientNo}`]) {
    const search = encodeURIComponent(typed);
    assert.deepEqual(ok(await desk.get(`/hospital/patients?search=${search}`)).rows.map((row) => row.id), [patient.id], typed);
    assert.equal(ok(await admin.get(`/hospital/records?search=${search}`)).rows[0].id, patient.id);
  }
  ok(await desk.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity: 1 }], ...pay(50).payment }), 201);
  assert.equal(ok(await desk.get(`/hospital/bills?search=${encodeURIComponent(`#${patientNo}`)}`)).rows[0].patient.id, patient.id);
});

test('money paid in at the moment of a join is not left on the old record', async () => {
  const real = await newPatient(desk, { gender: 'MALE' });
  const { id, patient } = await arrive({ unknown: { gender: 'MALE' } });
  const answers = await Promise.all([
    nurse.post(`${E}/${id}/identify`, { patientId: real.id, reason: 'Card' }),
    ...[1, 2, 3, 4].map(() => desk.post(`/hospital/deposits/${patient.id}`, { treatment: 100, method: 'CASH', requestKey: key() })),
  ]);
  ok(answers[0]);
  const taken = answers.slice(1).filter((answer) => answer.status === 201).length;
  assert.ok(answers.slice(1).every((answer) => answer.status === 201 || answer.code === 'JOINED'));
  const held = async (where) => Number((await prisma.patient.findUnique({ where })).depositTreatment);
  assert.deepEqual([await held({ id: patient.id }), await held({ id: real.id })], [0, taken * 100]);
  assert.equal((await desk.post(`/hospital/deposits/${patient.id}`, { treatment: 100, method: 'CASH', requestKey: key() })).code, 'JOINED');
});

/** Do `change` while the patient is locked and `request` has already been sent. */
async function meanwhile(patientId, request, change) {
  let answer;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM patients WHERE id = ${patientId} FOR NO KEY UPDATE`;
    answer = request();
    await new Promise((done) => setTimeout(done, 400));
    await change(tx);
  });
  return answer;
}

test('going home is refused because of a take-over at that moment: the bed is still asked for', async () => {
  const patient = await newPatient(desk);
  const visit = await take((await arrive({ patientId: patient.id })).id);
  ok(await rai.me.post(`${visitOf(visit)}/admission`, {}), 201);
  await finish(visit);
  const answer = await meanwhile(patient.id, () => rai.me.post(`${E}/${visit.id}/end`, { outcome: 'HOME' }), (tx) => tx.appointment.update({ where: { id: visit.appointmentId }, data: { doctorId: thapa.id } }));
  assert.equal(answer.code, 'NOT_YOURS');
  assert.equal((await prisma.admission.findFirst({ where: { patientId: patient.id } })).status, 'REQUESTED');
});

test('a bed given at the moment the patient goes home is not taken away again', async () => {
  const patient = await newPatient(desk);
  const visit = await take((await arrive({ patientId: patient.id })).id);
  ok(await rai.me.post(`${visitOf(visit)}/admission`, {}), 201);
  await finish(visit);
  const stay = await prisma.admission.findFirst({ where: { patientId: patient.id } });
  const answer = await meanwhile(patient.id, () => rai.me.post(`${E}/${visit.id}/end`, { outcome: 'HOME' }), (tx) => tx.admission.update({ where: { id: stay.id }, data: { status: 'ADMITTED', admissionNo: 9000, admittedAt: new Date(), admittedById: rai.id } }));
  assert.equal(answer.code, 'HAS_BED');
  assert.equal((await prisma.admission.findUnique({ where: { id: stay.id } })).status, 'ADMITTED');
});

test('the bed is cancelled after days of waiting: the doctor can still say how it ended', async () => {
  const patient = await newPatient(desk);
  const { id } = await take((await arrive({ patientId: patient.id })).id);
  ok(await rai.me.post(`${E}/${id}/end`, { outcome: 'ADMITTED' }));
  await setBack(id, 50);
  const stay = await prisma.admission.findFirst({ where: { patientId: patient.id } });
  ok(await desk.post(`/hospital/admissions/${stay.id}/cancel`, { reason: 'All full' }));
  assert.equal(ok(await rai.me.get(`${E}/${id}`)).visit.gotNoBed, true);
  assert.equal(ok(await rai.me.post(`${E}/${id}/take-back`, { reason: 'Still here' })).visit.isStillThere, true);
  assert.ok((await board()).visits.some((row) => row.id === id));
});

test('paying and ordering at the moment of a join: nobody gets a server error, and the bill is on the right record', async () => {
  for (let round = 0; round < 6; round++) {
    const real = await newPatient(desk, { gender: 'MALE' });
    const visit = await take((await arrive({ unknown: { gender: 'MALE' } })).id);
    ok(await rai.me.post(`${visitOf(visit)}/lab-orders`, { testIds: [blood.id] }), 201);
    const answers = await Promise.all([
      nurse.post(`${E}/${visit.id}/identify`, { patientId: real.id, reason: 'Card' }),
      desk.post(`${E}/${visit.id}/bill`, pay(700)),
      rai.me.put(`${visitOf(visit)}/consultation`, { diagnosis: 'Broken wrist', finish: true }),
      thapa.me.post(`${E}/${visit.id}/take`, { fromDoctorId: rai.id }),
    ]);
    assert.deepEqual(answers.filter(({ status }) => status >= 500).map(({ message }) => message), []);
    const isJoined = answers[0].status === 200; // or it was asked to try again
    const bills = await prisma.bill.findMany({ where: { appointmentId: visit.appointmentId }, select: { patientId: true } });
    assert.deepEqual(bills.map(({ patientId }) => patientId), answers[1].status === 201 ? [isJoined ? real.id : visit.patient.id] : []);
  }
});
