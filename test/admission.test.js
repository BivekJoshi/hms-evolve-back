import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { bedDays } from '../src/utils/bedDays.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const statuses = (answers) => answers.map((answer) => answer.status).sort();
let keys = 0;
const key = () => `key-${++keys}`;
const pay = (expectedTotal, more = {}) => ({ payment: { method: 'CASH', requestKey: key(), expectedTotal, ...more } });

/** A hospital with two wards (General, 2 beds at 1000; Private, 1 bed at 3000), its people, and a patient. */
async function newWard() {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin);
  const people = {};
  for (const [name, role] of Object.entries({ desk: 'RECEPTIONIST', nurse: 'NURSE', lab: 'LAB_TECHNICIAN', pharmacist: 'PHARMACIST', accountant: 'ACCOUNTANT' })) {
    people[name] = (await newStaff(admin, role)).me;
  }
  const { desk, pharmacist } = people;
  await admin.post('/hospital/wards', { name: 'General', dailyPrice: 1000, deposit: 5000, bedCount: 2 });
  const { wards } = await admin.post('/hospital/wards', { name: 'Private', dailyPrice: 3000, bedCount: 1 });
  const [general, single] = wards;
  const patient = await newPatient(desk);
  const { service } = await admin.post('/hospital/services', { name: 'Dressing', price: 200 });
  const { test: blood } = await admin.post('/hospital/lab/tests', { name: 'Blood count', sample: 'BLOOD', price: 300, parts: [{ name: 'Haemoglobin', unit: 'g/dL' }] });
  const { medicine } = await pharmacist.post('/hospital/pharmacy/medicines', { name: 'Ceftriaxone', strength: '1 g', form: 'INJECTION', price: 100, saleRule: 'PRESCRIPTION' });
  await pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: medicine.id, batchNo: 'B1', expiresOn: '2030-01-01', quantity: 100, requestKey: key() });

  const admit = (body = {}) => desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: general.beds[0].id, ...body });
  /** Already in General, bed 1. */
  const admitted = async (body) => {
    const { admission } = await admit(body);
    return { ...admission, path: `/hospital/admissions/${admission.id}` };
  };
  const summary = (path) => doctor.me.post(`${path}/summary`, { diagnosis: 'Pneumonia, better', advice: 'Rest', editor: key() });
  return { admin, hospitalId, doctor: doctor.me, doctorId: doctor.id, ...people, general, single, patient, service, blood, medicine, admit, admitted, summary };
}

/** As if a stay had begun earlier. The database refuses this to everyone, so its rules are set aside for it. */
const backdate = (admissionId, days) =>
  prisma.$transaction([
    prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    prisma.$executeRaw`UPDATE bed_stays SET started_at = started_at - make_interval(days => ${days}::int) WHERE admission_id = ${admissionId}`,
    prisma.$executeRaw`UPDATE admissions SET admitted_at = admitted_at - make_interval(days => ${days}::int) WHERE id = ${admissionId}`,
  ]);

test('bed days: every calendar day in Nepal once, and a day of moving for the new bed', () => {
  const at = (text) => new Date(`${text}+05:45`);
  const days = (stays, until) => bedDays(stays.map(([startedAt, endedAt]) => ({ startedAt: at(startedAt), endedAt: endedAt && at(endedAt) })), until && at(until)).map((stay) => stay.days);
  assert.deepEqual(days([['2026-12-15T10:00', '2026-12-15T16:00']]), [1]); // in and out the same day
  assert.deepEqual(days([['2026-12-15T23:50', '2026-12-16T00:10']]), [2]); // two calendar days, however short
  assert.deepEqual(days([['2026-12-15T22:00', '2026-12-17T08:00']]), [3]);
  assert.deepEqual(days([['2026-12-15T10:00', null]], '2026-12-18T09:00'), [4]);
  assert.deepEqual(days([['2026-12-15T10:00', '2026-12-17T12:00'], ['2026-12-17T12:00', '2026-12-18T09:00']]), [2, 2]);
  assert.deepEqual(days([['2026-12-15T10:00', '2026-12-15T11:00'], ['2026-12-15T11:00', '2026-12-15T12:00'], ['2026-12-15T12:00', '2026-12-16T09:00']]), [0, 0, 2]);
  assert.deepEqual(days([['2026-12-30T10:00', '2027-01-02T10:00']]), [4]);
});

