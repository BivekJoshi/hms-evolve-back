import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { SURGERY_CHECKS } from '../src/config/surgeryChecks.js';
import prisma from '../src/lib/prisma.js';
import { sharesFile } from '../src/services/hospital/doctorShare.service.js';
import { calculateBill, discountPart } from '../src/utils/billMath.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** The doctors' share of the fees. Every amount here was worked out by hand. */

before(startApp);
after(stopApp);

const HR = '/hospital/hr';
const key = () => crypto.randomUUID();
const pay = (expectedTotal, more) => ({ method: 'CASH', requestKey: key(), expectedTotal, ...more });
const JOB = { jobTitle: 'Doctor', kind: 'PART_TIME', joinedOn: '2020-01-01' };
const OCTOBER = { from: '2026-10-01', to: '2026-10-31' };
const NOVEMBER = { from: '2026-11-01', to: '2026-11-30' };
const ALWAYS = '2020-01-01';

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

/** Bills never change, so the only way to an earlier month is behind their back. */
async function moveInTime(table, id, at) {
  const [name, column] = { bills: ['bills', 'id'], refunds: ['refunds', 'bill_id'] }[table];
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`ALTER TABLE ${name} DISABLE TRIGGER ${name}_are_final`),
    prisma.$executeRawUnsafe(`UPDATE ${name} SET created_at = $1::timestamptz AT TIME ZONE 'UTC' WHERE ${column} = $2`, `${at}+05:45`, id),
    prisma.$executeRawUnsafe(`ALTER TABLE ${name} ENABLE TRIGGER ${name}_are_final`),
  ]);
}

/** Rai comes for a few hours and has only a share; Thapa has a salary of 60,000 and a share. */
async function newClinic({ terms = { visit: 40, service: 50 } } = {}) {
  const { admin, hospitalId } = await newHospital();
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const { me: accountant } = await newStaff(admin, 'ACCOUNTANT');
  const rai = await newDoctor(admin, { consultationFee: 500, name: 'Rai' });
  const thapa = await newDoctor(admin, { consultationFee: 500, name: 'Thapa' });
  const person = (doctor) => `${HR}/people/${doctor.id}`;
  const setTerms = (doctor, values, effectiveFrom = ALWAYS) => admin.post(`${person(doctor)}/share-terms`, { effectiveFrom, ...values });
  for (const doctor of [rai, thapa]) await must(admin.put(`${person(doctor)}/job`, JOB));
  await must(admin.post(`${person(thapa)}/salaries`, { basis: 'MONTHLY', effectiveFrom: ALWAYS, amount: 60000, lines: [{ name: 'Tax', kind: 'DEDUCTION', isPercent: true, amount: 10 }] }));
  if (terms) for (const doctor of [rai, thapa]) await must(setTerms(doctor, terms));
  const { service: dressing } = await must(admin.post('/hospital/services', { name: 'Dressing', price: 333.33 }));
  const patient = await newPatient(desk, { name: 'Sita' });

  /** A visit that was paid `at`, and is over unless `isOpen`. Answers with its bill. */
  const visit = async (doctor, { at = '2026-11-10T10:00:00', total = 500, isOpen = false, who = patient, by = admin, ...payment } = {}) => {
    const { appointment } = await must(by.post('/hospital/appointments/walk-in', { ...HERE, patientId: who.id, doctorId: doctor.id, payment: pay(total, payment) }));
    if (!isOpen) await must(doctor.me.post(`/hospital/appointments/${appointment.id}/complete`));
    if (at) await moveInTime('bills', appointment.paidBill.id, at);
    return { ...appointment.paidBill, appointmentId: appointment.id };
  };
  const refund = async (billId, at) => {
    await must(admin.post(`/hospital/bills/${billId}/refund`, { reason: 'Wrong', method: 'CASH' }));
    if (at) await moveInTime('refunds', billId, at);
  };
  const run = async ({ from, to }) => (await must(accountant.post(`${HR}/payroll`, { fromDay: from, toDay: to, requestKey: key() }))).payroll;
  const act = (what, id, body) => accountant.post(`${HR}/payroll/${id}/${what}`, body);
  const finish = async (id) => (await must(act('finish', id))).payroll;
  const statement = async (doctor, query) => (await must(accountant.get(`${person(doctor)}/share?${new URLSearchParams(query)}`))).statement;
  const slipOf = (payroll, doctor) => payroll.payslips.find((slip) => slip.userId === doctor.id);
  const shareIn = (payroll, doctor) => slipOf(payroll, doctor)?.lines.find((line) => line.isShare)?.amount ?? null;
  return { admin, hospitalId, desk, accountant, rai, thapa, person, setTerms, dressing, patient, visit, refund, run, act, finish, statement, slipOf, shareIn };
}

const figures = ({ lines }) => lines.map((line) => [line.day, line.kind, line.amount, line.discount, line.basis, line.percent, line.share]);
const shares = ({ lines }) => lines.map((line) => line.share);

