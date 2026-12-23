import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { atMinute, localDay, toDateColumn } from '../src/utils/localTime.js';
import { adToBs, BS_MONTHS, bsMonthDays, bsToAd, MAX_BS_YEAR, MIN_BS_YEAR } from '../src/utils/nepaliDate.js';
import { moveDay } from '../src/utils/payMath.js';
import { newDoctor, newHospital, newStaff, startApp, stopApp } from './helpers.js';

after(stopApp);

/*
  A month built by hand. Mangsir 2083 runs from 17 November to 15 December 2026 (29 days).
  Every number expected below was counted on paper from what `build` writes, not taken from
  the program. November 2026 is checked with the same events: other ones are inside it.
*/
const MONTH = '?calendar=BS&month=2083-08';
const FIRST = '2026-11-17';
const LAST = '2026-12-15';
/** "2026-11-17 00:00" on Nepal's clock. */
const at = (text) => { const [day, time = '12:00'] = text.split(' '); const [hours, minutes] = time.split(':').map(Number); return atMinute(day, hours * 60 + minutes); };
const day = (text) => toDateColumn(text);

let keys = 0;
const key = () => `figures-${++keys}`;

/** Everything is written straight into the tables, at the moments it needs, by these. */
async function newWriter() {
  const { admin, hospitalId, adminId } = await newHospital();
  const { id: doctorId, me: doctor } = await newDoctor(admin, { name: 'Dr One' });
  const { id: otherDoctorId } = await newDoctor(admin, { name: 'Dr Two' });
  const { me: desk } = await newStaff(admin, 'RECEPTIONIST');
  await prisma.hospital.update({ where: { id: hospitalId }, data: { createdAt: at('2026-01-01') } });
  const eyes = await prisma.department.create({ data: { hospitalId, name: 'Eyes' } });
  const ward = await prisma.ward.create({ data: { hospitalId, name: 'General', dailyPrice: 1, createdAt: at('2026-01-01'), beds: { create: Array.from({ length: 4 }, (_, i) => ({ name: String(i + 1), createdAt: at('2026-01-01') })) } }, include: { beds: true } });
  const room = await prisma.operatingRoom.create({ data: { hospitalId, name: 'Theatre' } });
  let no = 0;
  const w = {
    admin, doctor, desk, hospitalId, doctorId, otherDoctorId, eyes, ward,
    patient: async (gender, born, more = {}) => (await prisma.patient.create({ data: { hospitalId, patientNo: ++no + 1000, name: `Secret ${no}`, gender, dateOfBirth: born && day(born), ...more } })).id,
    visit: async (patientId, when, { status = 'COMPLETED', doctor: by = doctorId, notes = true, finished = true, departmentId = eyes.id } = {}) => {
      const { id } = await prisma.appointment.create({ data: { hospitalId, patientId, doctorId: by, departmentId, startsAt: at(when), endsAt: new Date(at(when).getTime() + 60_000), isWalkIn: true, status, checkedInAt: status === 'BOOKED' || status === 'NO_SHOW' ? null : at(when), bookingCode: String(10_000_000 + ++no) } });
      if (notes) await prisma.consultation.create({ data: { hospitalId, patientId, appointmentId: id, doctorId: by, diagnosis: 'Secret words', createdAt: at(when), finishedAt: finished ? at(when) : null } });
      return id;
    },
    emergency: async (patientId, when, { priorities = [], outcome = null, ended = when, cameBy = 'WALKED', appointmentId = null } = {}) =>
      prisma.emergencyVisit.create({
        data: {
          hospitalId, patientId, emergencyNo: ++no, arrivedAt: at(when), cameBy, complaint: 'Secret', appointmentId, seenAt: appointmentId && at(when), priority: priorities.at(-1) ?? null, outcome, endedAt: outcome && at(ended), requestKey: key(), createdById: doctorId,
          triages: { create: priorities.map((priority) => ({ priority, requestKey: key(), createdById: doctorId })) },
        },
      }),
    stay: async (patientId, from, to, { outcome = to ? 'HOME' : null, status = to ? 'DISCHARGED' : 'ADMITTED', beds = [0] } = {}) => {
      const moments = [from, ...beds.slice(1).map(([, when]) => when), to];
      return prisma.admission.create({
        data: {
          hospitalId, patientId, doctorId, status, admissionNo: ++no, admittedAt: at(from), dischargedAt: status === 'DISCHARGED' ? at(to) : null, outcome, createdById: doctorId,
          stays: { create: beds.map((bed, i) => ({ bedId: ward.beds[Array.isArray(bed) ? bed[0] : bed].id, startedAt: at(moments[i]), endedAt: moments[i + 1] ? at(moments[i + 1]) : null, wardName: 'General', bedName: '1', dailyPrice: 1, createdById: doctorId })) },
        },
      });
    },
    problem: (patientId, when, code, name, more = {}) => prisma.problem.create({ data: { hospitalId, patientId, code, name, addedById: doctorId, createdAt: at(when), ...more } }),
    death: (patientId, when, { place = 'HERE', ...more } = {}) => prisma.death.create({ data: { hospitalId, patientId, diedAt: at(when), place, cause: 'Secret', recordedById: doctorId, ...more } }),
    pregnancy: (patientId, { dueOn = null, facts = {}, ...more } = {}) =>
      prisma.pregnancy.create({ data: { hospitalId, patientId, dueOn: dueOn && day(dueOn), requestKey: key(), startedById: doctorId, createdAt: at('2026-06-01'), facts: { create: [{ hospitalId, birthsBefore: 9, writtenById: doctorId }, { hospitalId, writtenById: doctorId, ...facts }] }, ...more } }),
    birth: async (pregnancyId, when, way, babies, more = {}) => {
      if (!more.cancelledAt) await prisma.pregnancy.update({ where: { id: pregnancyId }, data: { endedOn: day(localDay(at(when))), endedAs: 'BIRTH' } });
      return prisma.birth.create({ data: { hospitalId, pregnancyId, bornAt: at(when), way, deliveredBy: 'Secret', requestKey: key(), recordedById: doctorId, babies: { create: babies.map(([sex, isAlive, weight, bornAt], i) => ({ hospitalId, babyNo: i + 1, bornAt: at(bornAt ?? when), sex, isAlive, weight })) }, ...more } });
    },
    surgery: (admissionId, planned, operation, { begun = planned, status = 'DONE', isEmergency = false } = {}) =>
      prisma.surgery.create({ data: { hospitalId, surgeryNo: ++no, admissionId, operation, roomId: room.id, startsAt: at(planned), endsAt: new Date(at(planned).getTime() + 60_000), surgeonId: doctorId, isEmergency, status, requestKey: key(), createdById: doctorId, inRoomAt: begun && at(begun), begunAt: begun && at(begun), ...(status === 'CANCELLED' && { cancelledAt: at(planned), cancelledById: doctorId }) } }),
    adminId,
  };
  return w;
}

