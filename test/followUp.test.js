import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { atMinute, localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { HERE, newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

/** A patient who comes back to the same doctor within the days the hospital set pays less, or nothing. */

before(startApp);
after(stopApp);

const today = localDay();
const inDays = (count) => moveDay(today, count);
const at = (day, time = '09:00') => new Date(`${day}T${time}:00+05:45`).toISOString();
const key = () => crypto.randomUUID();
const pay = (expectedTotal, more) => ({ method: 'CASH', requestKey: key(), expectedTotal, ...more });
const page = ({ id }) => `/hospital/appointments/${id}`;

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

/** A hospital with a doctor at 500 who asks 100 for a follow-up within 7 days, unless told otherwise. */
async function newClinic(followUp = { followUpDays: 7, followUpFee: 100 }) {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin, { name: 'Dr Rai', consultationFee: 500 });
  const settle = (values, { id } = doctor) => admin.put(`/hospital/doctors/${id}`, values);
  if (followUp) await must(settle(followUp));
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  const patient = await newPatient(desk);

  const book = async (day, { who = doctor, person = patient, time } = {}) =>
    (await must(desk.post('/hospital/appointments', { patientId: person.id, doctorId: who.id, startsAt: at(day, time), anyway: ['ALREADY_BOOKED'] }))).appointment;
  const walkIn = (payment, { who = doctor, person = patient } = {}) => desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: person.id, doctorId: who.id, payment });
  const move = (visit, day, minute = 600) => prisma.appointment.update({ where: { id: visit.id }, data: { startsAt: atMinute(day, minute), endsAt: atMinute(day, minute + 15) } });
  /** Somebody the doctor saw some days ago, for the full fee. */
  const saw = async (daysAgo, options = {}) => {
    const { fee = 500 } = options;
    const { appointment } = await must(walkIn(fee ? pay(fee, { fullFee: true }) : undefined, options));
    await must(desk.post(`${page(appointment)}/complete`));
    await move(appointment, inDays(-daysAgo));
    return appointment;
  };
  const look = async (visit) => (await must(desk.get(page(visit)))).appointment;
  return { admin, hospitalId, doctor, settle, desk, patient, book, walkIn, move, saw, look };
}

test('every visit costs the full fee until the hospital sets both the days and the fee', async () => {
  const { doctor, settle, desk, saw, book, look } = await newClinic(null);
  const read = async () => (({ consultationFee, followUpDays, followUpFee }) => [consultationFee, followUpDays, followUpFee])((await desk.get(`/hospital/doctors/${doctor.id}`)).doctor);
  assert.deepEqual(await read(), [500, null, null]);
  await saw(1);
  const visit = await book(inDays(1));
  assert.deepEqual([visit.consultationFee, visit.followUp, visit.amountDue], [500, null, 500]);

  for (const wrong of [{ followUpDays: 7 }, { followUpFee: 100 }, { followUpFee: 0 }, { followUpDays: 0, followUpFee: 100 }, { followUpDays: 366, followUpFee: 100 }, { followUpDays: 1.5, followUpFee: 100 }, { followUpDays: 7, followUpFee: -1 }, { followUpDays: 7, followUpFee: 501 }, { followUpDays: 7, followUpFee: 'x' }]) {
    assert.equal((await settle(wrong)).status, 400, JSON.stringify(wrong));
  }
  assert.deepEqual(await read(), [500, null, null]);
  assert.equal((await desk.put(`/hospital/doctors/${doctor.id}`, { followUpDays: 7, followUpFee: 1 })).status, 403);

  await must(settle({ followUpDays: '7', followUpFee: '100.50' }));
  assert.deepEqual(await read(), [500, 7, 100.5]);
  const { consultationFee, followUp, amountDue } = await look(visit);
  assert.deepEqual([consultationFee, followUp.fullFee, amountDue], [100.5, 500, 100.5], 'also for who is booked already');

  // One of the two alone changes that one, and leaving out both changes neither
  await must(settle({ followUpDays: 10 }));
  await must(settle({ room: '4', consultationFee: 400 }));
  assert.deepEqual(await read(), [400, 10, 100.5]);
  assert.equal((await settle({ consultationFee: 100 })).status, 400, 'a follow-up can’t cost more than a visit');
  assert.equal((await settle({ followUpDays: '' })).status, 400);
  await must(settle({ followUpDays: '', followUpFee: null }));
  assert.deepEqual(await read(), [400, null, null]);
  assert.equal((await look(visit)).followUp, null);
});