test('the parts of a discount add up to it, and by kind to what the tax was worked out on', () => {
  const amounts = [33.33, 33.33, 33.34, 0.01, 199.99, 7];
  const subtotal = amounts.reduce((sum, amount) => sum + Math.round(amount * 100), 0);
  for (const discount of [1, 333, 10_001, subtotal]) {
    let before = 0;
    const parts = amounts.map((rupees) => {
      const amount = Math.round(rupees * 100);
      const part = discountPart({ amount, before, subtotal, discount });
      before += amount;
      assert.ok(Math.abs(part - (discount * amount) / subtotal) <= 1);
      return part;
    });
    assert.equal(parts.reduce((sum, part) => sum + part, 0), discount);
  }
  const lines = [{ kind: 'LAB', quantity: 1, unitPrice: 33.33 }, { kind: 'CONSULTATION', quantity: 1, unitPrice: 500 }];
  // 100 off 533.33: 93.75 on the visit, 6.25 on the test
  assert.equal(calculateBill(lines, [{ name: 'T', appliesTo: 'CONSULTATION', ratePercent: 10 }], 100).taxTotal, 40.63);
  assert.equal(discountPart({ amount: 50000, before: 0, subtotal: 53333, discount: 10000 }), 9375);
});

test('terms: up to two decimals, from 0 to 100, from a day on, and only for those who do the work', async () => {
  const { admin, accountant, desk, rai, setTerms, person } = await newClinic({ terms: null });
  assert.deepEqual((await must(admin.get(person(rai)))).person.shareTerms, []);
  for (const visit of [-1, 100.01, 'half', null === 0]) assert.equal((await setTerms(rai, { visit })).status, 400);
  assert.equal((await setTerms(rai, {})).status, 400); // nothing entered
  assert.equal((await setTerms(rai, { visit: 40 }, '2026-13-01')).status, 400);
  await must(setTerms(rai, { visit: 33.33, operation: '100', service: 0 }));
  await must(setTerms(rai, { visit: 33.33, operation: 100 })); // pressed twice
  const { person: seen } = await must(setTerms(rai, { visit: '' }, '2026-11-15')); // none any more
  assert.deepEqual(seen.shareTerms.map((row) => [row.effectiveFrom, row.visit, row.operation, row.service]), [['2026-11-15', 0, 0, 0], [ALWAYS, 33.33, 100, 0]]);
  await assert.rejects(prisma.doctorShareTerms.updateMany({ data: { visit: 99 } }), /cannot be changed/);

  const nurse = await newStaff(admin, 'NURSE');
  await must(admin.put(`${HR}/people/${nurse.id}/job`, JOB));
  assert.equal((await setTerms(nurse, { visit: 10 })).status, 400);
  const jobless = await newDoctor(admin);
  assert.match((await setTerms(jobless, { visit: 10 })).message, /job first/);
  const reporter = await newStaff(admin, 'RADIOGRAPHER');
  await must(admin.put(`${HR}/people/${reporter.id}/job`, JOB));
  const { person: radiographer } = await must(setTerms(reporter, { visit: 20, examination: 15.5 }));
  assert.deepEqual([radiographer.shareTerms[0].visit, radiographer.shareTerms[0].examination], [0, 15.5]);

  for (const other of [desk, accountant, rai.me]) assert.equal((await other.post(`${person(rai)}/share-terms`, { effectiveFrom: ALWAYS, visit: 90 })).status, 403);
});