/** The rows of one table: `{ 'New patients / Female': [cells] }`. */
function read({ sections }, sectionKey, index = 0) {
  const { columns, rows } = sections.find((section) => section.key === sectionKey).tables[index];
  const found = {};
  let group = null;
  for (const { name, kind, cells } of rows) {
    if (kind === 'GROUP') group = name;
    if (cells) assert.equal(cells.length, columns.length, `${sectionKey}: ${name}`);
    if (kind === 'GROUP') found[name] = cells;
    else found[kind === 'SUB' || (name === 'All' && group) ? `${group} / ${name}` : name] = cells;
  }
  return found;
}

/** In every table the sexes add up to all, and the groups of age do. */
function assertAddsUp(figures) {
  for (const { key: name, tables } of figures.sections) {
    for (const { columns, rows } of tables) {
      for (const row of rows) {
        const cells = row.cells;
        if (!cells || cells.includes(null) || row.name.startsWith('Average')) continue;
        const sum = (list) => list.reduce((all, value) => all + value, 0);
        if (columns.includes('Age unknown')) assert.equal(sum(cells.slice(0, -1)), cells.at(-1), `${name}: ${row.name}`);
        const sexes = columns.indexOf('Female');
        if (sexes >= 0) assert.equal(sum(cells.slice(sexes, sexes + 3)), cells[sexes + 3], `${name}: ${row.name}`);
      }
    }
  }
}