test('wards: set up by the admin, and a bed with a patient stays on', async () => {
  const { admin, desk, nurse, general, admitted } = await newWard();
  assert.deepEqual(general.beds.map((bed) => bed.name), ['1', '2']);
  for (const bad of [{ name: 'general' }, { name: '' }, { dailyPrice: -1 }, { bedCount: 0 }, { bedCount: 201 }]) {
    const answer = await admin.post('/hospital/wards', { name: 'ICU', dailyPrice: 8000, bedCount: 1, ...bad });
    assert.ok([400, 409].includes(answer.status), JSON.stringify(bad));
  }
  assert.equal((await desk.post('/hospital/wards', { name: 'ICU', dailyPrice: 1, bedCount: 1 })).status, 403);
  assert.equal((await nurse.get('/hospital/wards')).status, 403);

  const [first, second] = general.beds;
  assert.equal((await admin.patch(`/hospital/beds/${first.id}`, { name: '2' })).status, 409);
  await admin.patch(`/hospital/beds/${first.id}`, { name: 'A-1' });
  const { wards } = await admin.post(`/hospital/wards/${general.id}/beds`, { count: 2 });
  assert.deepEqual(wards[0].beds.map((bed) => bed.name), ['A-1', '2', '1', '3']);

  const stay = await admitted();
  assert.equal((await desk.get('/hospital/wards')).wards[0].beds[0].patient.admissionId, stay.id);
  assert.equal((await admin.patch(`/hospital/beds/${first.id}`, { isActive: false })).code, 'BED_TAKEN');
  assert.equal((await admin.patch(`/hospital/wards/${general.id}`, { isActive: false })).code, 'BED_TAKEN');
  assert.equal((await admin.patch(`/hospital/beds/${second.id}`, { isActive: false })).status, 200);
  const { admin: other } = await newHospital();
  assert.equal((await other.patch(`/hospital/beds/${second.id}`, { isActive: true })).status, 404);
  assert.equal((await other.patch(`/hospital/wards/${general.id}`, { name: 'Mine' })).status, 404);
});

test('a doctor asks for a bed, the desk gives one and takes a deposit', async () => {
  const { desk, doctor, doctorId, patient, general, admit } = await newWard();
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId });
  const ask = () => doctor.post(`/hospital/appointments/${appointment.id}/admission`, { note: 'Near the nurses' });
  const { visit } = await ask();
  assert.equal(visit.admission.status, 'REQUESTED');
  assert.equal((await ask()).code, 'ALREADY_ADMITTED');
  assert.equal((await admit()).code, 'ALREADY_ADMITTED'); // it is on the waiting list

  const { rows, counts } = await desk.get('/hospital/admissions?status=REQUESTED');
  assert.deepEqual([rows.length, rows[0].note, counts.REQUESTED, counts.ADMITTED], [1, 'Near the nurses', 1, 0]);
  const give = () => desk.post(`/hospital/admissions/${rows[0].id}/admit`, { bedId: general.beds[1].id, deposit: { treatment: 5000, medicine: 1000, method: 'CASH', requestKey: key() } });
  const { admission } = await give();
  assert.deepEqual([admission.status, admission.admissionNo, admission.bed], ['ADMITTED', 1, { wardName: 'General', bedName: '2' }]);
  assert.deepEqual([admission.deposit, admission.total], [{ TREATMENT: 5000, MEDICINE: 1000 }, 1000]);
  assert.equal((await give()).code, 'ALREADY_ADMITTED');
  assert.equal((await desk.get(`/hospital/deposits/${patient.id}`)).deposit.entries.length, 2);
  assert.deepEqual((await doctor.get(`/hospital/appointments/${appointment.id}/visit`)).visit.admission.bedName, '2');
});