test('visits: before tax, less the discount, on the day the bill was paid, and only once they are over', async () => {
  const { admin, rai, desk, dressing, visit, refund, statement, thapa, setTerms } = await newClinic();
  await must(admin.post('/hospital/tax-rules', { name: 'Health tax', ratePercent: 5 }));
  // 500 + 333.33 = 833.33, 100 off: 60.00 of it on the visit, 40.00 on the dressing. Tax 5% of 733.33 = 36.67.
  await visit(rai, { at: '2026-11-10T10:00:00', total: 770, services: [{ serviceId: dressing.id, carriedOutById: rai.id }], discount: 100, discountReason: 'Neighbour' });
  assert.deepEqual(figures(await statement(rai, NOVEMBER)), [
    ['2026-11-10', 'VISIT', 500, -60, 440, 40, 176],
    ['2026-11-10', 'SERVICE', 333.33, -40, 293.33, 50, 146.67],
  ]);
  // Midnight in Nepal is 18:15 the day before in UTC.
  await visit(rai, { at: '2026-10-31T23:59:59', total: 525 });
  await visit(rai, { at: '2026-11-01T00:00:00', total: 525 });
  await visit(rai, { at: '2026-11-30T23:59:59', total: 525 });
  await visit(rai, { at: '2026-12-01T00:00:00', total: 525 });
  assert.deepEqual((await statement(rai, NOVEMBER)).lines.map((line) => line.day), ['2026-11-01', '2026-11-10', '2026-11-10', '2026-11-30']);
  assert.deepEqual((await statement(rai, OCTOBER)).lines.map((line) => line.day), ['2026-10-31']);

  // Paid, but nobody has seen the patient yet; and one who saw nobody at all
  const waiting = await visit(rai, { at: '2026-10-05T10:00:00', total: 525, isOpen: true });
  const october = await statement(rai, OCTOBER);
  assert.deepEqual([october.lines.length, october.unfinished], [1, 1]);
  await must(rai.me.post(`/hospital/appointments/${waiting.appointmentId}/complete`));
  assert.deepEqual([(await statement(rai, OCTOBER)).lines.length, (await statement(rai, OCTOBER)).unfinished], [2, 0]);

  // Free: nothing. A follow-up: of what it cost.
  await must(admin.put(`/hospital/doctors/${thapa.id}`, { slotMinutes: 15, hours: [], consultationFee: 500, followUpDays: 10, followUpFee: 199.99 }));
  await must(setTerms(thapa, { visit: 33.33 }));
  const other = await newPatient(desk);
  await visit(thapa, { at: '2026-10-07T10:00:00', total: 525, who: other });
  await visit(thapa, { at: '2026-10-08T10:00:00', total: 209.99, who: other });
  await visit(thapa, { at: '2026-10-09T10:00:00', total: 0, who: await newPatient(desk), discount: 500, discountReason: 'Staff' });
  // 199.99 x 33.33% = 66.656667
  assert.deepEqual(figures(await statement(thapa, OCTOBER)), [['2026-10-07', 'VISIT', 500, 0, 500, 33.33, 166.65], ['2026-10-08', 'VISIT', 199.99, 0, 199.99, 33.33, 66.66]]);

  // Seen by one doctor, refunded, and seen by another on a new bill: each has their own.
  const gone = await visit(rai, { at: '2026-10-20T10:00:00', total: 525 });
  await refund(gone.id, '2026-11-02T10:00:00');
  const back = (await statement(rai, NOVEMBER)).lines.find((line) => line.isRefund);
  assert.deepEqual([back.day, back.paidOn, back.basis, back.share], ['2026-11-02', '2026-10-20', -500, -200]);
  // Refunded before anybody was seen: no work, so neither a plus nor a minus
  const never = await visit(rai, { at: '2026-10-21T10:00:00', total: 525, isOpen: true });
  await must(rai.me.post(`/hospital/appointments/${never.appointmentId}/cancel`, {})).catch(() => desk.post(`/hospital/appointments/${never.appointmentId}/cancel`, {}));
  await refund(never.id, '2026-10-22T10:00:00');
  assert.ok(!(await statement(rai, OCTOBER)).lines.some((line) => line.billNo === never.billNo));
});

test('a change of terms in the middle of a month, and one that is backdated', async () => {
  const { rai, visit, setTerms, statement, run, finish, shareIn } = await newClinic();
  await visit(rai, { at: '2026-11-14T23:59:00' });
  await visit(rai, { at: '2026-11-15T00:00:00' });
  await must(setTerms(rai, { visit: 45.5 }, '2026-11-15'));
  assert.deepEqual(shares(await statement(rai, NOVEMBER)), [200, 227.5]);
  const { id } = await run(NOVEMBER);
  assert.equal(shareIn(await finish(id), rai), 427.5);
  // Settled is settled; what comes after counts at the new terms.
  await must(setTerms(rai, { visit: 60 }, '2026-11-10'));
  await must(setTerms(rai, { visit: 70 }, '2026-11-15'));
  await visit(rai, { at: '2026-11-20T10:00:00' });
  const lines = (await statement(rai, NOVEMBER)).lines;
  assert.deepEqual(lines.map((line) => [line.share, line.run?.runNo ?? null]), [[200, 1], [227.5, 1], [350, null]]);
});