/** Written past the rules of the database, which refuse finished notes and old moments for everyone. */
async function build(w) {
  // --- Outpatients. Ages: 0-9, 10-14, 15-19, 20-59, 60-69, 70+, unknown
  const girl = await w.patient('FEMALE', '2016-12-01'); // 10 on 1 December
  await w.visit(girl, '2026-11-17 00:00'); // the first minute, aged 9: new
  await w.visit(girl, '2026-12-01 10:00', { doctor: w.otherDoctorId }); // aged 10
  const man = await w.patient('MALE', '1966-12-15');
  await w.visit(man, '2026-11-16 23:59'); // the last minute before
  await w.visit(man, '2026-12-15 23:59'); // the last minute, aged 60 that day: not new
  const other = await w.patient('OTHER', null);
  await w.visit(other, '2026-12-16 00:00'); // the first minute after
  await w.visit(other, '2026-12-02 09:00', { notes: false, departmentId: null }); // said to be over, no notes: seen, new, age unknown
  const woman = await w.patient('FEMALE', '1950-01-01'); // 76
  await w.visit(woman, '2026-12-03 09:00', { status: 'CHECKED_IN', finished: false }); // the doctor began to write: seen, new
  await w.visit(woman, '2026-12-03 15:00'); // the same day again
  const never = await w.patient('MALE', '2000-01-01');
  await w.visit(never, '2026-12-04 09:00', { status: 'CHECKED_IN', notes: false }); // still waiting
  await w.visit(never, '2026-12-05 09:00', { status: 'CANCELLED', notes: false });
  await w.visit(never, '2026-12-06 09:00', { status: 'NO_SHOW', notes: false });

  // --- Emergency
  const hurt = await w.patient('MALE', '2007-11-17'); // 19 on the first day
  const taken = await w.visit(hurt, '2026-11-17 00:00');
  await w.emergency(hurt, '2026-11-17 00:00', { priorities: [2, 4], outcome: 'REFERRED', cameBy: 'REFERRED', appointmentId: taken });
  const unknown = await w.patient('MALE', null, { isUnknown: true });
  await w.emergency(unknown, '2026-12-15 23:59', { outcome: 'LEFT_UNSEEN' });
  await w.emergency(unknown, '2026-12-16 00:00', { priorities: [1] }); // after
  const old = await w.patient('FEMALE', '1956-12-10'); // 70 on 10 December
  await w.emergency(old, '2026-12-09 23:59', { priorities: [1], outcome: 'ADMITTED', ended: '2026-12-10 01:00' }); // aged 69
  await w.visit(hurt, '2026-12-08 09:00'); // seen as an outpatient after the emergency: not new, 19
  await w.visit(unknown, '2026-12-16 09:00'); // later month; left unseen before, so new there

  // --- Stays
  const s1 = await w.stay(old, '2026-12-10 02:00', '2026-12-12 10:00', { outcome: 'DIED', beds: [0, [1, '2026-12-11 09:00']] }); // moved; 2 nights
  await w.death(old, '2026-12-12 01:59'); // a minute short of 48 hours
  const long = await w.patient('MALE', '1986-12-15');
  await w.stay(long, '2026-10-01 10:00', '2026-12-15 23:59'); // 75 nights, 28 in the month; 40 on the day of leaving
  const again = await w.patient('FEMALE', '2026-11-20'); // born in the month
  await w.stay(again, '2026-11-20 08:00', '2026-11-20 20:00', { beds: [2] }); // 0 nights, aged 0 days
  await w.stay(again, '2026-12-14 08:00', '2026-12-16 00:00', { beds: [2] }); // leaves after the end: 2 nights here
  const early = await w.patient('MALE', '2025-11-18');
  await w.stay(early, '2026-11-16 23:00', '2026-11-17 00:00', { outcome: 'AGAINST_ADVICE', beds: [1] }); // 1 night, of the month before; not 1 year old yet
  const ill = await w.patient('MALE', '1940-01-01');
  await w.stay(ill, '2026-12-01 10:00', '2026-12-03 10:00', { outcome: 'DIED', beds: [3] }); // 2 nights
  await w.death(ill, '2026-12-03 10:00'); // 48 hours to the minute, and the hour they left
  const alive = await w.patient('MALE', null);
  await w.stay(alive, '2026-12-05 10:00', '2026-12-06 10:00', { outcome: 'DIED', beds: [3] }); // 1 night; the death was a mistake
  await w.death(alive, '2026-12-06 09:00', { cancelledAt: at('2026-12-20'), cancelledById: w.doctorId, cancelReason: 'x' });
  await w.stay(girl, '2026-12-07 10:00', '2026-12-08 10:00', { status: 'CANCELLED', beds: [3] });
  const still = await w.patient('FEMALE', '2000-01-01');
  const s8 = await w.stay(still, '2026-11-01 10:00', null, { beds: [3] }); // 29 nights

  // --- Diagnoses
  await w.problem(girl, '2026-11-17 00:00', 'J06.9', 'Cold'); // in the first visit
  await w.problem(girl, '2026-12-01 23:59', 'J06', 'A cold'); // in the second
  await w.problem(girl, '2026-12-01 10:00', 'J06.9', 'Cold again'); // the same visit, the same code: once
  await w.problem(man, '2026-12-15 23:59', 'J06', 'Cold');
  await w.problem(woman, '2026-12-03 10:00', 'I10', 'Secret pressure'); // two visits that day: the later one
  await w.problem(woman, '2026-12-03 10:00', 'E11', 'x', { closedAt: new Date(), closedById: w.doctorId, closedAs: 'MISTAKE' });
  await w.problem(woman, '2026-12-03 10:00', null, 'No code');
  await w.problem(other, '2026-12-02 10:00', 'J06', 'Cold'); // three people call it a cold
  await w.problem(old, '2026-12-10 00:30', 'S72.0', 'Hip'); // still in the emergency department; the stay began that day
  await w.problem(long, '2026-10-05 10:00', 'S72', 'Hip'); // long before the month, but the stay ends in it
  await w.problem(again, '2026-12-15 10:00', 'P07', 'Early'); // the stay ends later
  await w.problem(never, '2026-12-10 10:00', 'Z00', 'x'); // not here that day
  await w.problem(hurt, '2026-11-17 01:00', 'S06', 'Head'); // emergency

  // --- Pregnancies, births and deaths
  const young = await w.patient('FEMALE', '2006-12-01'); // 19, and 20 on 1 December
  const p1 = await w.pregnancy(young, { dueOn: '2026-12-20', facts: { birthsBefore: 0 } });
  const wrong = await w.birth(p1.id, '2026-11-29 10:00', 'NORMAL', [['MALE', true, 3000]], { cancelledAt: at('2026-12-02'), cancelledById: w.doctorId, cancelReason: 'x' });
  await w.birth(p1.id, '2026-11-30 23:59', 'VACUUM', [['FEMALE', true, 2499]], { correctsId: wrong.id }); // 37 weeks 1 day: due in 20 days
  const twin = await w.patient('FEMALE', '1991-12-15'); // 35 on the last day
  const p2 = await w.pregnancy(twin, { dueOn: '2027-03-09', facts: { birthsBefore: 3 } });
  await w.birth(p2.id, '2026-12-15 23:59', 'CAESAREAN_URGENT', [['MALE', true, 2500], ['OTHER', false, null, '2026-12-16 00:03']]); // 28 weeks to the day: due in 84
  const p3 = await w.pregnancy(await w.patient('FEMALE', null), { facts: { birthsBefore: 4 } });
  await w.birth(p3.id, '2026-11-17 00:00', 'NORMAL', [['MALE', false, 900]]);
  const p4 = await w.pregnancy(await w.patient('FEMALE', '2000-01-01'), { dueOn: '2026-11-16' });
  await w.birth(p4.id, '2026-11-16 23:59', 'NORMAL', [['MALE', true, 3000]]); // before
  await w.birth(p4.id, '2026-11-30 10:00', 'NORMAL', [['MALE', true, 3000]], { cancelledAt: at('2026-12-02'), cancelledById: w.doctorId, cancelReason: 'x' }); // never was

  await w.death(await w.patient('MALE', '2026-11-20'), '2026-11-27 23:59'); // 7 days
  await w.death(await w.patient('FEMALE', '2026-11-10'), '2026-12-08 00:00'); // 28 days
  const child = await w.patient('FEMALE', '2026-11-10');
  await w.death(child, '2026-12-09 00:00'); // 29 days: others
  const mother = await w.patient('FEMALE', '1995-01-01');
  await w.pregnancy(mother, { dueOn: '2026-11-01', endedOn: day('2026-11-03'), endedAs: 'BIRTH' });
  const s9 = await w.stay(mother, '2026-10-20 10:00', '2026-10-30 10:00', { beds: [2] });
  await w.surgery(s9.id, '2026-11-14 10:00', 'Caesarean');
  await w.death(mother, '2026-12-15 23:59'); // 42 days after, and 31 after the operation
  const later = await w.patient('FEMALE', '1995-01-01');
  await w.pregnancy(later, { dueOn: '2026-11-01', endedOn: day('2026-11-02'), endedAs: 'BIRTH' });
  await w.death(later, '2026-12-15 10:00'); // 43 days: others
  const forgotten = await w.patient('FEMALE', '1960-01-01');
  await w.pregnancy(forgotten, { dueOn: '2020-01-01' }); // never ended in the record
  await w.death(forgotten, '2026-12-01 10:00', { place: 'ON_ARRIVAL' });
  await w.death(await w.patient('MALE', '1960-01-01'), '2026-12-01 10:00', { place: 'ELSEWHERE' });
  await w.death(await w.patient('MALE', '1960-01-01'), '2026-12-16 00:00');

  // --- Operations
  await w.surgery(s1.id, '2026-12-11 10:00', 'Hip  nail', { isEmergency: true });
  await w.surgery(s8.id, '2026-12-15 23:00', 'hip nail', { begun: '2026-12-16 00:01' }); // began after the month
  await w.surgery(s8.id, '2026-11-16 23:00', 'Hip nail', { begun: '2026-11-17 00:00' });
  await w.surgery(s8.id, '2026-12-01 10:00', 'Appendix');
  await w.surgery(s8.id, '2026-12-02 10:00', 'Appendix', { begun: null, status: 'CANCELLED' });
  await w.surgery(s8.id, '2026-12-03 10:00', 'Appendix', { begun: null, status: 'PLANNED' });

  // --- Tests, examinations, blood, vaccinations, letters
  const { hospitalId, doctorId } = w;
  const newTest = (name) => prisma.labTest.create({ data: { hospitalId, name, sample: 'BLOOD', price: 1 } });
  const [sugar, urine] = [await newTest('Sugar'), await newTest('Urine')];
  const labOrder = (patientId, tests, more) => prisma.labOrder.create({ data: { hospitalId, patientId, orderedById: doctorId, status: 'SAMPLED', createdAt: at('2026-11-10'), ...more, tests: { create: tests.map(({ id, name }) => ({ testId: id, name, sample: 'BLOOD', price: 1 })) } }, include: { tests: { orderBy: { id: 'asc' } } } });
  const result = (orderTest, when, version = 1) => prisma.labReport.create({ data: { orderTestId: orderTest.id, version, reason: version > 1 ? 'x' : null, enteredById: doctorId, createdAt: at(when) } });
  const o1 = await labOrder(girl, [sugar, urine]);
  await result(o1.tests[0], '2026-11-17 00:00');
  await result(o1.tests[0], '2026-11-18 00:00', 2);
  await result(o1.tests[1], '2026-12-16 00:00');
  const o2 = await labOrder(man, [sugar]);
  await result(o2.tests[0], '2026-12-15 23:59');
  const outside = await prisma.outsideLab.create({ data: { hospitalId, name: 'Away' } });
  await prisma.sendOut.create({ data: { hospitalId, orderId: o2.id, labId: outside.id, sentById: doctorId, requestKey: key(), tests: { create: { orderTestId: o2.tests[0].id } } } });
  const o3 = await labOrder(man, [sugar]);
  await result(o3.tests[0], '2026-11-16 23:59');
  await result(o3.tests[0], '2026-11-20 10:00', 2); // only the correction is in the month

  const [chest, womb] = await Promise.all([['Chest', 'XRAY'], ['Womb', 'ULTRASOUND']].map(([name, kind]) => prisma.imagingStudy.create({ data: { hospitalId, name, kind, price: 1 } })));
  const picture = (patientId, { id, name, kind }, takenAt) => prisma.imagingOrder.create({ data: { hospitalId, patientId, orderedById: doctorId, status: 'WAITING', studies: { create: { studyId: id, name, kind, price: 1, takenAt: takenAt && at(takenAt), takenById: takenAt ? doctorId : null } } } });
  await picture(man, chest, '2026-11-17 00:00');
  await picture(girl, chest, '2026-12-15 23:59');
  await picture(girl, womb, '2026-12-16 00:00');
  await picture(girl, womb, null);

  const donor = await prisma.bloodDonor.create({ data: { hospitalId, donorNo: 1, name: 'Secret donor', gender: 'MALE', dateOfBirth: day('1990-01-01'), phone: '9841000000', addedById: doctorId, requestKey: key() } });
  const donation = (when) => prisma.bloodDonation.create({ data: { hospitalId, donorId: donor.id, donatedOn: day(when), fitNote: 'x', takenById: doctorId, requestKey: key() } });
  const unit = (component, more) => prisma.bloodUnit.create({ data: { hospitalId, unitNo: ++keys, component, bloodGroup: 'O+', volumeMl: 300, expiresAt: at('2027-03-01'), addedById: doctorId, createdAt: at('2026-11-10'), ...more } });
  const [d1, d2] = [await donation(FIRST), await donation('2026-12-16')];
  const cells = await unit('RED_CELLS', { donationId: d1.id });
  await unit('PLASMA', { donationId: d1.id, status: 'DISCARDED', closedAt: at('2026-12-15 23:59'), closedById: doctorId, closeReason: 'x' });
  await unit('RED_CELLS', { donationId: d2.id });
  const bought = await unit('RED_CELLS', { source: 'Elsewhere', sourceNo: '1', createdAt: at('2026-12-15 23:59') });
  await unit('RED_CELLS', { source: 'Elsewhere', sourceNo: '2', createdAt: at('2026-12-16 00:00') });
  const request = await prisma.bloodRequest.create({ data: { hospitalId, patientId: old, component: 'RED_CELLS', units: 2, urgency: 'URGENT', reason: 'x', requestKey: key(), requestedById: doctorId } });
  const give = async ({ id: unitId }, when, reacted) => {
    const match = await prisma.bloodMatch.create({ data: { hospitalId, requestId: request.id, unitId, result: 'COMPATIBLE', matchedById: doctorId } });
    // The database asks for an issued unit; its rules are set aside for this one.
    const [, { id: transfusionId }] = await prisma.$transaction([
      prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
      prisma.transfusion.create({ data: { hospitalId, patientId: old, unitId, matchId: match.id, startedAt: at(when), startedById: doctorId, checkedById: w.otherDoctorId } }),
    ]);
    if (reacted) await prisma.transfusionReaction.create({ data: { transfusionId, signs: 'x', reportedById: doctorId } });
  };
  await give(cells, '2026-12-15 23:59', true);
  await give(bought, '2026-12-16 00:00', true);

  const vaccine = (name, givenOn, more = {}) => prisma.vaccination.create({ data: { hospitalId, patientId: girl, vaccine: name, givenOn: day(givenOn), givenHere: true, addedById: doctorId, ...more } });
  await vaccine('BCG', FIRST, { doseNo: 1 });
  await vaccine('bcg ', LAST, { doseNo: 7 });
  await vaccine('Rabies', LAST);
  await vaccine('BCG', '2026-12-16', { doseNo: 2 });
  await vaccine('BCG', '2026-12-01', { doseNo: 2, givenHere: false });
  await vaccine('BCG', '2026-12-02', { doseNo: 2, removedAt: new Date(), removedById: doctorId, removeReason: 'x' });

  const letter = (patientId, when, more = {}) => prisma.referral.create({ data: { hospitalId, referralNo: ++keys, patientId, fromDoctorId: doctorId, toPlace: 'Secret place', reason: 'x', summary: 'x', requestKey: key(), createdAt: at(when), ...more } });
  await letter(girl, '2026-11-17 00:00');
  await letter(girl, '2026-11-17 12:00'); // the same day: once
  await letter(man, '2026-12-15 23:59', { status: 'CANCELLED' });
  await letter(man, '2026-12-16 00:00');
  await letter(man, '2026-12-15 10:00', { toPlace: null, toDoctorId: w.otherDoctorId }); // to a colleague
  await letter(hurt, '2026-11-17 01:00'); // from the emergency department, which counts its own
  await letter(still, '2026-12-01 10:00'); // from the ward
}

