import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, PASSWORD, startApp, stopApp, writeOff } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `controlled-${++keys}`;

/** A pharmacy with 50 morphine and a patient with a prescription for 10 of them. */
async function newPharmacy({ isOn = true } = {}) {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin, { name: 'Dr Prescriber' });
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: pharmacist, id: pharmacistId } = await newStaff(admin, 'PHARMACIST', 'Pharma One');
  const { id: nurseId } = await newStaff(admin, 'NURSE', 'Nurse Witness');
  const { id: clerkId } = await newStaff(admin, 'STAFF', 'Clerk');
  if (isOn) assert.equal((await admin.put('/hospital/pharmacy/controlled', { givesControlled: true })).status, 200);
  const add = async (values) => (await pharmacist.post('/hospital/pharmacy/medicines', { name: 'Morphine', strength: '10 mg', form: 'TABLET', price: 20, saleRule: 'CONTROLLED', ...values })).medicine;
  const receive = (medicineId, quantity, batchNo = 'M1', expiresOn = '2035-01-01') => pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId, batchNo, expiresOn, quantity, unitCost: 10, requestKey: key() });
  const morphine = await add();
  await receive(morphine.id, 50);
  const patient = await newPatient(desk, { name: 'In Pain' });
  const { appointment } = await desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: patient.id, doctorId: doctor.id });
  const prescribe = async (medicines) => {
    const { visit } = await doctor.me.put(`/hospital/appointments/${appointment.id}/consultation`, { diagnosis: 'Pain', medicines, finish: true });
    const { prescription } = await pharmacist.get(`/hospital/pharmacy/prescriptions/${visit.consultation.id}`);
    return { id: prescription.id, medicines: prescription.lines };
  };
  const witness = { witnessId: nurseId, witnessPassword: PASSWORD };
  const give = (prescription, quantity, more = {}) =>
    pharmacist.post('/hospital/pharmacy/dispense', {
      consultationId: prescription.id, lines: [{ medicineId: morphine.id, prescribedId: prescription.medicines[0].id, quantity }], allergiesAsked: true,
      receiverName: 'Her brother', receiverIdNo: '12-34', payment: { method: 'CASH', requestKey: key(), expectedTotal: quantity * 20 }, ...witness, ...more,
    });
  const register = async (me = pharmacist, medicineId = morphine.id) => (await me.get(`/hospital/pharmacy/controlled/${medicineId}`)).register;
  return { admin, hospitalId, doctor, desk, pharmacist, pharmacistId, nurseId, clerkId, add, receive, morphine, patient, prescribe, witness, give, register };
}

test('given out only with a prescription, a name, and a witness who knows their own password', async () => {
  const { pharmacist, pharmacistId, clerkId, desk, doctor, morphine, prescribe, give, register, patient, hospitalId, add, receive } = await newPharmacy();
  const prescription = await prescribe([{ medicineId: morphine.id, name: 'Morphine 10 mg', quantity: 10 }]);
  const without = { lines: [{ medicineId: morphine.id, quantity: 1 }], consultationId: undefined, patientId: patient.id };
  assert.equal((await give(prescription, 1, without)).code, 'NEEDS_PRESCRIPTION');
  assert.equal((await give(prescription, 10, { receiverName: '' })).status, 400);
  assert.equal((await give(prescription, 10, { witnessId: undefined })).code, 'WITNESS_NEEDED');
  assert.equal((await give(prescription, 10, { witnessId: pharmacistId })).code, 'WITNESS_NEEDED', 'not oneself');
  assert.equal((await give(prescription, 10, { witnessId: clerkId })).code, 'WRONG_WITNESS', 'not just anyone');
  assert.equal((await give(prescription, 10, { witnessPassword: 'a guess' })).code, 'WRONG_WITNESS');
  assert.equal(await prisma.auditEntry.count({ where: { hospitalId, text: 'Wrong password as a witness' } }), 1);

  const other = await add({ name: 'Pethidine' });
  await receive(other.id, 5);
  assert.equal((await give(prescription, 1, { lines: [{ medicineId: other.id, prescribedId: prescription.medicines[0].id, quantity: 1 }] })).code, 'NOT_AS_PRESCRIBED');

  const given = await give(prescription, 10);
  assert.equal(given.status, 201, given.message);
  assert.ok(!JSON.stringify(await prisma.auditEntry.findMany({ where: { hospitalId } })).includes(PASSWORD));
  const { opening, onShelf, entries } = await register();
  assert.deepEqual([opening, onShelf], [0, 40]);
  assert.deepEqual(entries.map((entry) => [entry.change, entry.quantity, entry.balance, entry.witness]), [['RECEIVED', 50, 50, null], ['GIVEN_OUT', -10, 40, 'Nurse Witness']]);
  const { patient: who, prescribedBy, receiverName, receiverIdNo, recordedBy } = entries[1];
  assert.deepEqual([who.name, prescribedBy, receiverName, receiverIdNo, recordedBy], ['In Pain', 'Dr Prescriber', 'Her brother', '12-34', 'Pharma One']);

  for (const me of [desk, doctor.me]) assert.equal((await me.get(`/hospital/pharmacy/controlled/${morphine.id}`)).status, 403);
  await assert.rejects(prisma.controlledEntry.updateMany({ where: { medicineId: morphine.id }, data: { balance: 41 } }));
  await assert.rejects(prisma.controlledEntry.deleteMany({ where: { medicineId: morphine.id } }));
});

