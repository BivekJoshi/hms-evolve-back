import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { atMinute, localDay } from '../src/utils/localTime.js';
import { moveDay } from '../src/utils/payMath.js';
import { newDoctor, newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `meal-test-${++keys}`;
const AT = '/hospital/meals';
const today = localDay();

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}

/** A ward of 12 beds with somebody in bed 2 and in bed 10. */
async function newWard() {
  const { admin, hospitalId } = await newHospital();
  const doctor = await newDoctor(admin);
  const people = {};
  for (const [name, role] of Object.entries({ desk: 'RECEPTIONIST', nurse: 'NURSE', cook: 'STAFF' })) people[name] = (await newStaff(admin, role)).me;
  const { desk, cook } = people;
  const { wards: [ward] } = await must(admin.post('/hospital/wards', { name: 'General', dailyPrice: 100, bedCount: 12 }));
  const admit = async (bed) => {
    const patient = await newPatient(desk);
    const { admission } = await must(desk.post('/hospital/admissions', { patientId: patient.id, doctorId: doctor.id, bedId: ward.beds[bed - 1].id }));
    return { patient, id: admission.id };
  };
  const [ten, two] = [await admit(10), await admit(2)];
  const { times } = await must(admin.get(`${AT}/times`));
  const list = async (mealId = times[1].id, day = today) => (await must(cook.get(`${AT}?mealId=${mealId}&day=${day}`))).list;
  const mark = (admissionId, isTaken = true, more = {}) => cook.post(`${AT}/marks`, { mealId: times[1].id, day: today, marks: [{ admissionId, isTaken }], ...more });
  return { admin, hospitalId, doctor: doctor.me, ...people, ward, admit, two, ten, times, list, mark };
}