let mine;
let figures;
before(async () => {
  await startApp();
  mine = await newWriter();
  await build(mine);
  await build(await newWriter()); // the hospital next door, with the same month
  figures = await mine.admin.get(`/hospital/figures${MONTH}`);
  assert.equal(figures.status, 200, figures.message);
});

test('the month is the Nepali one, and its sums agree', () => {
  assert.deepEqual(figures.month, { calendar: 'BS', key: '2083-08', label: 'Mangsir 2083 BS', from: FIRST, to: LAST, isRunning: false });
  assert.equal(figures.sections.length, 11);
  for (const { key: name, tables } of figures.sections) for (const { title, note } of tables) assert.ok(note, `${name}: ${title} says what it counts`);
  assertAddsUp(figures);
});

test('outpatients: new ones, people and visits, and who was not seen', () => {
  const found = read(figures, 'outpatients');
  // 0-9, 10-14, 15-19, 20-59, 60-69, 70+, unknown, all
  assert.deepEqual(found, {
    'New patients': undefined,
    'New patients / Female': [1, 0, 0, 0, 0, 1, 0, 2],
    'New patients / Male': [0, 0, 0, 0, 0, 0, 0, 0],
    'New patients / Other': [0, 0, 0, 0, 0, 0, 1, 1],
    'New patients / All': [1, 0, 0, 0, 0, 1, 1, 3],
    'Patients seen, new ones included': undefined,
    'Patients seen, new ones included / Female': [1, 0, 0, 0, 0, 1, 0, 2],
    'Patients seen, new ones included / Male': [0, 0, 1, 0, 1, 0, 0, 2],
    'Patients seen, new ones included / Other': [0, 0, 0, 0, 0, 0, 1, 1],
    'Patients seen, new ones included / All': [1, 0, 1, 0, 1, 1, 1, 5],
    Visits: undefined,
    'Visits / Female': [1, 1, 0, 0, 0, 2, 0, 4],
    'Visits / Male': [0, 0, 1, 0, 1, 0, 0, 2],
    'Visits / Other': [0, 0, 0, 0, 0, 0, 1, 1],
    'Visits / All': [1, 1, 1, 0, 1, 2, 1, 7],
  });
  assert.deepEqual(read(figures, 'outpatients', 1), {
    Eyes: [2, 4, 6], 'Eyes / Dr One': [2, 4, 5], 'Eyes / Dr Two': [0, 1, 1],
    'No department': [1, 1, 1], 'No department / Dr One': [1, 1, 1], 'Whole hospital': [3, 5, 7],
  });
});