test('admitting: refused without a free bed, and then no money is taken', async () => {
  const { admin, desk, general, patient, doctorId, admitted, admit } = await newWard();
  await admitted();
  const other = await newPatient(desk);
  const deposit = { treatment: 100, method: 'CASH', requestKey: key() };
  assert.equal((await admit({ patientId: other.id, deposit })).code, 'BED_TAKEN');
  assert.equal((await desk.get(`/hospital/deposits/${other.id}`)).deposit.patient.deposit.TREATMENT, 0);
  assert.equal((await admit({ bedId: general.beds[1].id })).code, 'ALREADY_ADMITTED');
  await admin.patch(`/hospital/beds/${general.beds[1].id}`, { isActive: false });
  assert.equal((await admit({ patientId: other.id, bedId: general.beds[1].id })).code, 'BED_GONE');
  for (const bad of [{ patientId: 999999 }, { doctorId: 999999 }, { bedId: 'x' }, { doctorId: undefined }, { deposit: { treatment: 5 } }]) {
    assert.ok([400, 404].includes((await admit({ patientId: other.id, ...bad })).status), JSON.stringify(bad));
  }
  const far = await newWard();
  assert.equal((await far.desk.post('/hospital/admissions', { patientId: patient.id, doctorId, bedId: general.beds[0].id })).status, 404);
  assert.equal((await far.admit({ bedId: general.beds[0].id })).code, 'BED_GONE'); // a bed elsewhere
});

test('at the same moment: one patient per bed, one bed per patient, one number each', async () => {
  const { desk, doctorId, general, single, patient } = await newWard();
  const people = await Promise.all([1, 2, 3].map(() => newPatient(desk)));
  const admit = (patientId, bedId) => desk.post('/hospital/admissions', { patientId, doctorId, bedId });
  assert.deepEqual(statuses(await Promise.all(people.map((person) => admit(person.id, general.beds[0].id)))), [201, 409, 409]);
  const beds = [general.beds[1].id, single.beds[0].id];
  assert.deepEqual(statuses(await Promise.all(beds.map((bedId) => admit(patient.id, bedId)))), [201, 409]);
  const { rows } = await desk.get('/hospital/admissions');
  assert.deepEqual(rows.map((row) => row.admissionNo).sort(), [1, 2]);

  // Both want the last free bed.
  const free = beds.find((id) => id !== beds[rows.find((row) => row.patient.id === patient.id).bed.wardName === 'General' ? 0 : 1]);
  assert.deepEqual(statuses(await Promise.all(rows.map((row) => desk.post(`/hospital/admissions/${row.id}/move`, { bedId: free })))), [200, 409]);
});