test('meals: three to begin with, renamed, timed and priced by the hospital', async () => {
  const { admin, cook, nurse, times } = await newWard();
  assert.deepEqual(times.map((time) => [time.name, time.startsAt, time.price]), [['Breakfast', '08:00', null], ['Lunch', '13:00', null], ['Dinner', '19:00', null]]);
  const { service } = await must(admin.post('/hospital/services', { name: 'Lunch', price: 150 }));
  const { times: changed } = await must(admin.put(`${AT}/times/${times[1].id}`, { name: 'Midday meal', startsAt: '12:30', serviceId: service.id }));
  assert.deepEqual([changed[1].name, changed[1].startsAt, changed[1].price], ['Midday meal', '12:30', 150]);
  await must(admin.post(`${AT}/times`, { name: 'Tea', startsAt: '16:00' }));
  assert.equal((await must(admin.put(`${AT}/times/${times[2].id}`, { isActive: false }))).times.at(-1).name, 'Dinner');
  for (const bad of [{ name: '' }, { startsAt: '25:00' }, { startsAt: '24:00' }, { startsAt: null }, { serviceId: 999999 }]) {
    assert.equal((await admin.post(`${AT}/times`, { name: 'Supper', startsAt: '20:00', ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await admin.post(`${AT}/times`, { name: 'tea', startsAt: '20:00' })).status, 409);
  assert.equal((await cook.get(`${AT}/times`)).status, 403);
  assert.deepEqual((await must(nurse.get(AT))).list.meals.map((meal) => meal.name), ['Breakfast', 'Midday meal', 'Tea']);
});

test('a diet is set by a nurse or doctor, and every earlier one stays', async () => {
  const { admin, desk, cook, nurse, doctor, two, hospitalId } = await newWard();
  const at = `/hospital/records/${two.patient.id}/diet`;
  await must(nurse.post(`/hospital/records/${two.patient.id}/allergies`, { substance: 'Peanuts', isSevere: true }));
  await must(nurse.post(`/hospital/records/${two.patient.id}/allergies`, { substance: 'Penicillin' }));
  const { section: none } = await must(nurse.get(at));
  assert.deepEqual([none.current, none.stay.id, none.allergies.map((allergy) => allergy.isFood)], [null, two.id, [null, null]]);
  await must(nurse.post(at, { diet: 'DIABETIC', note: 'Likes tea', foodAllergyIds: [none.allergies[0].id] }));
  const { section } = await must(doctor.post(at, { diet: 'OTHER', other: 'No milk' }));
  assert.deepEqual([section.current.diet, section.current.other, section.rows.map((row) => row.diet)], ['OTHER', 'No milk', ['OTHER', 'DIABETIC']]);
  assert.deepEqual(section.allergies.map((allergy) => [allergy.substance, allergy.isFood]), [['Peanuts', true], ['Penicillin', false]]);
  for (const bad of [{ diet: 'KETO' }, { diet: 'OTHER' }, { diet: 'SOFT', foodAllergyIds: 'x' }]) assert.equal((await nurse.post(at, bad)).status, 400, JSON.stringify(bad));
  for (const person of [admin, desk, cook]) {
    assert.equal((await person.get(at)).status, 403);
    assert.equal((await person.post(at, { diet: 'SOFT' })).status, 403);
  }
  const outside = await newPatient(desk);
  assert.equal((await nurse.post(`/hospital/records/${outside.id}/diet`, { diet: 'SOFT' })).status, 404);
  await assert.rejects(prisma.stayDiet.updateMany({ where: { hospitalId }, data: { diet: 'NORMAL' } }));
});

test("the kitchen's list: beds in order, diets and what they can't have, and nothing of the illness", async () => {
  const { admin, desk, nurse, doctor, cook, two, ten, list } = await newWard();
  await must(nurse.post(`/hospital/records/${two.patient.id}/allergies`, { substance: 'Peanuts', reaction: 'Swollen face', isSevere: true }));
  await must(nurse.post(`/hospital/records/${two.patient.id}/diet`, { diet: 'LOW_SALT', note: 'Small portion' }));
  await must(doctor.post(`/hospital/admissions/${two.id}/rounds`, { diagnosis: 'Kidney failure', findings: 'Weak', editor: key() }));
  const { wards: [{ name, patients }], meal } = await list();
  assert.deepEqual([name, meal.name, patients.map((row) => row.bedName)], ['General', 'Lunch', ['2', '10']]);
  assert.deepEqual(patients[0], {
    admissionId: two.id, patientId: two.patient.id, name: two.patient.name, wardName: 'General', bedName: '2', diet: 'LOW_SALT', dietWords: null, note: 'Small portion',
    foodWarnings: [{ substance: 'Peanuts', isSevere: true }], allergiesAsked: true, serving: null,
  });
  assert.deepEqual([patients[1].admissionId, patients[1].diet, patients[1].allergiesAsked], [ten.id, null, false]);
  for (const word of ['Kidney', 'Weak', 'Swollen']) assert.ok(!JSON.stringify(await cook.get(AT)).includes(word), word);
  // A diet can tell the illness: not for the admin and the front desk
  for (const person of [admin, desk]) assert.equal((await person.get(AT)).status, 403);
  // What isn't to food is left out once somebody has said so
  const [allergy] = (await must(nurse.get(`/hospital/records/${two.patient.id}/diet`))).section.allergies;
  assert.equal(allergy.isFood, null);
  await must(nurse.post(`/hospital/records/${two.patient.id}/diet`, { diet: 'NORMAL', foodAllergyIds: [] }));
  assert.deepEqual((await list()).wards[0].patients[0].foodWarnings, []);
  assert.deepEqual((await list(undefined, moveDay(today, -1))).wards, []); // nobody was here yesterday
});

test('served, not taken, and marked by mistake', async () => {
  const { nurse, two, ten, list, mark, times, cook } = await newWard();
  assert.equal((await mark(two.id)).code, 'NO_DIET');
  await must(mark(two.id, true, { anyway: ['NO_DIET'] }));
  await must(nurse.post(`/hospital/records/${ten.patient.id}/diet`, { diet: 'NOTHING' }));
  assert.equal((await mark(ten.id, true, { anyway: ['NO_DIET', 'NOTHING_BY_MOUTH'] })).code, 'NOTHING_BY_MOUTH');
  await must(mark(ten.id, false));
  await must(mark(ten.id, false)); // the same again
  assert.equal((await mark(two.id, false)).code, 'ALREADY_MARKED');
  const { wards: [{ patients }] } = await list();
  assert.deepEqual(patients.map((row) => row.serving.isTaken), [true, false]);
  const taken = await must(cook.post(`${AT}/marks/${patients[0].serving.id}/cancel`, { reason: 'Wrong bed' }));
  assert.equal(taken.list.wards[0].patients[0].serving, null);
  await must(mark(two.id, false));
  assert.equal(await prisma.mealServing.count({ where: { admissionId: two.id } }), 2); // the mistake is still there
  const { section } = await must(nurse.get(`/hospital/records/${two.patient.id}/diet`));
  assert.deepEqual(section.meals.map((meal) => [meal.mealName, meal.isTaken]), [['Lunch', false]]);
  for (const bad of [{ day: moveDay(today, 1) }, { day: moveDay(today, -2) }, { mealId: 999999 }, { marks: [] }, { marks: [{ admissionId: two.id }] }, { day: moveDay(today, -1) }]) {
    assert.equal((await mark(two.id, true, { anyway: ['NO_DIET'], ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await list(times[0].id)).wards[0].patients[0].serving, null); // breakfast is another meal
});

test('a meal with a price goes onto the account once, and off it again', async () => {
  const { admin, desk, nurse, cook, doctor, two, ten, times, list, mark } = await newWard();
  const { service } = await must(admin.post('/hospital/services', { name: 'Patient lunch', price: 150 }));
  await must(admin.put(`${AT}/times/${times[1].id}`, { name: 'Lunch', startsAt: '13:00', serviceId: service.id }));
  for (const { patient } of [two, ten]) await must(nurse.post(`/hospital/records/${patient.id}/diet`, { diet: 'NORMAL' }));
  const total = async (id) => (await must(desk.get(`/hospital/admissions/${id}`))).admission.total;
  // Both at once, and the same from two people at the same moment
  const both = { mealId: times[1].id, marks: [two, ten].map(({ id }) => ({ admissionId: id, isTaken: true })) };
  await Promise.all([cook, nurse].map((person) => must(person.post(`${AT}/marks`, both))));
  assert.deepEqual([await total(two.id), await total(ten.id)], [250, 250]);
  const { admission } = await must(desk.get(`/hospital/admissions/${two.id}`));
  assert.ok(admission.account.lines.some((line) => line.description === 'Patient lunch' && line.unitPrice === 150 && line.quantity === 1));

  const [first] = (await list()).wards[0].patients;
  await must(cook.post(`${AT}/marks/${first.serving.id}/cancel`, {}));
  assert.equal(await total(two.id), 100);
  await must(mark(two.id, false)); // not taken: free
  assert.equal(await total(two.id), 100);

  // Paid and gone: what was served stays, and nothing new can be added
  await must(doctor.post(`/hospital/admissions/${ten.id}/summary`, { diagnosis: 'Better', editor: key() }));
  await must(desk.post(`/hospital/admissions/${ten.id}/discharge`, { payment: { method: 'CASH', requestKey: key(), expectedTotal: 250 } }));
  const gone = (await list()).wards[0].patients.find((row) => row.admissionId === ten.id);
  assert.equal(gone.serving.isTaken, true);
  assert.equal((await cook.post(`${AT}/marks/${gone.serving.id}/cancel`, {})).code, 'ACCOUNT_CLOSED');
  const dinner = { mealId: times[2].id, marks: [two, ten].map(({ id }) => ({ admissionId: id, isTaken: true })) };
  const answer = await must(cook.post(`${AT}/marks`, dinner));
  assert.equal(answer.refused.length, 1);
  assert.equal(await total(two.id), 100); // dinner has no price
  assert.equal((await list(times[2].id)).wards[0].patients.length, 1);
});

test("yesterday's meals go by the diet and the bed there were then", async () => {
  const { desk, nurse, ward, admit, two, ten, times, list, mark } = await newWard();
  const late = await admit(5);
  const yesterday = moveDay(today, -1);
  const diet = ({ patient }, kind) => must(nurse.post(`/hospital/records/${patient.id}/diet`, { diet: kind }));
  await diet(two, 'NOTHING');
  await diet(ten, 'SOFT');
  const cameAt = ({ id }, moment) => [
    prisma.$executeRaw`UPDATE admissions SET admitted_at = ${moment} WHERE id = ${id}`,
    prisma.$executeRaw`UPDATE bed_stays SET started_at = ${moment} WHERE admission_id = ${id}`,
    prisma.$executeRaw`UPDATE stay_diets SET created_at = ${moment} WHERE admission_id = ${id}`,
  ];
  await prisma.$transaction([
    prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
    ...[two, ten].flatMap((stay) => cameAt(stay, atMinute(yesterday, 9 * 60))),
    ...cameAt(late, atMinute(yesterday, 14 * 60)),
  ]);
  await diet(two, 'NORMAL');
  await diet(ten, 'NOTHING');
  await must(desk.post(`/hospital/admissions/${ten.id}/move`, { bedId: ward.beds[6].id }));

  const then = async () => (await list(times[1].id, yesterday)).wards[0].patients.map((row) => [row.admissionId, row.bedName, row.diet, row.serving?.isTaken ?? null]);
  assert.deepEqual(await then(), [[two.id, '2', 'NOTHING', null], [ten.id, '10', 'SOFT', null]]);
  assert.equal((await mark(two.id, true, { day: yesterday })).code, 'NOTHING_BY_MOUTH');
  await must(mark(two.id, false, { day: yesterday }));
  await must(mark(ten.id, true, { day: yesterday }));
  assert.equal((await mark(late.id, true, { day: yesterday, anyway: ['NO_DIET'] })).status, 400); // came after lunch
  assert.deepEqual(await then(), [[two.id, '2', 'NOTHING', false], [ten.id, '10', 'SOFT', true]]);
  assert.equal((await mark(ten.id)).code, 'NOTHING_BY_MOUTH'); // today it is another diet
});

test('a meal of days ago stays as it was marked', async () => {
  const { cook, two, mark, list } = await newWard();
  await must(mark(two.id, true, { anyway: ['NO_DIET'] }));
  const [{ serving }] = (await list()).wards[0].patients;
  const setDay = (day) => prisma.$transaction([prisma.$executeRaw`SET LOCAL session_replication_role = replica`, prisma.$executeRaw`UPDATE meal_servings SET day = ${day}::date WHERE id = ${serving.id}`]);
  const takeBack = () => cook.post(`${AT}/marks/${serving.id}/cancel`, {});
  await setDay(moveDay(today, -2));
  assert.equal((await takeBack()).code, 'TOO_LATE');
  await setDay(moveDay(today, -1));
  await must(takeBack());
});

test('who has eaten here was not admitted by mistake, even if the meal was free', async () => {
  const { desk, cook, two, mark, list } = await newWard();
  await must(mark(two.id, true, { anyway: ['NO_DIET'] }));
  const cancel = () => desk.post(`/hospital/admissions/${two.id}/cancel`, { reason: 'Wrong person' });
  assert.equal((await cancel()).code, 'HAS_RECORDS');
  const [{ serving }] = (await list()).wards[0].patients;
  await must(cook.post(`${AT}/marks/${serving.id}/cancel`, {}));
  await must(mark(two.id, false));
  await must(cancel());
});