test('the desk sees the lower fee and why, wherever it is shown, and takes it', async () => {
  const { admin, doctor, desk, patient, walkIn, book, move, look } = await newClinic();
  await must(admin.post('/hospital/tax-rules', { name: 'Health service tax', ratePercent: 5, appliesTo: 'CONSULTATION' }));
  await refused(walkIn(), 'PAYMENT_REQUIRED');
  const { appointment } = await must(walkIn(pay(525)));
  assert.deepEqual([appointment.followUp, appointment.consultationFee], [null, 500]);
  await must(desk.post(`${page(appointment)}/complete`));
  await move(appointment, inDays(-3));

  const visit = await book(inDays(1));
  const expected = { id: appointment.id, startsAt: atMinute(inDays(-3), 600).toISOString(), fullFee: 500 };
  const ofRow = ({ consultationFee, followUp, paymentDue, amountDue }) => ({ consultationFee, followUp, paymentDue, amountDue });
  const cheap = { consultationFee: 100, followUp: expected, paymentDue: true, amountDue: 105 };
  assert.deepEqual(ofRow(visit), cheap);
  assert.deepEqual(ofRow(await look(visit)), cheap);
  assert.deepEqual(ofRow((await desk.get(`/hospital/appointments?day=${inDays(1)}`)).rows[0]), cheap);
  assert.deepEqual(ofRow((await desk.get(`/hospital/tickets/${visit.bookingCode}`)).appointment), cheap);
  assert.deepEqual((await desk.get(`/hospital/patients/${patient.id}/follow-ups`)).followUps, [{ doctorId: doctor.id, until: inDays(4), fee: 100, ...expected }]);

  await refused(desk.post('/hospital/bills', { appointmentId: visit.id, ...pay(525) }), 'TOTAL_CHANGED');
  const { bill } = await must(desk.post('/hospital/bills', { appointmentId: visit.id, ...pay(105) }));
  assert.deepEqual(bill.lines.map((line) => [line.kind, line.description, line.amount]), [['CONSULTATION', 'Follow-up: Dr Rai', 100]]);
  const paid = await look(visit);
  assert.deepEqual([paid.consultationFee, paid.followUp, paid.paymentDue, paid.paidBill], [100, { ...expected, fullFee: null }, false, { id: bill.id, billNo: bill.billNo, total: 105 }]);
});

test('the days are counted from day to day in Nepal, the last one included', async () => {
  const { book, saw, move, desk, patient, walkIn } = await newClinic();
  const first = await saw(0);
  // Late in the evening there, when it is still the afternoon in UTC, and early the next morning
  await move(first, today, 23 * 60 + 50);
  const isFollowUp = async (day, time) => Boolean((await book(day, { time })).followUp);
  assert.equal(await isFollowUp(inDays(7), '10:45'), true, 'seven days later');
  assert.equal(await isFollowUp(inDays(8), '09:00'), false, 'on the eighth day');
  await move(first, today, 5);
  assert.equal(await isFollowUp(inDays(7), '10:30'), true);
  assert.equal(await isFollowUp(inDays(8), '09:15'), false);

  assert.equal((await must(walkIn(pay(100)))).appointment.followUp.id, first.id, 'back on the same day');
  assert.equal((await desk.get(`/hospital/patients/${patient.id}/follow-ups`)).followUps[0].until, inDays(7));
  await move(first, inDays(-8));
  assert.deepEqual((await desk.get(`/hospital/patients/${patient.id}/follow-ups`)).followUps, []);
});