test('the whole stay: rounds, medicines, tests and services go on one bill, less the deposit', async () => {
  const { admin, desk, doctor, nurse, lab, pharmacist, patient, single, service, blood, medicine, admitted, summary } = await newWard();
  const stay = await admitted({ deposit: { treatment: 5000, medicine: 1200, method: 'CASH', requestKey: key() } });
  await backdate(stay.id, 2);

  // The ward
  assert.equal((await nurse.post(`${stay.path}/vitals`, { pulse: 90, temperature: 101.2 })).admission.care.vitals.length, 1);
  assert.equal((await nurse.post(`${stay.path}/allergies`, { none: true })).admission.care.allergiesChecked, true);
  const round = { findings: 'Fever', editor: key(), medicines: [{ medicineId: medicine.id, name: 'Ceftriaxone 1 g', frequency: 'Once a day', quantity: 10 }] };
  for (let i = 0; i < 2; i += 1) assert.equal((await doctor.post(`${stay.path}/rounds`, round)).admission.care.notes.length, 1); // sent twice, written once
  const ordered = (await doctor.post(`${stay.path}/lab-orders`, { testIds: [blood.id] })).admission.care.labOrders[0];
  assert.deepEqual([ordered.status, ordered.amountDue, ordered.stay.bedName], ['WAITING', 0, '1']);
  assert.equal((await doctor.post(`${stay.path}/lab-orders`, { testIds: [blood.id] })).code, 'ALREADY_ORDERED');

  // The lab takes the sample without waiting for money.
  assert.equal((await lab.post(`/hospital/lab/orders/${ordered.id}/samples`, {})).order.status, 'SAMPLED');

  // The pharmacy
  const [line] = (await pharmacist.get('/hospital/pharmacy/prescriptions')).rows;
  assert.deepEqual([line.kind, line.stay.wardName, line.status], ['ROUND', 'General', 'WAITING']);
  const { prescription } = await pharmacist.get(`/hospital/pharmacy/prescriptions/${line.id}`);
  assert.deepEqual([prescription.stay.id, prescription.deposit], [stay.id, { TREATMENT: 5000, MEDICINE: 1200 }]);
  const handOver = { onStay: true, requestKey: key(), consultationId: line.id, allergiesAsked: true, lines: [{ medicineId: medicine.id, quantity: 10, prescribedId: prescription.lines[0].id }] };
  for (let i = 0; i < 2; i += 1) {
    const given = await pharmacist.post('/hospital/pharmacy/dispense', handOver);
    assert.deepEqual([given.status, given.stay?.id, given.bill], [201, stay.id, undefined]);
  }
  assert.equal((await pharmacist.get(`/hospital/pharmacy/prescriptions/${line.id}`)).prescription.lines[0].remaining, 0);
  assert.equal((await pharmacist.post('/hospital/pharmacy/dispense', { ...handOver, requestKey: key() })).code, 'MORE_THAN_PRESCRIBED');
  assert.equal((await prisma.stockBatch.findFirst({ where: { medicineId: medicine.id } })).quantity, 90);

  // Services, by the nurse and the desk; one by mistake.
  const dressing = { serviceId: service.id, quantity: 2, requestKey: key() };
  for (let i = 0; i < 2; i += 1) assert.equal((await nurse.post(`${stay.path}/charges`, dressing)).admission.charges.length, 1);
  const wrong = (await desk.post(`${stay.path}/charges`, { serviceId: service.id, requestKey: key() })).admission.charges[0];
  await desk.post(`${stay.path}/charges/${wrong.id}/cancel`, { reason: 'Other patient' });
  assert.equal((await desk.post(`${stay.path}/charges/${wrong.id}/cancel`, { reason: 'Again' })).code, 'NOT_CANCELLABLE');

  // A better bed, from today.
  assert.equal((await desk.post(`${stay.path}/move`, { bedId: single.beds[0].id })).admission.bed.wardName, 'Private');

  const { admission } = await desk.get(stay.path);
  // 2 days at 1000, today at 3000, ten injections at 100, a test at 300, two dressings at 200.
  assert.deepEqual(admission.account.lines.map((item) => [item.description, item.quantity, item.unitPrice]), [
    ['Bed: General', 2, 1000],
    ['Bed: Private', 1, 3000],
    ['Lab tests', 1, 300],
    ['Medicines', 1, 1000],
    ['Dressing', 2, 200],
  ]);
  assert.deepEqual([admission.account.total, admission.leaving.resultsToCome], [6700, 1]);

  assert.equal((await desk.post(`${stay.path}/discharge`, pay(6700))).code, 'NO_SUMMARY');
  await doctor.post(`${stay.path}/summary`, { advice: 'Rest', editor: key() }).then((answer) => assert.equal(answer.status, 400)); // no diagnosis
  assert.ok((await summary(stay.path)).admission.readyAt);
  assert.equal((await doctor.post(`${stay.path}/keep`)).admission.readyAt, null);
  assert.equal((await desk.post(`${stay.path}/discharge`, pay(6700))).code, 'NO_SUMMARY');
  await summary(stay.path);
  assert.equal((await desk.get('/hospital/admissions?status=READY')).total, 1);

  // 1000 of medicines from the medicine pot, the other 5000 from treatment, 700 in cash.
  assert.equal((await desk.post(`${stay.path}/discharge`, pay(6700, { fromDeposit: 6200 }))).code, 'DEPOSIT_CHANGED');
  assert.equal((await desk.post(`${stay.path}/discharge`, pay(6000))).code, 'TOTAL_CHANGED');
  const final = pay(6700, { fromDeposit: 6000 });
  const done = await desk.post(`${stay.path}/discharge`, final);
  assert.deepEqual([done.status, done.admission.status, done.admission.paidBill.total], [201, 'DISCHARGED', 6700]);
  assert.equal((await desk.post(`${stay.path}/discharge`, final)).bill.id, done.bill.id); // sent twice
  assert.equal((await desk.post(`${stay.path}/discharge`, pay(6700))).code, 'ACCOUNT_CLOSED');
  assert.deepEqual(done.admission.deposit, { TREATMENT: 0, MEDICINE: 200 });
  assert.equal((await desk.get('/hospital/wards')).wards.flatMap((ward) => ward.beds).filter((bed) => bed.patient).length, 0);

  const { bill } = await desk.get(`/hospital/bills/${done.bill.id}`);
  assert.deepEqual([bill.fromDeposit, bill.method, bill.admissionId], [6000, 'CASH', stay.id]);
  assert.ok(bill.lines.some((item) => item.description === 'Medicines') && !JSON.stringify(bill).includes('Ceftriaxone'));
  assert.ok(JSON.stringify(await pharmacist.get(`/hospital/bills/${done.bill.id}`)).includes('Ceftriaxone'));

  // Nothing more can be done for someone who has left.
  for (const [who, path, body] of [
    [nurse, 'vitals', { pulse: 80 }],
    [doctor, 'rounds', { findings: 'x', editor: key() }],
    [doctor, 'lab-orders', { testIds: [blood.id] }],
    [desk, 'charges', { serviceId: service.id, requestKey: key() }],
    [desk, 'move', { bedId: single.beds[0].id }],
    [desk, 'cancel', {}],
  ]) {
    assert.ok([404, 409].includes((await who.post(`${stay.path}/${path}`, body)).status), path);
  }
  // Coming back later is a new stay, and the doctor sees how the last one ended.
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: stay.doctor.id });
  const { visit } = await doctor.get(`/hospital/appointments/${appointment.id}/visit`);
  assert.deepEqual(visit.history.map((note) => [note.kind, note.diagnosis]), [['DISCHARGE', 'Pneumonia, better'], ['DISCHARGE', 'Pneumonia, better']]);
  assert.equal((await admin.get('/hospital/admissions?status=DISCHARGED')).total, 1);
});