/** A stay with an operation, an examination, two dressings by Thapa and a bed, insured for 10%. */
test('the final bill of a stay: surgeon, anaesthetist, examination and services, with insurance, tax and deposit', async () => {
  const { admin, desk, rai, thapa, patient, setTerms, dressing, statement, refund, accountant } = await newClinic();
  const { me: radiology, id: reporterId } = await newStaff(admin, 'RADIOGRAPHER');
  await must(admin.put(`${HR}/people/${reporterId}/job`, JOB));
  await must(admin.post(`${HR}/people/${reporterId}/share-terms`, { effectiveFrom: ALWAYS, examination: 5 }));
  await must(setTerms(rai, { operation: 35.5, service: 50, examination: 12.25 }));
  await must(setTerms(thapa, { anaesthetic: 10, operation: 99, service: 50 }));
  await must(admin.post('/hospital/tax-rules', { name: 'Bed tax', ratePercent: 10, appliesTo: 'BED' }));
  const { wards: [ward] } = await must(admin.post('/hospital/wards', { name: 'Surgical', dailyPrice: 100, bedCount: 1 }));
  const { room } = await must(admin.post('/hospital/theatre/rooms', { name: 'Theatre' }));
  const { service: operation } = await must(admin.post('/hospital/services', { name: 'Appendix operation', price: 20000 }));
  const { study } = await must(admin.post('/hospital/imaging/studies', { name: 'Ultrasound, belly', kind: 'ULTRASOUND', price: 1500 }));
  const { study: chest } = await must(admin.post('/hospital/imaging/studies', { name: 'Chest X-ray', kind: 'XRAY', price: 700 }));
  const { insurer } = await must(admin.post('/hospital/insurers', { name: 'Board', kind: 'PRIVATE', claimedBy: 'PATIENT', discountPercent: 10 }));
  const { insurances: [insurance] } = await must(desk.post(`/hospital/patients/${patient.id}/insurance`, { insurerId: insurer.id, memberNo: '1' }));
  await must(desk.post(`/hospital/deposits/${patient.id}`, { method: 'CASH', requestKey: key(), treatment: 5000 }));

  const { admission } = await must(desk.post('/hospital/admissions', { patientId: patient.id, doctorId: rai.id, bedId: ward.beds[0].id }));
  const stay = `/hospital/admissions/${admission.id}`;
  const { surgery } = await must(rai.me.post('/hospital/theatre/surgeries', { admissionId: admission.id, operation: 'Appendicectomy', roomId: room.id, surgeonId: rai.id, anaesthetistId: thapa.id, serviceId: operation.id, startsAt: new Date().toISOString(), minutes: 60, requestKey: key() }));
  for (const step of ['SIGN_IN', 'TIME_OUT', 'SIGN_OUT']) await must(rai.me.post(`/hospital/theatre/surgeries/${surgery.id}/checks`, { step, confirmed: SURGERY_CHECKS[step].map(([name]) => name) }));
  await must(rai.me.post(`/hospital/theatre/surgeries/${surgery.id}/back-on-ward`));
  const { admission: { care: { imagingOrders: [order] } } } = await must(rai.me.post(`${stay}/imaging-orders`, { studyIds: [study.id, chest.id] }));
  const scan = async (name, report) => {
    const url = `/hospital/imaging/orders/${order.id}/studies/${order.studies.find((item) => item.name === name).id}`;
    await must(radiology.post(`${url}/pictures`, {}));
    return must(radiology.put(`${url}/report`, { findings: 'Swollen', impression: 'Appendicitis', ...report }));
  };
  assert.deepEqual((await must(radiology.get('/hospital/imaging/readers'))).doctors.map((doctor) => doctor.name), ['Rai', 'Thapa']);
  assert.equal((await radiology.put(`/hospital/imaging/orders/${order.id}/studies/${order.studies[0].id}/report`, { findings: 'x', impression: 'x', readById: reporterId })).status, 400);
  const typed = await scan('Ultrasound, belly', { readById: rai.id }); // the radiographer typed it, Rai read it
  assert.equal(typed.order.studies.find((item) => item.name === 'Ultrasound, belly').report.readBy, 'Rai');
  await scan('Chest X-ray'); // and wrote this one themself

  // 'Carried out by': two by Thapa, one by nobody, one first by Rai and then put right
  const charge = async (carriedOutById, quantity) => (await must(desk.post(`${stay}/charges`, { serviceId: dressing.id, quantity, carriedOutById, requestKey: key() }))).admission.charges[0];
  await charge(thapa.id, 1);
  const nobody = await charge(null, 1);
  assert.deepEqual([nobody.carriedOutBy, nobody.isOperation], [null, false]);
  const wrong = await charge(rai.id, 1);
  const byDoctor = `${stay}/charges/${wrong.id}/doctor`;
  assert.match((await desk.put(byDoctor, { doctorId: thapa.id })).message, /why/);
  const { admission: right } = await must(desk.put(byDoctor, { doctorId: thapa.id, reason: 'Rai was away' }));
  const [change] = right.charges[0].doctorChanges;
  assert.deepEqual([right.charges[0].carriedOutBy.name, change.before, change.doctor, change.reason], ['Thapa', 'Rai', 'Thapa', 'Rai was away']);
  const cut = right.charges.find((item) => item.isOperation);
  await refused(desk.put(`${stay}/charges/${cut.id}/doctor`, { doctorId: thapa.id }), 'IS_OPERATION');
  assert.equal((await rai.me.put(byDoctor, { doctorId: rai.id, reason: 'Mine' })).status, 403);

  // 20000 + 3 x 333.33 + 1500 + 700 + 100 = 23299.99, 10% off = 2330.00, bed tax 9.00
  await must(rai.me.post(`${stay}/summary`, { diagnosis: 'Appendicitis', editor: key() }));
  const payment = (total) => ({ payment: pay(total, { insuranceId: insurance.id, fromDeposit: 5000 }) });
  const { bill } = await must(desk.post(`${stay}/discharge`, payment(20978.99)));
  assert.deepEqual([bill.discount, bill.taxTotal], [2330, 9]);
  assert.deepEqual(bill.lines.filter((line) => line.kind === 'SERVICE').map((line) => [line.quantity, line.amount, line.carriedOutBy?.name ?? null]), [[1, 20000, null], [2, 666.66, 'Thapa'], [1, 333.33, null]]);
  assert.ok(!JSON.stringify(bill).includes('Ultrasound'));

  await moveInTime('bills', bill.id, '2026-11-28T10:00:00');
  const forRai = await statement(rai, NOVEMBER);
  // Operation 20000 - 2000 = 18000 x 35.5%; ultrasound 1500 - 150 = 1350 x 12.25% = 165.375
  assert.deepEqual(figures(forRai).map((row) => row.slice(1)), [['OPERATION', 20000, -2000, 18000, 35.5, 6390], ['EXAMINATION', 1500, -150, 1350, 12.25, 165.38]]);
  assert.deepEqual(forRai.lines.map((line) => line.what), ['Appendix operation', null]); // no examination for the accountant
  assert.deepEqual(forRai.totals, { cameIn: 19350, share: 6555.38, refunds: 0, settled: 0, open: 6555.38 });
  // 666.66 less 66.67 = 599.99 x 50% = 299.995
  assert.deepEqual(figures(await statement(thapa, NOVEMBER)).map((row) => row.slice(1)), [['ANAESTHETIC', 20000, -2000, 18000, 10, 1800], ['SERVICE', 666.66, -66.67, 599.99, 50, 300]]);
  assert.deepEqual(shares(await statement({ id: reporterId }, NOVEMBER)), [31.5]); // 700 - 70 = 630 x 5%

  // Refunded and made again: the correction is still there, and there is one operation, not two.
  await refund(bill.id, '2026-11-29T10:00:00');
  const { bill: again } = await must(desk.post(`${stay}/discharge`, payment(20978.99)));
  await moveInTime('bills', again.id, '2026-11-30T10:00:00');
  const both = await statement(thapa, NOVEMBER);
  assert.deepEqual(shares(both), [1800, 300, -1800, -300, 1800, 300]);
  assert.deepEqual([both.totals.share, both.totals.refunds, both.totals.cameIn], [2100, -2100, 18599.99]);

  const { shares: all } = await must(accountant.get(`${HR}/shares?${new URLSearchParams(NOVEMBER)}`));
  assert.equal(all.doctors.length, 3);
  assert.equal(all.totals.share, 8686.88); // 6555.38 + 2100 + 31.50
});