test('only a visit where this doctor saw this patient can be followed', async () => {
  const { admin, hospitalId, doctor, settle, desk, patient, book, walkIn, move, saw } = await newClinic();
  const colleague = await newDoctor(admin, { consultationFee: 500 });
  await must(settle({ followUpDays: 7, followUpFee: 100 }, colleague));
  const somebody = await newPatient(desk);
  const followUp = async (options) => (await book(inDays(1), options)).followUp;

  await saw(1, { who: colleague });
  await saw(1, { person: somebody });
  assert.equal(await followUp({ time: '09:00' }), null, 'another doctor, another patient');

  const { appointment: waiting } = await must(walkIn(pay(500)));
  await move(waiting, inDays(-1));
  assert.equal(await followUp({ time: '09:15' }), null, 'nobody said the doctor saw them');
  await must(desk.post(`${page(waiting)}/cancel`));
  assert.equal(await followUp({ time: '09:30' }), null, 'cancelled');
  const missed = await book(inDays(2));
  await move(missed, inDays(-1));
  await must(desk.post(`${page(missed)}/no-show`));
  assert.equal(await followUp({ time: '09:45' }), null, 'missed');

  // An emergency has its own fee, and the visits after it cost what they do
  const { visit: emergency } = await must(desk.post('/hospital/emergency', { patientId: patient.id, cameBy: 'WALKED', complaint: 'Fell', requestKey: key() }));
  await must(doctor.me.post(`/hospital/emergency/${emergency.id}/take`, {}));
  const { appointmentId } = await prisma.emergencyVisit.findUnique({ where: { id: emergency.id } });
  await must(doctor.me.put(`/hospital/appointments/${appointmentId}/consultation`, { diagnosis: 'A bruise', finish: true }));
  assert.equal((await must(desk.get(`/hospital/appointments/${appointmentId}`))).appointment.status, 'COMPLETED');
  assert.equal(await followUp({ time: '10:00' }), null, 'an emergency');

  const seen = await saw(2);
  assert.equal((await followUp({ time: '10:15' })).id, seen.id);
  const { visit: next } = await must(desk.post('/hospital/emergency', { patientId: somebody.id, cameBy: 'WALKED', complaint: 'Fell as well', requestKey: key() }));
  await must(doctor.me.post(`/hospital/emergency/${next.id}/take`, {}));
  const { appointmentId: nextId } = await prisma.emergencyVisit.findUnique({ where: { id: next.id } });
  const { appointment } = await must(desk.get(`/hospital/appointments/${nextId}`));
  assert.deepEqual([appointment.followUp, appointment.amountDue], [null, 500], 'and an emergency is no follow-up');
  assert.equal(await prisma.appointment.count({ where: { hospitalId, followsId: { not: null } } }), 0, 'nothing is written down before it is settled');
});

test('free follow-ups need no payment and don’t follow each other for ever', async () => {
  const { desk, walkIn, saw, move, book, look } = await newClinic({ followUpDays: 7, followUpFee: 0 });
  const first = await saw(6);
  const { appointment: second } = await must(walkIn());
  assert.deepEqual([second.status, second.consultationFee, second.paymentDue, second.followUp.id], ['CHECKED_IN', 0, false, first.id]);
  await must(desk.post(`${page(second)}/complete`));
  assert.equal((await desk.get('/hospital/bills')).total, 1);

  assert.equal((await book(inDays(1), { time: '09:00' })).followUp.id, first.id, 'the seventh day after the first');
  const eighth = await book(inDays(2), { time: '09:00' });
  assert.deepEqual([eighth.followUp, eighth.amountDue], [null, 500], 'not seven days after the free one');

  // Booked before, checked in on the day
  const booked = await book(inDays(1), { time: '10:00' });
  await move(booked, today);
  const { appointment: here } = await must(desk.post(`${page(booked)}/check-in`));
  assert.deepEqual([here.tokenNo > 0, here.followUp.id], [true, first.id]);
  assert.equal((await prisma.appointment.findUnique({ where: { id: booked.id } })).followsId, first.id);
  assert.equal((await look(booked)).consultationFee, 0);
});