test('a wrong final bill: refunded, put right, and billed again', async () => {
  const { admin, desk, service, admitted, summary } = await newWard();
  const stay = await admitted({ deposit: { treatment: 600, method: 'CASH', requestKey: key() } });
  await summary(stay.path);
  const billId = (await desk.post(`${stay.path}/discharge`, pay(1000, { fromDeposit: 600 }))).bill.id;
  await admin.post(`/hospital/bills/${billId}/refund`, { reason: 'Dressing forgotten', method: 'CASH' });
  const open = (await desk.get(stay.path)).admission;
  assert.deepEqual([open.status, open.paidBill, open.deposit.TREATMENT, open.account.total], ['DISCHARGED', null, 600, 1000]);
  await desk.post(`${stay.path}/charges`, { serviceId: service.id, requestKey: key() });
  const again = await desk.post(`${stay.path}/discharge`, pay(1200, { fromDeposit: 600 }));
  assert.deepEqual([again.status, again.admission.paidBill.total], [201, 1200]);
  assert.notEqual(again.bill.id, billId);
});

test('medicines come back: off the account, on the shelf, and the prescription is open again', async () => {
  const { desk, doctor, pharmacist, nurse, medicine, admitted } = await newWard();
  const stay = await admitted();
  await doctor.post(`${stay.path}/rounds`, { editor: key(), medicines: [{ medicineId: medicine.id, name: 'Ceftriaxone', quantity: 5 }] });
  const [{ id }] = (await pharmacist.get('/hospital/pharmacy/prescriptions')).rows;
  const { prescription } = await pharmacist.get(`/hospital/pharmacy/prescriptions/${id}`);
  const give = () =>
    pharmacist.post('/hospital/pharmacy/dispense', { onStay: true, requestKey: key(), consultationId: id, allergiesAsked: true, lines: [{ medicineId: medicine.id, quantity: 5, prescribedId: prescription.lines[0].id }] });
  await give();
  const [charge] = (await pharmacist.get(stay.path)).admission.charges;
  assert.equal(charge.description, 'Ceftriaxone 1 g');
  const back = (who = pharmacist) => who.post(`/hospital/pharmacy/dispenses/${charge.dispenseId}/return`, { reason: 'Changed', backToStock: true });
  assert.equal((await back(nurse)).status, 403);
  assert.ok((await back()).admission.charges[0].cancelledAt);
  assert.equal((await back()).code, 'ALREADY_RETURNED');
  assert.equal((await prisma.stockBatch.findFirst({ where: { medicineId: medicine.id } })).quantity, 100);
  assert.equal((await pharmacist.get('/hospital/pharmacy/prescriptions')).rows[0].status, 'WAITING');
  assert.equal((await give()).status, 201);
  assert.equal((await desk.get(stay.path)).admission.account.total, 1500);
});