test('emergency: arrivals, the first look and the end, as the report has them', async () => {
  assert.deepEqual(read(figures, 'emergency')['Arrivals / All'], [0, 0, 1, 0, 1, 0, 1, 3]);
  assert.deepEqual(read(figures, 'emergency')['Arrivals / Female'], [0, 0, 0, 0, 1, 0, 0, 1]);
  const priorities = read(figures, 'emergency', 1);
  assert.deepEqual([priorities['1. At once'], priorities['2. Very urgent'], priorities['4. Less urgent'], priorities['Never judged']], [[1, 0, 0, 1], [0, 1, 0, 1], [0, 0, 0, 0], [0, 1, 0, 1]]);
  const ends = read(figures, 'emergency', 2);
  assert.deepEqual([ends.Admitted, ends['Sent to another hospital'], ends['Left without being seen'], ends['Not ended yet'], ends.All], [[1, 0, 0, 1], [0, 1, 0, 1], [0, 1, 0, 1], [0, 0, 0, 0], [1, 2, 0, 3]]);
  const report = await mine.admin.get(`/hospital/reports/emergency?from=${FIRST}&to=${LAST}`);
  assert.equal(report.totals.came, 3);
  assert.deepEqual([report.outcomes.ADMITTED, report.outcomes.REFERRED, report.outcomes.LEFT_UNSEEN], [1, 1, 1]);
});