test('counting, writing off and taking back are witnessed, and the balance holds over all batches', async () => {
  const { pharmacist, morphine, prescribe, give, register, receive, witness } = await newPharmacy();
  await receive(morphine.id, 30, 'M0', '2034-01-01');
  const { batches } = (await pharmacist.get(`/hospital/pharmacy/medicines/${morphine.id}`)).medicine;
  const [first, second] = batches; // M0 expires first
  const off = (more) => pharmacist.post(`/hospital/pharmacy/stock/${first.id}/write-off`, { kind: 'DAMAGED', quantity: 2, reason: 'Broken', requestKey: key(), ...more });
  assert.equal((await off()).code, 'WITNESS_NEEDED');
  assert.equal((await off(witness)).isApproved, true);
  const count = (more) => pharmacist.post(`/hospital/pharmacy/stock/${second.id}/correct`, { counted: 49, expected: 50, reason: 'Counted', ...more });
  assert.equal((await count()).code, 'WITNESS_NEEDED');
  assert.equal((await count(witness)).status, 200);

  const prescription = await prescribe([{ medicineId: morphine.id, name: 'Morphine 10 mg', quantity: 30 }]);
  const { bill } = await give(prescription, 30); // 28 from one batch and 2 from the other
  const back = (more) => pharmacist.post(`/hospital/pharmacy/bills/${bill.id}/return`, { method: 'CASH', requestKey: key(), backToStock: true, reason: 'Not needed', ...more });
  assert.equal((await back()).code, 'WITNESS_NEEDED');
  assert.equal((await back(witness)).status, 200);
  const { entries, onShelf } = await register();
  assert.deepEqual(entries.map((entry) => entry.balance), [50, 80, 78, 77, 49, 47, 49, 77]);
  assert.equal(onShelf, 77);
  assert.equal(entries.at(-1).patient.name, 'In Pain');
});

test('several at once: every line continues the one before it', async () => {
  const { pharmacist, morphine, receive, register, witness } = await newPharmacy();
  const { batches: [batch] } = (await pharmacist.get(`/hospital/pharmacy/medicines/${morphine.id}`)).medicine;
  const answers = await Promise.all([
    ...[1, 2, 3].map((n) => receive(morphine.id, n, `N${n}`)),
    ...[1, 2, 3].map((n) => pharmacist.post(`/hospital/pharmacy/stock/${batch.id}/write-off`, { kind: 'DAMAGED', quantity: n, reason: 'x', requestKey: key(), ...witness })),
  ]);
  assert.ok(answers.every((answer) => answer.status < 300), answers.map((answer) => answer.message).join());
  const { entries, onShelf } = await register();
  let balance = 0;
  for (const entry of entries) {
    balance += entry.quantity;
    assert.equal(entry.balance, balance);
  }
  assert.equal(onShelf, 50);
});

test('unless the admin allows it they are not given out, and their stock works as before', async () => {
  const { admin, pharmacist, morphine, prescribe, give, register } = await newPharmacy({ isOn: false });
  const prescription = await prescribe([{ medicineId: morphine.id, name: 'Morphine 10 mg', quantity: 10 }]);
  assert.equal((await give(prescription, 10)).code, 'CONTROLLED');
  assert.equal((await pharmacist.put('/hospital/pharmacy/controlled', { givesControlled: true })).status, 403);
  const { batches: [batch] } = (await pharmacist.get(`/hospital/pharmacy/medicines/${morphine.id}`)).medicine;
  assert.equal((await writeOff(pharmacist, admin, batch.id, { quantity: 5 })).status, 200);
  const { entries } = await register();
  assert.deepEqual([entries.length, entries[1].recordedBy, entries[1].witness], [2, 'Pharma One', 'Asha Rai'], 'the register is kept all the same');
  assert.equal((await admin.put('/hospital/pharmacy/controlled', { givesControlled: true })).givesControlled, true);
  assert.equal((await give(prescription, 10)).status, 201);
});

test('a colleague’s password can’t be tried out', async () => {
  const { pharmacist, morphine, nurseId } = await newPharmacy();
  const { batches: [batch] } = (await pharmacist.get(`/hospital/pharmacy/medicines/${morphine.id}`)).medicine;
  const guess = (n) => pharmacist.post(`/hospital/pharmacy/stock/${batch.id}/write-off`, { kind: 'DAMAGED', quantity: 1, reason: 'x', requestKey: key(), witnessId: nurseId, witnessPassword: `guess-${n}` });
  for (let n = 0; n < 10; n += 1) assert.equal((await guess(n)).code, 'WRONG_WITNESS');
  assert.equal((await guess(10)).status, 429);
});