test('not admitted: medicines and tests are paid for at once; admitted since, they can go on the stay', async () => {
  const { desk, doctor, doctorId, pharmacist, patient, blood, medicine, admitted } = await newWard();
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId });
  const { visit } = await doctor.post(`/hospital/appointments/${appointment.id}/lab-orders`, { testIds: [blood.id] });
  const order = `/hospital/lab/orders/${visit.labOrders[0].id}`;
  assert.equal((await desk.post(`${order}/put-on-stay`)).code, 'NOT_ADMITTED');
  const anyone = (await pharmacist.post('/hospital/pharmacy/medicines', { name: 'Cotton', form: 'OTHER', price: 50, saleRule: 'ANYONE' })).medicine;
  await pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: anyone.id, batchNo: 'C', expiresOn: '2030-01-01', quantity: 5, requestKey: key() });
  const cotton = () => pharmacist.post('/hospital/pharmacy/dispense', { onStay: true, requestKey: key(), patientId: patient.id, allergiesAsked: true, lines: [{ medicineId: anyone.id, quantity: 1 }] });
  assert.equal((await cotton()).code, 'NOT_ADMITTED');

  const stay = await admitted();
  assert.equal((await cotton()).status, 201);
  const moved = (await desk.post(`${order}/put-on-stay`)).order;
  assert.deepEqual([moved.status, moved.admissionId, moved.tests[0].name], ['WAITING', stay.id, 'Lab test']);
  assert.equal((await desk.post(`${order}/put-on-stay`)).code, 'NOT_PAYABLE');
  assert.equal((await desk.post(`${order}/pay`, pay(300))).code, 'NOT_PAYABLE');
  assert.equal((await desk.get(stay.path)).admission.account.total, 1350);
  // Cancelled before a sample: off the account again.
  await doctor.post(`/hospital/appointments/${appointment.id}/lab-orders/${visit.labOrders[0].id}/cancel`, {});
  assert.equal((await desk.get(stay.path)).admission.account.total, 1050);
  assert.equal(medicine.price, 100);
});

test('privacy: the desk sees money and no names, the ward sees records and no money', async () => {
  const { admin, desk, doctor, nurse, lab, pharmacist, accountant, hospitalId, blood, medicine, admitted } = await newWard();
  const stay = await admitted();
  await doctor.post(`${stay.path}/rounds`, { findings: 'Secret finding', editor: key(), medicines: [{ medicineId: medicine.id, name: 'Ceftriaxone', quantity: 1 }] });
  await doctor.post(`${stay.path}/lab-orders`, { testIds: [blood.id] });
  for (const who of [admin, desk, accountant]) {
    const { admission } = await who.get(stay.path);
    assert.ok(admission.account && !admission.care);
    assert.doesNotMatch(JSON.stringify(admission), /Secret|Ceftriaxone|Blood/);
  }
  const asNurse = (await nurse.get(stay.path)).admission;
  assert.ok(asNurse.care && !asNurse.account && asNurse.total === undefined && asNurse.deposit === undefined);
  assert.doesNotMatch(JSON.stringify(asNurse), /Secret|Blood/);
  assert.equal(asNurse.care.notes[0].medicines[0].name, 'Ceftriaxone'); // what to give, though not why
  const asDoctor = (await doctor.get(stay.path)).admission;
  assert.ok(asDoctor.care.notes[0].findings === 'Secret finding' && !asDoctor.account && !asDoctor.charges);
  const asPharmacist = (await pharmacist.get(stay.path)).admission;
  assert.deepEqual([Object.keys(asPharmacist.care), asPharmacist.account], [['allergies', 'allergiesChecked'], undefined]);
  assert.equal((await lab.get(stay.path)).status, 403);

  // The doctor on duty can treat anyone who is here, but not open old records of others.
  const { me: onDuty } = await newDoctor(admin);
  assert.equal((await onDuty.get(stay.path)).status, 200);
  const { admin: other } = await newHospital();
  assert.equal((await other.get(stay.path)).status, 404);
  await prisma.admission.update({ where: { id: stay.id }, data: { status: 'DISCHARGED', dischargedAt: new Date() } });
  assert.equal((await onDuty.get(stay.path)).status, 404);
  assert.equal((await nurse.get(stay.path)).status, 404);
  assert.equal((await doctor.get(stay.path)).status, 200);
  for (const [who, method] of [[nurse, 'rounds'], [desk, 'rounds'], [desk, 'vitals'], [doctor, 'discharge'], [accountant, 'discharge'], [accountant, 'charges'], [nurse, 'move']]) {
    assert.equal((await who.post(`${stay.path}/${method}`, {})).status, 403, method);
  }
  assert.ok(hospitalId);
});