test('inpatients: who was there, nights at midnight, and how they left', async () => {
  const found = read(figures, 'inpatients');
  assert.deepEqual(found, {
    Beds: [null, null, null, 4],
    'In a bed when the month began': [1, 2, 0, 3], // still; long, early
    Admitted: [3, 2, 0, 5], // old, again twice; ill, alive
    Left: [2, 4, 0, 6],
    'In a bed when the month ended': [2, 0, 0, 2], // still, again
    'Days in bed': [2 + 0 + 2 + 29, 28 + 0 + 2 + 1, 0, 64],
    'Average stay of those who left, in days': [1, 19.8, null, 13.5], // 2/2, (75 + 1 + 2 + 1)/4, 81/6
    'Beds in use, percent': [null, null, null, 55.2], // 64 of 4 × 29
  });
  const left = read(figures, 'inpatients', 1);
  // up to 28 days, under 1 year, 1-4, 5-14, 15-19, 20s, 30s, 40s, 50s, 60s, 70+, unknown, all
  assert.deepEqual(left['Went home / Female'], [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(left['Went home / Male'], [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.deepEqual(left['Left against advice / Male'], [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(left['Died within 48 hours of admission / All'], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1]);
  assert.deepEqual(left['Died 48 hours or more after admission / Male'], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1]);
  assert.deepEqual(left['Not written down / Male'], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
  assert.deepEqual(left['All who left / All'], [1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 2, 1, 6]);
  const report = await mine.admin.get(`/hospital/reports/beds?from=${FIRST}&to=${LAST}`);
  assert.deepEqual([report.admitted, report.discharged, report.averageDays, report.totals.fullPercent], [5, 6, 14.5, 55.2]);
});

test('diagnoses: by code, once a visit or stay, and how many have none', () => {
  assert.deepEqual(read(figures, 'diagnoses'), {
    'Visits of outpatients': [6, 1, 7], // both of the woman's visits that day; not the one of 8 December
    'Emergency visits': [2, 1, 3],
    'Stays on a ward': [2, 4, 6],
    All: [10, 6, 16],
  });
  const visits = read(figures, 'diagnoses', 1);
  assert.deepEqual(Object.keys(visits).filter((name) => !name.includes('/')), ['J06 Cold', 'I10', 'S06', 'All diagnoses']);
  assert.deepEqual(visits['J06 Cold / Female'], [0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
  assert.deepEqual(visits['J06 Cold / All'], [0, 0, 0, 2, 0, 0, 0, 0, 0, 1, 0, 1, 4]);
  assert.deepEqual(visits['I10 / All'], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1]);
  assert.equal(visits['I10 / Male'], undefined);
  assert.equal(visits['All diagnoses / All'].at(-1), 6);
  assert.deepEqual(read(figures, 'diagnoses', 2)['S72 / All'], [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 2]);
  assert.match(figures.sections.find(({ key }) => key === 'diagnoses').tables[0].note, /1 written this month with a code is left out/);
});

test('births: corrected ones once, twins together, week and weight at their borders', () => {
  const mothers = read(figures, 'births');
  // under 20, 20-34, 35+, unknown, all
  assert.deepEqual(Object.fromEntries(Object.entries(mothers).filter(([, cells]) => cells?.at(-1))), {
    'How the baby was born / Normal': [0, 0, 0, 1, 1],
    'How the baby was born / Vacuum': [1, 0, 0, 0, 1],
    'How the baby was born / Caesarean, urgent': [0, 0, 1, 0, 1],
    'Weeks of pregnancy / 28 to 36 weeks': [0, 0, 1, 0, 1],
    'Weeks of pregnancy / 37 to 41 weeks': [1, 0, 0, 0, 1],
    'Weeks of pregnancy / Weeks unknown': [0, 0, 0, 1, 1],
    'Which birth of hers / Her first birth': [1, 0, 0, 0, 1],
    'Which birth of hers / Second to fourth': [0, 0, 1, 0, 1],
    'Which birth of hers / Fifth or later': [0, 0, 0, 1, 1],
    'All mothers': [1, 0, 1, 1, 3],
  });
  assert.deepEqual(read(figures, 'births', 1), {
    'Born alive': [1, 1, 0, 2], 'Born alive / Under 2500 g': [1, 0, 0, 1], 'Born alive / 2500 g and over': [0, 1, 0, 1], 'Born alive / Not weighed': [0, 0, 0, 0],
    'Born dead': [0, 1, 1, 2], 'Born dead / Under 2500 g': [0, 1, 0, 1], 'Born dead / 2500 g and over': [0, 0, 0, 0], 'Born dead / Not weighed': [0, 0, 1, 1],
    'All babies': [1, 2, 1, 4],
  });
  assert.deepEqual(read(figures, 'births', 2), { 'One baby': [2, 1, 1], Twins: [1, 1, 1], 'Three or more': [0, 0, 0], All: [3, 2, 2] });
});

test('deaths: everybody once, in the first line that fits', () => {
  assert.deepEqual(read(figures, 'deaths'), {
    'Newborns up to 7 days old': [0, 1, 0, 1],
    'Newborns 8 to 28 days old': [1, 0, 0, 1],
    'Women in pregnancy or within 42 days after it': [1, 0, 0, 1],
    'Within 30 days after an operation': [1, 0, 0, 1], // old, the day after hers
    Others: [2, 1, 0, 3], // 29 days old, 43 days after a birth; ill
    'All who died here': [5, 2, 0, 7],
    'Dead on arrival': [1, 0, 0, 1],
    'Died elsewhere, written in the record here': [0, 1, 0, 1],
  });
});

test('operations, tests, examinations, blood, vaccinations and letters', async () => {
  assert.deepEqual(read(figures, 'operations'), { Planned: [2, 0, 0, 2], Urgent: [1, 0, 0, 1], 'All operations': [3, 0, 0, 3], Cancelled: [1, 0, 0, 1] });
  const names = read(figures, 'operations', 1);
  assert.deepEqual([names['Hip nail'], names.Appendix, names.All], [[1, 1, 2, 0, 0, 2], [1, 0, 1, 0, 0, 1], [2, 1, 3, 0, 0, 3]]);
  const theatre = await mine.admin.get(`/hospital/reports/theatre?from=${FIRST}&to=${LAST}`);
  assert.equal(theatre.totals.cancelled, 1);

  assert.deepEqual(read(figures, 'tests'), { Sugar: [1, 1, 0, 2, 1], 'All tests': [1, 1, 0, 2, 1] });
  const pictures = read(figures, 'tests', 1);
  assert.deepEqual([pictures['X-ray'], pictures['X-ray / Chest'], pictures.Ultrasound, pictures['All examinations']], [[1, 1, 0, 2], [1, 1, 0, 2], [0, 0, 0, 0], [1, 1, 0, 2]]);

  const blood = read(figures, 'blood'); // collected, from others, given, thrown away, reactions
  assert.deepEqual([blood['Red cells'], blood.Plasma, blood['All units']], [[1, 1, 1, 0, 1], [1, 0, 0, 1, 0], [2, 1, 1, 1, 1]]);
  assert.match(figures.sections.find(({ key }) => key === 'blood').tables[0].note, /^1 person gave blood/);
  assert.deepEqual(read(figures, 'vaccinations'), { BCG: [1, 0, 0, 0, 1, 0, 2], Rabies: [0, 0, 0, 0, 0, 1, 1], 'All vaccinations': [1, 0, 0, 0, 1, 1, 3] });
  assert.deepEqual(read(figures, 'referrals'), {
    Outpatients: [1, 0, 0, 1], Emergency: [0, 1, 0, 1], Wards: [0, 0, 0, 0], 'All sent elsewhere': [1, 1, 0, 2],
    'Arrived in the emergency department, sent by another hospital': [0, 1, 0, 1],
  });
});

test('an international month has other events, and the months after each other lose none', async () => {
  const november = await mine.admin.get('/hospital/figures?calendar=AD&month=2026-11');
  assert.deepEqual([november.month.label, november.month.from, november.month.to], ['November 2026', '2026-11-01', '2026-11-30']);
  assertAddsUp(november);
  const visits = read(november, 'outpatients');
  assert.deepEqual(visits['New patients / All'], [1, 0, 0, 1, 0, 0, 0, 2]); // the girl; the man, 59 on the 16th
  assert.equal(visits['Visits / All'].at(-1), 2);
  assert.deepEqual([read(november, 'births')['All mothers'].at(-1), read(november, 'operations')['All operations'].at(-1)], [3, 2]); // with 16 November; 14 and 17 November
  const december = await mine.admin.get('/hospital/figures?calendar=AD&month=2026-12');
  assert.equal(read(december, 'outpatients')['Visits / All'].at(-1), 6 + 2); // and the two of 16 December
  assert.equal(read(december, 'inpatients')['In a bed when the month began'].at(-1), read(november, 'inpatients')['In a bed when the month ended'].at(-1));
});

test('who may see them, no names, and the audit log knows what was taken out', async () => {
  for (const path of ['', '/paper']) assert.equal((await mine.desk.get(`/hospital/figures${path}${MONTH}`)).status, 403);
  assert.equal((await mine.doctor.get(`/hospital/figures${MONTH}`)).status, 200);
  for (const role of ['NURSE', 'PHARMACIST', 'LAB_TECHNICIAN', 'RADIOGRAPHER', 'ACCOUNTANT', 'STAFF']) {
    assert.equal((await (await newStaff(mine.admin, role)).me.get(`/hospital/figures${MONTH}`)).status, 403, role);
  }
  assert.ok(!JSON.stringify(figures).includes('Secret'), 'nothing somebody typed about a patient');
  const { success, hospital, ...paper } = await mine.admin.get(`/hospital/figures/paper${MONTH}`);
  assert.ok(success && hospital.name);
  assert.deepEqual(paper.sections, figures.sections, 'the paper says the same as the page');
  await mine.admin.get(`/hospital/figures/file${MONTH}`).catch(() => {}); // a file, not JSON
  // A file is written into the log once it has left.
  let entries = [];
  for (let tries = 0; tries < 50 && entries.length < 2; tries += 1) {
    if (tries) await new Promise((resolve) => setTimeout(resolve, 100));
    entries = await prisma.auditEntry.findMany({ where: { hospitalId: mine.hospitalId, address: { contains: 'figures' } }, orderBy: { id: 'asc' } });
  }
  assert.deepEqual(entries.map((entry) => [entry.text, entry.patientId]), [['Printed the monthly figures: Mangsir 2083 BS', null], ['Downloaded the monthly figures: Mangsir 2083 BS', null]]);
});

test('the file says the same as the page, and a formula stays text', async () => {
  const { figuresFile } = await import('../src/services/hospital/figures.service.js');
  const hospital = await prisma.hospital.findUnique({ where: { id: mine.hospitalId } });
  await prisma.labTest.updateMany({ where: { hospitalId: mine.hospitalId, name: 'Sugar' }, data: { name: '=1+1' } });
  const { name, text } = await figuresFile(hospital, { calendar: 'BS', month: '2083-08' });
  assert.equal(name, `monthly-figures-${FIRST}-to-${LAST}.csv`);
  const lines = text.split('\r\n');
  assert.ok(lines.includes('Visits,Female,1,1,0,0,0,2,0,4'));
  assert.ok(lines.includes('Visits,All,1,1,1,0,1,2,1,7'));
  assert.ok(lines.includes(',Whole hospital,3,5,7'));
  assert.ok(lines.includes("'=1+1,1,1,0,2,1") || lines.includes(",'=1+1,1,1,0,2,1"));
  assert.ok(!text.includes('Secret'));
});

test('the running month, an empty hospital, and months that can’t be asked for', async () => {
  const { admin, hospitalId } = await newHospital();
  const now = await admin.get('/hospital/figures');
  const today = adToBs(localDay());
  assert.deepEqual([now.status, now.month.isRunning, now.month.label], [200, true, `${BS_MONTHS[today.month - 1]} ${today.year} BS`]);
  assert.match(now.remarks.join(' '), /not over yet/);
  assertAddsUp(now);
  for (const { tables } of now.sections) for (const { rows, empty } of tables) assert.ok(rows.length || empty);
  const long = await admin.get('/hospital/figures?month=2070-01');
  assert.match(long.remarks[0], /began with this system on .* after this month/);
  await prisma.hospital.update({ where: { id: hospitalId }, data: { createdAt: at('2026-12-01') } });
  assert.match((await admin.get(`/hospital/figures${MONTH}`)).remarks[0], /1 December 2026 \(15 Mangsir 2083 BS\)\. What came before/);
  const next = today.month === 12 ? `${today.year + 1}-01` : `${today.year}-${String(today.month + 1).padStart(2, '0')}`;
  for (const bad of ['month=2083', 'month=2083-13', 'month=2083-00', 'month=1999-12', 'month=2091-01', `month=${next}`, 'calendar=AD&month=2100-01', 'calendar=AD&month=1900-01', 'calendar=XX', 'calendar=constructor', 'month=2083-08&month=2083-07', "month=2083-08'--", 'month=']) {
    assert.equal((await admin.get(`/hospital/figures?${bad}`)).status, 400, bad);
  }
});

test('the Nepali calendar goes there and back, one day after the other', () => {
  let next = bsToAd(MIN_BS_YEAR, 1, 1);
  for (let year = MIN_BS_YEAR; year <= MAX_BS_YEAR; year += 1) {
    for (let month = 1; month <= 12; month += 1) {
      assert.equal(bsToAd(year, month, 1), next);
      const length = bsMonthDays(year, month);
      assert.deepEqual(adToBs(moveDay(next, length - 1)), { year, month, day: length });
      next = moveDay(next, length);
    }
  }
});