test('the desk may ask the full fee of who comes back with something new', async () => {
  const { settle, desk, walkIn, saw, book, move, look } = await newClinic();
  await saw(6);
  const visit = await book(inDays(1));
  await refused(desk.post('/hospital/bills', { appointmentId: visit.id, ...pay(100), fullFee: true }), 'TOTAL_CHANGED');
  const { bill } = await must(desk.post('/hospital/bills', { appointmentId: visit.id, ...pay(500), fullFee: true }));
  assert.equal(bill.lines[0].description, 'Consultation: Dr Rai');
  const paid = await look(visit);
  assert.deepEqual([paid.followUp, paid.consultationFee, paid.paymentDue], [null, 500, false]);

  // From then on the days count from this one
  await move(visit, inDays(-1));
  await prisma.appointment.update({ where: { id: visit.id }, data: { status: 'COMPLETED' } });
  assert.equal((await book(inDays(6))).followUp.id, visit.id);

  // Also when a follow-up is free, with and without a booking
  await must(settle({ followUpFee: 0 }));
  const { appointment: walkedIn } = await must(walkIn(pay(500, { fullFee: true })));
  assert.deepEqual([walkedIn.followUp, walkedIn.consultationFee, walkedIn.paidBill.total], [null, 500, 500]);
  const booked = await book(inDays(2), { time: '10:00' });
  await move(booked, today);
  const { appointment: here } = await must(desk.post(`${page(booked)}/check-in`, { ...HERE, payment: pay(500, { fullFee: true }) }));
  assert.deepEqual([here.status, here.followUp, here.paidBill.total], ['CHECKED_IN', null, 500]);
  const { appointment: free } = await must(walkIn());
  await refused(desk.post('/hospital/bills', { appointmentId: free.id, ...pay(500), fullFee: true }), undefined, 400);
  assert.deepEqual((await look(free)).paidBill, null, 'once checked in for nothing, it stays so');

  // It asks for nothing that isn't due anyway
  const stranger = await newPatient(desk);
  assert.equal((await must(walkIn(pay(500, { fullFee: true }), { person: stranger }))).appointment.paidBill.total, 500);
  assert.deepEqual((await desk.get(`/hospital/patients/${stranger.id}/follow-ups`)).followUps, []);
});

test('what was settled stays, and everything before that is worked out afresh', async () => {
  const { admin, doctor, settle, desk, saw, book, move, look } = await newClinic();
  const colleague = await newDoctor(admin, { consultationFee: 300 });
  const first = await saw(2);
  const reschedule = (visit, day, who = doctor, time = '10:00', more = {}) => desk.post(`${page(visit)}/reschedule`, { doctorId: who.id, startsAt: at(day, time), ...more });

  // Not paid: another day or doctor is another fee
  const open = await book(inDays(1));
  assert.equal((await must(reschedule(open, inDays(6)))).appointment.consultationFee, 500);
  assert.equal((await must(reschedule(open, inDays(5)))).appointment.consultationFee, 100);
  const elsewhere = (await must(reschedule(open, inDays(5), colleague))).appointment;
  assert.deepEqual([elsewhere.consultationFee, elsewhere.followUp], [300, null]);
  assert.equal((await must(reschedule(open, inDays(5)))).appointment.followUp.id, first.id);

  // Paid: neither new settings nor another day change it
  const { bill } = await must(desk.post('/hospital/bills', { appointmentId: open.id, ...pay(100) }));
  await must(settle({ followUpDays: 30, followUpFee: 250, consultationFee: 900 }));
  let paid = await look(open);
  assert.deepEqual([paid.consultationFee, paid.followUp.id, paid.followUp.fullFee], [100, first.id, null]);
  paid = (await must(reschedule(open, inDays(20)))).appointment;
  assert.deepEqual([paid.consultationFee, paid.followUp.id, paid.paymentDue], [100, first.id, false]);

  // Given back before the visit, it is open again; given back after it, it was a follow-up all the same
  await must(admin.post(`/hospital/bills/${bill.id}/refund`, { reason: 'Comes later', method: 'CASH' }));
  const again = await look(open);
  assert.deepEqual([again.consultationFee, again.followUp.fullFee, again.amountDue], [250, 900, 250]);
  await must(settle({ followUpDays: '', followUpFee: '' }));
  assert.deepEqual([(await look(open)).followUp, (await look(open)).amountDue], [null, 900], 'what it was once is forgotten');
  await must(desk.post('/hospital/bills', { appointmentId: open.id, ...pay(900) }));
  assert.equal((await prisma.appointment.findUnique({ where: { id: open.id } })).followsId, null);

  await must(settle({ followUpDays: 7, followUpFee: 100, consultationFee: 500 }));
  const { appointment: second } = await must(desk.post('/hospital/appointments/walk-in', { ...HERE, patientId: open.patient.id, doctorId: doctor.id, payment: pay(100) }));
  await must(desk.post(`${page(second)}/complete`));
  await must(admin.post(`/hospital/bills/${second.paidBill.id}/refund`, { reason: 'Unhappy', method: 'CASH' }));
  const refunded = await look(second);
  assert.deepEqual([refunded.followUp.id, refunded.consultationFee, refunded.paymentDue], [first.id, 0, false]);
  await move(first, inDays(-9));
  assert.equal((await book(inDays(1), { time: '10:45' })).followUp, null, 'it can’t be followed itself');
});