test('admitted by mistake: cancelled while nothing was done, and the deposit stays the patient\'s', async () => {
  const { desk, nurse, patient, admitted } = await newWard();
  const first = await admitted({ deposit: { treatment: 700, method: 'CASH', requestKey: key() } });
  assert.equal((await desk.post(`${first.path}/cancel`, { reason: 'Wrong person' })).admission.status, 'CANCELLED');
  assert.equal((await desk.get(`/hospital/deposits/${patient.id}`)).deposit.patient.deposit.TREATMENT, 700);
  const second = await admitted(); // the same bed is free again
  await nurse.post(`${second.path}/vitals`, { pulse: 70 });
  assert.equal((await desk.post(`${second.path}/cancel`, {})).code, 'HAS_RECORDS');
});

test('admitted by mistake: not once a nurse has written on the chart, unless the entry was the mistake', async () => {
  const { desk, nurse, admitted } = await newWard();
  const { path } = await admitted();
  const { chart } = await nurse.post(`${path}/chart/fluids`, { kind: 'DRIP', amountMl: 500, requestKey: key() });
  assert.equal((await desk.post(`${path}/cancel`, {})).code, 'HAS_RECORDS');
  assert.equal((await nurse.post(`${path}/chart/fluids/${chart.fluids[0].id}/cancel`, { reason: 'Another patient' })).status, 200);
  assert.equal((await nurse.post(`${path}/chart/notes`, { text: 'Came in walking', requestKey: key() })).status, 201);
  assert.equal((await desk.post(`${path}/cancel`, {})).code, 'HAS_RECORDS');
});

test('after a death: how the stay ends follows, nothing new is ordered, and what was given before is still written', async () => {
  const { doctor, doctorId, nurse, desk, pharmacist, admin, patient, blood, medicine, admitted, summary } = await newWard();
  const { path } = await admitted();
  await doctor.post(`${path}/rounds`, { findings: 'Weak', medicines: [{ name: 'Ceftriaxone', medicineId: medicine.id, dose: '1 g', quantity: 5 }], editor: key() });
  await summary(path);
  const { study } = await admin.post('/hospital/imaging/studies', { name: 'Chest X-ray', kind: 'XRAY', price: 500 });
  const { room } = await admin.post('/hospital/theatre/rooms', { name: 'Theatre 1' });
  const { medicine: open } = await pharmacist.post('/hospital/pharmacy/medicines', { name: 'Paracetamol', form: 'TABLET', price: 2, saleRule: 'ANYONE' });
  await pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: open.id, batchNo: 'P1', expiresOn: '2030-01-01', quantity: 10, requestKey: key() });
  const diedAt = new Date();
  const record = `/hospital/records/${patient.id}`;
  assert.equal((await doctor.post(`${record}/death`, { diedAt: diedAt.toISOString(), place: 'HERE', cause: 'Sepsis' })).status, 201);
  assert.equal((await doctor.get(path)).admission.outcome, 'DIED', 'the summary said home');

  const [ordered] = (await nurse.get(`${path}/chart`)).chart.medicines;
  const round = { findings: 'Family told', editor: key() };
  const surgery = { admissionId: Number(path.split('/').at(-1)), operation: 'Drain', roomId: room.id, surgeonId: doctorId, startsAt: new Date(Date.now() + 3_600_000).toISOString(), minutes: 30, requestKey: key() };
  const give = (givenAt) => nurse.post(`${path}/chart/medicines`, { prescribedId: ordered.id, outcome: 'GIVEN', givenAt: givenAt.toISOString(), requestKey: key() });
  for (const [what, answer] of Object.entries({
    'tests at the desk': await desk.post('/hospital/lab/orders', { patientId: patient.id, testIds: [blood.id] }),
    'tests on the ward': await doctor.post(`${path}/lab-orders`, { testIds: [blood.id] }),
    'a scan': await desk.post('/hospital/imaging/orders', { patientId: patient.id, studyIds: [study.id] }),
    'medicines on a round': await doctor.post(`${path}/rounds`, { ...round, medicines: [{ name: 'Paracetamol' }] }),
    'an operation': await doctor.post('/hospital/theatre/surgeries', surgery),
    'a dose': await give(new Date(diedAt.getTime() + 1000)),
    'a sale': await pharmacist.post('/hospital/pharmacy/dispense', { patientId: patient.id, lines: [{ medicineId: open.id, quantity: 1 }], allergiesAsked: true, ...pay(2) }),
  })) {
    assert.equal(answer.code, 'PATIENT_DIED', `${what}: ${answer.status} ${answer.message}`);
  }
  assert.equal((await doctor.post(`${path}/rounds`, round)).status, 201, 'a note can still be written');
  assert.equal((await give(new Date(diedAt.getTime() - 1000))).status, 201, 'given before, written down now');

  assert.equal((await doctor.post(`${record}/death/cancel`, { reason: 'Wrong patient' })).status, 200);
  const { outcome, readyAt } = (await doctor.get(path)).admission;
  assert.deepEqual([outcome, readyAt], [null, null], 'a new summary says how they leave');
});