test('paid with the payroll: a line of its own, settled once, refunds in the next one, and the books agree', async () => {
  const { admin, accountant, rai, thapa, visit, refund, statement, run, act, finish, slipOf, shareIn, person } = await newClinic();
  const first = await visit(rai);
  await visit(rai, { at: '2026-11-12T10:00:00' });
  await visit(thapa);

  const draft = await run(NOVEMBER);
  assert.deepEqual(draft.leftOut, []);
  assert.deepEqual(slipOf(draft, rai).lines, [{ name: 'Share of fees', kind: 'EARNING', isShare: true, amount: 400 }]);
  assert.deepEqual([slipOf(draft, rai).rate, slipOf(draft, rai).net], [0, 400]);
  // The tax of 10% is of the basic pay, as for every other earning on top of it.
  assert.deepEqual([slipOf(draft, thapa).gross, slipOf(draft, thapa).deductions, slipOf(draft, thapa).net], [60200, 6000, 54200]);
  assert.equal((await must(accountant.put(`${HR}/payroll/${draft.id}/people/${rai.id}`, { extras: [{ name: 'Tax on the share', kind: 'DEDUCTION', amount: 60 }] }))).payroll.payslips.find((slip) => slip.userId === rai.id).net, 340);

  // One more bill while the draft lies there: it is shown first.
  await visit(rai, { at: '2026-11-30T23:59:59' });
  await refused(act('finish', draft.id), 'TOTAL_CHANGED');
  const [one, two] = await Promise.all([act('finish', draft.id), act('finish', draft.id)]);
  assert.deepEqual([one.status, two.status], [200, 200]);
  assert.equal(await prisma.doctorShareLine.count({ where: { runId: draft.id } }), 4);
  const settled = await statement(rai, { payrollId: draft.id });
  assert.deepEqual([settled.run.status, settled.totals.share, settled.totals.settled], ['FINAL', 600, 600]);
  await assert.rejects(prisma.doctorShareLine.updateMany({ data: { share: 1 } }), /only closed once/);

  // In the books: what everybody earned is a cost, and both sides agree.
  const { report } = await must(accountant.get('/hospital/accounts/trial-balance'));
  assert.equal(report.totals.debit, report.totals.credit);
  assert.equal(report.rows.find((row) => row.role === 'SALARIES').debit, 60200 + 600);
  assert.equal(report.rows.find((row) => row.role === 'SALARIES_OWED').credit, 54200 + 540);

  // Later: a refund of the first bill, a late line in the paid month, and new work
  await refund(first.id, '2026-12-03T10:00:00');
  await visit(rai, { at: '2026-11-29T10:00:00' });
  await visit(rai, { at: '2026-12-02T10:00:00' });
  const december = await run({ from: '2026-12-01', to: '2026-12-31' });
  assert.equal(shareIn(december, rai), 200); // 200 + 200 - 200
  const lines = (await statement(rai, { payrollId: december.id })).lines;
  assert.deepEqual(lines.map((line) => [line.day, line.share]), [['2026-11-29', 200], ['2026-12-02', 200], ['2026-12-03', -200]]);
  await finish(december.id);
  assert.equal((await statement(rai, { from: '2026-11-01', to: '2026-12-31' })).totals.open, 0);

  // A finished payroll that is cancelled gives its lines back, as they were.
  await must(act('cancel', draft.id, { reason: 'Wrong tax' }));
  await must(admin.post(`${person(rai)}/share-terms`, { effectiveFrom: ALWAYS, visit: 10, service: 10 }));
  const again = await run(NOVEMBER);
  // First bill: its refund was settled at 40%, so it counts at 40%: 200. The others at the terms of today: 2 x 50.
  assert.equal(shareIn(again, rai), 300);
  assert.equal((await statement(rai, { payrollId: draft.id })).totals.share, 600); // what it had been
  await finish(again.id);
  const open = await prisma.doctorShareLine.groupBy({ by: ['billLineId', 'kind', 'isRefund'], where: { releasedAt: null }, _count: true });
  assert.ok(open.every((row) => row._count === 1));
});