test('a paid visit goes to another doctor only for what it costs there', async () => {
  const { admin, doctor, settle, desk, saw, book, walkIn } = await newClinic();
  const [same, cheap, free] = [await newDoctor(admin, { name: 'Dr Same', consultationFee: 500 }), await newDoctor(admin, { name: 'Dr Cheap', consultationFee: 100 }), await newDoctor(admin, { name: 'Dr Free' })];
  await must(settle({ followUpDays: 7, followUpFee: 100 }, same));
  const first = await saw(2);
  const move = (visit, who, more) => desk.post(`${page(visit)}/reschedule`, { doctorId: who.id, startsAt: at(inDays(1), '10:00'), ...more });

  // A follow-up here is a first visit there
  const visit = await book(inDays(1));
  await must(desk.post('/hospital/bills', { appointmentId: visit.id, ...pay(100) }));
  await refused(move(visit, same), 'FEE_DIFFERS');
  await refused(move(visit, free), 'FEE_DIFFERS');
  const there = (await must(move(visit, cheap))).appointment;
  assert.deepEqual([there.consultationFee, there.followUp, there.paidBill.total], [100, null, 100], 'it follows nothing there');
  assert.equal((await must(move(visit, doctor))).appointment.followUp.id, first.id, 'and is a follow-up again when it comes back');

  // Follow-ups at the same price with both
  const seenThere = await saw(1, { who: same });
  const both = (await must(move(visit, same))).appointment;
  assert.deepEqual([both.consultationFee, both.followUp.id], [100, seenThere.id]);

  // The full fee was paid, and there it would be less: somebody has to say so
  const other = await newPatient(desk);
  await saw(1, { who: same, person: other });
  const { appointment: waiting } = await must(walkIn(pay(500), { person: other }));
  const give = (who, more = HERE) => desk.post(`${page(waiting)}/change-doctor`, { doctorId: who.id, ...more });
  const asked = await refused(give(same), 'FULL_FEE_PAID');
  assert.match(asked.message, /saw Dr Same on .*, so this visit costs NPR 100 there as a follow-up\. They have paid NPR 500, the full fee there\./);
  const given = (await must(give(same, { anyway: [...HERE.anyway, 'FULL_FEE_PAID'] }))).appointment;
  assert.deepEqual([given.doctor.name, given.followUp, given.consultationFee], ['Dr Same', null, 500]);
});

test('who waits for nothing changes to another doctor for nothing only', async () => {
  const { admin, settle, desk, saw, walkIn } = await newClinic({ followUpDays: 7, followUpFee: 0 });
  const [dear, alsoFree, kind] = [await newDoctor(admin, { consultationFee: 300 }), await newDoctor(admin), await newDoctor(admin, { consultationFee: 300 })];
  await must(settle({ followUpDays: 7, followUpFee: 0 }, kind));
  await saw(2);
  const seenByKind = await saw(1, { who: kind, fee: 300 });
  const { appointment } = await must(walkIn());
  const give = (who) => desk.post(`${page(appointment)}/change-doctor`, { ...HERE, doctorId: who.id });
  assert.match((await refused(give(dear), 'FEE_DIFFERS')).message, /has a fee, and nothing was paid/);
  assert.equal((await must(give(kind))).appointment.followUp.id, seenByKind.id);
  assert.equal((await must(give(alsoFree))).appointment.followUp, null);
});