test('at the same moment: nothing slips past the final bill, and it is paid once', async () => {
  const { desk, nurse, general, service, admitted, summary } = await newWard();
  const stay = await admitted({ deposit: { treatment: 5000, method: 'CASH', requestKey: key() } });
  await summary(stay.path);
  const answers = await Promise.all([
    desk.post(`${stay.path}/discharge`, pay(1000, { fromDeposit: 1000 })),
    desk.post(`${stay.path}/discharge`, pay(1000, { fromDeposit: 1000 })),
    nurse.post(`${stay.path}/charges`, { serviceId: service.id, requestKey: key() }),
    desk.post(`${stay.path}/move`, { bedId: general.beds[1].id }),
    desk.post(`/hospital/deposits/${stay.patient.id}`, { treatment: 10, method: 'CASH', requestKey: key() }),
  ]);
  assert.ok(answers.every((answer) => answer.status < 500), JSON.stringify(answers.map((answer) => answer.message)));
  const { admission } = await desk.get(stay.path);
  const charged = admission.charges.some((charge) => !charge.cancelledAt);
  // Either the dressing came first and the bill has to be made again, or the bill did and the dressing was refused.
  if (admission.paidBill) assert.deepEqual([admission.paidBill.total, charged, admission.deposit.TREATMENT], [1000, false, 4010]);
  else assert.deepEqual([charged, admission.deposit.TREATMENT, admission.account.total], [true, 5010, 1200]);
  assert.ok((await prisma.bill.count({ where: { admissionId: stay.id } })) <= 1);
});

test('the database has the last word', async () => {
  const { desk, general, service, admitted } = await newWard();
  const stay = await admitted();
  await desk.post(`${stay.path}/charges`, { serviceId: service.id, requestKey: key() });
  const other = { hospitalId: (await prisma.admission.findUnique({ where: { id: stay.id } })).hospitalId, patientId: stay.patient.id, doctorId: stay.doctor.id, createdById: stay.doctor.id };
  await assert.rejects(prisma.admission.create({ data: other }));
  await assert.rejects(prisma.bedStay.create({ data: { admissionId: stay.id, bedId: general.beds[0].id, wardName: 'x', bedName: 'x', dailyPrice: 1, createdById: stay.doctor.id } }));
  await assert.rejects(prisma.bedStay.updateMany({ where: { admissionId: stay.id }, data: { dailyPrice: 1 } }));
  await assert.rejects(prisma.admissionCharge.updateMany({ where: { admissionId: stay.id }, data: { quantity: 9 } }));
  await assert.rejects(prisma.admissionCharge.deleteMany({ where: { admissionId: stay.id } }));
  // Readings can be taken outside a visit and a stay, but never belong to both.
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: stay.patient.id, doctorId: stay.doctor.id });
  const readings = { hospitalId: other.hospitalId, patientId: other.patientId, recordedById: other.doctorId, pulse: 80 };
  await assert.rejects(prisma.vitalSigns.create({ data: { ...readings, admissionId: stay.id, appointmentId: appointment.id } }), /vital_signs_belong/);
});