test('two payrolls at once never pay the same line twice', async () => {
  const { rai, visit, run, act, statement } = await newClinic();
  await visit(rai, { at: '2026-10-10T10:00:00' });
  await visit(rai, { at: '2026-11-10T10:00:00' });
  const [october, november] = [await run(OCTOBER), await run(NOVEMBER)]; // both show October's
  const answers = await Promise.all([act('finish', october.id), act('finish', november.id)]);
  for (const [index, { id }] of [october, november].entries()) if (answers[index].status === 409) await must(act('finish', id));
  const { lines, totals } = await statement(rai, { from: '2026-10-01', to: '2026-11-30' });
  assert.deepEqual([lines.length, totals.settled, totals.open], [2, 400, 0]);
  assert.equal(await prisma.doctorShareLine.count({ where: { doctorId: rai.id } }), 2);
});

test('less than nothing after refunds: it waits, no salary is touched, and the next work is set off against it', async () => {
  const { rai, thapa, visit, refund, run, finish, shareIn, slipOf, statement } = await newClinic();
  const bills = [await visit(rai, { at: '2026-10-10T10:00:00' }), await visit(thapa, { at: '2026-10-10T10:00:00' })];
  await finish((await run(OCTOBER)).id);
  for (const bill of bills) await refund(bill.id, '2026-11-05T10:00:00');
  const november = await run(NOVEMBER);
  assert.equal(slipOf(november, rai), undefined); // no salary, nothing to pay
  assert.deepEqual([shareIn(november, thapa), slipOf(november, thapa).net], [null, 54000]);
  assert.deepEqual(november.shareWaits.map((row) => [row.name, row.amount]), [['Rai', -200], ['Thapa', -200]]);
  await finish(november.id);
  assert.equal((await statement(rai, NOVEMBER)).totals.open, -200);
  for (let i = 0; i < 2; i += 1) await visit(rai, { at: '2026-12-01T10:00:00' });
  const december = await run({ from: '2026-12-01', to: '2026-12-31' });
  assert.equal(shareIn(december, rai), 200); // 400 - 200
  assert.deepEqual(december.shareWaits.map((row) => row.name), ['Thapa']);
});

test('who has left, or is switched off, still gets what is open', async () => {
  const { admin, rai, person, visit, run, finish, shareIn, slipOf } = await newClinic();
  await visit(rai, { at: '2026-11-03T10:00:00' });
  await must(admin.put(`${person(rai)}/job`, { ...JOB, leftOn: '2026-10-15' }));
  await must(admin.patch(`/hospital/staff/${rai.id}`, { isActive: false }));
  const november = await run(NOVEMBER);
  assert.deepEqual([shareIn(november, rai), slipOf(november, rai).employedDays, slipOf(november, rai).person.isActive], [200, 0, false]);
  await finish(november.id);
  assert.equal(shareIn(await run({ from: '2026-12-01', to: '2026-12-31' }), rai), null);
});

test('a service sold at the desk: named, corrected with a trace, until the payroll of the month is finished', async () => {
  const { admin, desk, accountant, rai, thapa, dressing, patient, run, finish, statement } = await newClinic();
  const other = await newHospital();
  const foreign = await newDoctor(other.admin);
  const off = await newDoctor(admin);
  await must(admin.patch(`/hospital/staff/${off.id}`, { isActive: false }));
  const sell = (carriedOutById) => desk.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: dressing.id, quantity: 1, carriedOutById }], ...pay(333.33) });
  for (const id of [foreign.id, off.id, 'x', 0, -1]) assert.equal((await sell(id)).status, 400);
  assert.ok((await must(desk.get('/hospital/billing-options'))).doctors.every((doctor) => [rai.id, thapa.id].includes(doctor.id)));

  const { bill } = await must(sell());
  await moveInTime('bills', bill.id, '2026-11-10T10:00:00');
  const url = `/hospital/bills/${bill.id}/lines/${bill.lines[0].id}/doctor`;
  assert.equal((await desk.put(url, { doctorId: foreign.id })).status, 400);
  assert.equal((await other.admin.put(url, { doctorId: foreign.id })).status, 404);
  assert.equal((await rai.me.put(url, { doctorId: rai.id })).status, 403);
  await must(desk.put(url, { doctorId: rai.id })); // forgotten, so no reason is needed
  const { bill: put } = await must(accountant.put(url, { doctorId: thapa.id, reason: 'It was Thapa' }));
  assert.deepEqual(put.lines[0].doctorChanges.map((change) => [change.before, change.doctor, change.reason]), [['Rai', 'Thapa', 'It was Thapa'], [null, 'Rai', null]]);
  assert.deepEqual([(await statement(rai, NOVEMBER)).lines.length, shares(await statement(thapa, NOVEMBER))], [0, [166.67]]);
  await assert.rejects(prisma.workDoctorChange.deleteMany(), /cannot be changed/);

  await finish((await run(NOVEMBER)).id);
  await refused(desk.put(url, { doctorId: rai.id, reason: 'No, Rai' }), 'PAYROLL_FINISHED');
  assert.deepEqual(shares(await statement(thapa, NOVEMBER)), [166.67]);
});