test('one list shows each patient’s own follow-up, also over several days and doctors', async () => {
  const { admin, doctor, settle, desk, patient, book, saw } = await newClinic();
  const colleague = await newDoctor(admin, { consultationFee: 800 });
  await must(settle({ followUpDays: 2, followUpFee: 50 }, colleague));
  const [anna, bina] = [await newPatient(desk, { name: 'Anna' }), await newPatient(desk, { name: 'Bina' })];
  const seen = [await saw(5), await saw(1, { person: anna }), await saw(1, { person: bina, who: colleague, fee: 800 })];
  await saw(4, { person: anna });
  await book(inDays(1), { time: '09:00' });
  await book(inDays(3), { time: '09:00' });
  await book(inDays(3), { time: '09:15', person: anna });
  await book(inDays(1), { time: '09:15', person: bina });
  await book(inDays(1), { time: '09:15', person: bina, who: colleague });
  await book(inDays(3), { time: '09:15', person: bina, who: colleague });
  const { rows } = await must(desk.get(`/hospital/appointments?day=${inDays(1)}&toDay=${inDays(3)}`));
  const shown = rows.map((row) => [row.patient.name, row.doctor.id === doctor.id ? 'Rai' : 'colleague', localDay(new Date(row.startsAt)), row.consultationFee, row.followUp?.id ?? null]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  assert.deepEqual(shown, [
    ['Anna', 'Rai', inDays(3), 100, seen[1].id],
    ['Bina', 'Rai', inDays(1), 500, null],
    ['Bina', 'colleague', inDays(1), 50, seen[2].id],
    ['Bina', 'colleague', inDays(3), 800, null],
    [patient.name, 'Rai', inDays(1), 100, seen[0].id],
    [patient.name, 'Rai', inDays(3), 500, null],
  ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
});

test('two desks at once: one pays, one moves, and the fee paid is the fee of the visit', async () => {
  const { admin, desk, saw, book, look } = await newClinic();
  const { me: other } = await newStaff(admin, 'RECEPTIONIST');
  await saw(1);
  for (let round = 0; round < 4; round++) {
    const visit = await book(inDays(1), { time: '09:00' });
    const [paid, moved] = await Promise.all([
      desk.post('/hospital/bills', { appointmentId: visit.id, ...pay(100) }),
      other.post(`${page(visit)}/reschedule`, { startsAt: at(inDays(9 + round)) }),
    ]);
    const now = await look(visit);
    if (moved.status === 200 && paid.status !== 201) assert.deepEqual([paid.code, now.consultationFee, now.paidBill], ['CHANGED', 500, null]);
    else assert.deepEqual([paid.status, now.consultationFee, now.paidBill.total], [201, 100, 100]);
    await must(admin.post(`${page(visit)}/cancel`));
  }
  const visit = await book(inDays(1), { time: '10:00' });
  const bills = await Promise.all([100, 500].map((total) => desk.post('/hospital/bills', { appointmentId: visit.id, ...pay(total), fullFee: total === 500 })));
  assert.deepEqual(bills.map(({ status }) => status).sort(), [201, 409], 'paid once');
  assert.equal((await look(visit)).consultationFee, bills.find(({ status }) => status === 201).bill.total);
});

test('follow-ups are for the desk of the patient’s own hospital', async () => {
  const [mine, theirs] = [await newClinic(), await newClinic()];
  await mine.saw(1);
  assert.equal((await mine.desk.get(`/hospital/patients/${mine.patient.id}/follow-ups`)).followUps.length, 1);
  assert.equal((await theirs.desk.get(`/hospital/patients/${mine.patient.id}/follow-ups`)).status, 404);
  assert.equal((await mine.doctor.me.get(`/hospital/patients/${mine.patient.id}/follow-ups`)).status, 403);
});