test('a package, and a bill in the emergency department', async () => {
  const { admin, desk, rai, dressing, patient, setTerms, statement } = await newClinic({ terms: null });
  await must(setTerms(rai, { visit: 1, emergency: 30, examination: 20, service: 10 }));
  const { me: radiology } = await newStaff(admin, 'RADIOGRAPHER');
  const { study } = await must(admin.post('/hospital/imaging/studies', { name: 'Chest X-ray', kind: 'XRAY', price: 500 }));
  const { study: head } = await must(admin.post('/hospital/imaging/studies', { name: 'A head scan', kind: 'CT', price: 166.67 }));
  const { package: check } = await must(admin.post('/hospital/packages', { name: 'Check-up', price: 750, studyIds: [study.id, head.id], services: [{ serviceId: dressing.id, quantity: 1 }] }));
  const { bill, sale } = await must(desk.post('/hospital/packages/sales', { patientId: patient.id, packageId: check.id, seenAt: check.updatedAt, payment: pay(750) }));
  const scan = async (id) => {
    const { order } = await must(radiology.get(`/hospital/imaging/orders/${id}`));
    for (const { id: studyId } of order.studies) {
      await must(radiology.post(`/hospital/imaging/orders/${id}/studies/${studyId}/pictures`, {}));
      await must(radiology.put(`/hospital/imaging/orders/${id}/studies/${studyId}/report`, { findings: 'Clear', impression: 'Clear', readById: rai.id }));
    }
  };
  assert.equal(sale.imaging.count, 2);
  await moveInTime('bills', bill.id, '2026-11-10T10:00:00');
  assert.equal((await statement(rai, NOVEMBER)).lines.length, 0); // not reported yet
  await scan((await prisma.imagingOrder.findFirst({ where: { patientId: patient.id } })).id);
  // Three things for 1000, sold for 750: a quarter off each. The dressing was nobody's.
  assert.deepEqual(figures(await statement(rai, NOVEMBER)).map((row) => row.slice(2)).sort((a, b) => a[0] - b[0]), [[166.67, -41.67, 125, 20, 25], [500, -125, 375, 20, 75]]);

  const { visit } = await must(desk.post('/hospital/emergency', { patientId: (await newPatient(desk)).id, cameBy: 'WALKED', complaint: 'Fell', requestKey: key() }));
  const { visit: taken } = await must(rai.me.post(`/hospital/emergency/${visit.id}/take`, {}));
  await must(rai.me.post(`/hospital/appointments/${taken.appointmentId}/imaging-orders`, { studyIds: [study.id] }));
  await must(rai.me.put(`/hospital/appointments/${taken.appointmentId}/consultation`, { diagnosis: 'Bruise', finish: true }));
  const { bill: paid } = await must(desk.post(`/hospital/emergency/${visit.id}/bill`, { payment: pay(1000) }));
  await moveInTime('bills', paid.id, '2026-10-10T10:00:00');
  await scan((await prisma.imagingOrder.findFirst({ where: { appointmentId: taken.appointmentId } })).id);
  assert.deepEqual(figures(await statement(rai, OCTOBER)).map((row) => row.slice(1)), [['EMERGENCY', 500, 0, 500, 30, 150], ['EXAMINATION', 500, 0, 500, 20, 100]]);
});

test('who sees what: a doctor only their own, and names only of their own patients', async () => {
  const { admin, hospitalId, desk, accountant, rai, thapa, person, dressing, visit, run, finish } = await newClinic();
  const { me: nurse } = await newStaff(admin, 'NURSE');
  await visit(rai);
  await visit(thapa);
  const stranger = await newPatient(desk, { name: 'Gita' });
  // Put down to Rai, who has never seen her
  const { bill } = await must(desk.post('/hospital/bills', { patientId: stranger.id, services: [{ serviceId: dressing.id, quantity: 1, carriedOutById: rai.id }], ...pay(333.33) }));
  await moveInTime('bills', bill.id, '2026-11-11T10:00:00');

  const query = `?${new URLSearchParams(NOVEMBER)}`;
  const { statement: own } = await must(rai.me.get(`${HR}/me/share${query}`));
  assert.deepEqual(own.lines.map((line) => [line.kind, line.patient?.name ?? null, line.what, line.billId]), [['VISIT', 'Sita', null, null], ['SERVICE', null, 'Dressing', null]]);
  assert.ok(!JSON.stringify(own).includes('Gita') && !JSON.stringify(own).includes('Thapa'));
  assert.equal((await must(nurse.get(`${HR}/me/share`))).statement, null);
  for (const me of [rai.me, desk, nurse]) {
    for (const path of ['/shares', '/shares/file', `/people/${thapa.id}/share`]) assert.equal((await me.get(`${HR}${path}${query}`)).status, 403);
  }
  const { shares: all } = await must(accountant.get(`${HR}/shares${query}`));
  assert.deepEqual(all.doctors.map((doctor) => [doctor.name, doctor.totals.share]), [['Rai', 366.67], ['Thapa', 200]]);

  // Of the payrolls only the finished ones they are in
  const draft = await run(NOVEMBER);
  assert.equal((await rai.me.get(`${HR}/me/share?payrollId=${draft.id}`)).status, 404);
  await finish(draft.id);
  assert.equal((await must(rai.me.get(`${HR}/me/share?payrollId=${draft.id}`))).statement.totals.share, 366.67);
  assert.equal((await accountant.get(`${person(rai)}/share?payrollId=999999`)).status, 404);
  for (const wrong of ['?from=2026-11-30&to=2026-11-01', '?from=2020-01-01&to=2026-11-01']) assert.equal((await accountant.get(`${HR}/shares${wrong}`)).status, 400);

  const { name, text } = await sharesFile({ hospitalId, role: 'ACCOUNTANT' }, NOVEMBER);
  assert.equal(name, 'share-of-fees-2026-11-01-to-2026-11-30.csv');
  const rows = text.trim().split('\r\n').map((row) => row.split(','));
  assert.deepEqual(rows[1].slice(0, 3).concat(rows[1].slice(6, 8), rows[1].slice(9)), ['Rai', '2026-11-10', 'Bill', 'Sita', 'Visit', '500', '0', '500', '40', '200', '1']);
  assert.equal(rows.length, 4);
  assert.equal((await sharesFile({ hospitalId, role: 'ACCOUNTANT' }, { ...NOVEMBER, staffId: String(thapa.id) })).text.trim().split('\r\n').length, 2);
  await accountant.get(`${HR}/shares/file${query}`).catch(() => {}); // a file, not JSON
  const { rows: opened } = await must(admin.get('/hospital/audit?kind=OPENED'));
  assert.deepEqual(opened.map((row) => row.text), ['Downloaded the shares of the fees']);
});

test('an emergency taken over after the notes were signed: the visit stays with who signed them, also when it is refunded', async () => {
  const { desk, rai, thapa, statement, refund } = await newClinic({ terms: { emergency: 30 } });
  const { visit } = await must(desk.post('/hospital/emergency', { patientId: (await newPatient(desk)).id, cameBy: 'WALKED', complaint: 'Fell', requestKey: key() }));
  const { visit: taken } = await must(rai.me.post(`/hospital/emergency/${visit.id}/take`, {}));
  await must(rai.me.put(`/hospital/appointments/${taken.appointmentId}/consultation`, { diagnosis: 'Bruise', finish: true }));
  const { bill } = await must(desk.post(`/hospital/emergency/${visit.id}/bill`, { payment: pay(500) }));
  await moveInTime('bills', bill.id, '2026-11-10T10:00:00');
  await must(thapa.me.post(`/hospital/emergency/${visit.id}/take`, { fromDoctorId: rai.id }));
  assert.deepEqual([shares(await statement(rai, NOVEMBER)), shares(await statement(thapa, NOVEMBER))], [[150], []]);
  await refund(bill.id, '2026-11-12T10:00:00');
  assert.deepEqual([shares(await statement(rai, NOVEMBER)), shares(await statement(thapa, NOVEMBER))], [[150, -150], []]);
});

test('a doctor is named while a payroll is being finished: they take turns, neither fails', async () => {
  const { hospitalId, desk, rai, dressing, patient } = await newClinic();
  const { bill } = await must(desk.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: dressing.id, quantity: 1 }], ...pay(333.33) }));
  const lineId = bill.lines[0].id;
  let naming;
  await prisma.$transaction(async (tx) => {
    // As finishPayroll() does: the hospital first, then a row that points at the line
    await tx.$queryRaw`SELECT id FROM hospitals WHERE id = ${hospitalId} FOR NO KEY UPDATE`;
    naming = desk.put(`/hospital/bills/${bill.id}/lines/${lineId}/doctor`, { doctorId: rai.id });
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    await tx.$queryRaw`SELECT id FROM bill_lines WHERE id = ${lineId} FOR KEY SHARE`;
  });
  assert.equal((await must(naming)).bill.lines[0].carriedOutBy.name, 'Rai');
});
