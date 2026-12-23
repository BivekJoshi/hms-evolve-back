import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import accountsRoutes from '../src/routes/accounts.routes.js';
import admissionRoutes from '../src/routes/admission.routes.js';
import bloodRoutes from '../src/routes/blood.routes.js';
import complaintRoutes from '../src/routes/complaint.routes.js';
import hospitalRoutes from '../src/routes/hospital.routes.js';
import hrRoutes from '../src/routes/hr.routes.js';
import imagingRoutes from '../src/routes/imaging.routes.js';
import figuresRoutes from '../src/routes/figures.routes.js';
import incidentRoutes from '../src/routes/incident.routes.js';
import labRoutes from '../src/routes/lab.routes.js';
import ambulanceRoutes from '../src/routes/ambulance.routes.js';
import emergencyRoutes from '../src/routes/emergency.routes.js';
import cleaningRoutes from '../src/routes/cleaning.routes.js';
import equipmentRoutes from '../src/routes/equipment.routes.js';
import certificateRoutes from '../src/routes/certificate.routes.js';
import mealRoutes from '../src/routes/meal.routes.js';
import packageRoutes from '../src/routes/package.routes.js';
import storeRoutes from '../src/routes/store.routes.js';
import licenceRoutes from '../src/routes/licence.routes.js';
import listFileRoutes from '../src/routes/list.routes.js';
import pharmacyRoutes from '../src/routes/pharmacy.routes.js';
import purchasingRoutes from '../src/routes/purchasing.routes.js';
import recordRoutes from '../src/routes/record.routes.js';
import taskRoutes from '../src/routes/task.routes.js';
import theatreRoutes from '../src/routes/theatre.routes.js';
import websiteRoutes from '../src/routes/website.routes.js';
import { localDay } from '../src/utils/localTime.js';
import { browser, HERE, newDoctor, newHospital, newPatient, newStaff, newSuperAdmin, PASSWORD, startApp, stopApp } from './helpers.js';

/**
 * Many hospitals share one server. Here one of them tries every address there is
 * with another's record numbers. The addresses are read from the routers, so a new
 * one is tried without being added here; if it needs a valid body to get as far as
 * the record, this fails until BODIES has one.
 */

let keys = 0;
const key = () => `key-${++keys}`;
const tomorrow = localDay(new Date(Date.now() + 24 * 60 * 60 * 1000));
const at = (time) => `${tomorrow}T${time}:00+05:45`;
const cash = (more) => ({ method: 'CASH', requestKey: key(), ...more });
const ROLES = ['ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'PHARMACIST', 'LAB_TECHNICIAN', 'RADIOGRAPHER', 'ACCOUNTANT', 'STAFF'];

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}

const photo = (type, fields = {}) => {
  const form = new FormData();
  if (type) form.append('type', type);
  for (const [field, value] of Object.entries(fields)) form.append(field, value);
  form.append('file', new Blob([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])]), 'card.png');
  return form;
};

/** A hospital with one of everything. Every name in it starts with `mark`. */
async function fullHospital(mark) {
  const { admin, hospitalId } = await newHospital();
  await prisma.hospital.update({ where: { id: hospitalId }, data: { name: `${mark} hospital` } });
  const people = { ADMIN: admin };
  const doctor = await newDoctor(admin, { name: `${mark} doctor` });
  people.DOCTOR = doctor.me;
  for (const role of ROLES.slice(2)) people[role] = (await newStaff(admin, role, `${mark} ${role}`)).me;
  const { DOCTOR, RECEPTIONIST: desk, PHARMACIST: pharmacist, LAB_TECHNICIAN: lab, RADIOGRAPHER: radiology } = people;

  const { department } = await must(admin.post('/hospital/departments', { name: `${mark} eye` }));
  await must(admin.post(`/hospital/doctors/${doctor.id}/time-off`, { startsAt: at('15:00'), endsAt: at('16:00'), reason: mark }));
  const { service } = await must(admin.post('/hospital/services', { name: `${mark} X-ray`, price: 100 }));
  const { rule: taxRule } = await must(admin.post('/hospital/tax-rules', { name: `${mark} tax`, ratePercent: 0 }));
  const { test: labTest } = await must(admin.post('/hospital/lab/tests', { name: `${mark} blood`, sample: 'BLOOD', price: 0, parts: [{ name: 'Haemoglobin', unit: 'g/dL', criticalLow: 5 }] }));
  const { study } = await must(admin.post('/hospital/imaging/studies', { name: `${mark} chest`, kind: 'XRAY', price: 0 }));
  const { insurer } = await must(admin.post('/hospital/insurers', { name: `${mark} insurer`, kind: 'PRIVATE', claimedBy: 'PATIENT', discountPercent: 10 }));
  const { wards } = await must(admin.post('/hospital/wards', { name: `${mark} ward`, dailyPrice: 10, bedCount: 5 }));
  const { medicine } = await must(pharmacist.post('/hospital/pharmacy/medicines', { name: `${mark} tablets`, strength: '1 mg', form: 'TABLET', price: 1, saleRule: 'ANYONE' }));
  await must(pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: medicine.id, batchNo: mark, expiresOn: tomorrow, quantity: 500, requestKey: key() }));

  const { supplier } = await must(pharmacist.post('/hospital/purchasing/suppliers', { name: `${mark} supplier` }));
  const { order: purchase } = await must(pharmacist.post('/hospital/purchasing/orders', { supplierId: supplier.id, lines: [{ medicineId: medicine.id, quantity: 10, unitCost: 1 }], requestKey: key() }));
  const { delivery } = await must(pharmacist.post('/hospital/purchasing/deliveries', { orderId: purchase.id, lines: [{ purchaseLineId: purchase.lines[0].id, batchNo: mark, expiresOn: tomorrow, quantity: 1, unitCost: 1 }], requestKey: key() }));
  const paidSupplier = (await must(admin.post(`/hospital/purchasing/suppliers/${supplier.id}/payments`, { amount: 1, method: 'CASH', requestKey: key() }))).supplier.payments[0];

  const patient = await newPatient(desk, { name: `${mark} patient` });
  const { insurances } = await must(desk.post(`/hospital/patients/${patient.id}/insurance`, { insurerId: insurer.id, memberNo: mark }));
  await must(desk.post(`/hospital/patients/${patient.id}/insurance/${insurances[0].id}/card`, photo()));
  await must(desk.post(`/hospital/deposits/${patient.id}`, cash({ treatment: 1000 })));

  const arrive = async (patientId) => (await must(desk.post('/hospital/appointments/walk-in', { ...HERE, patientId, doctorId: doctor.id }))).appointment;
  const visit = await arrive(patient.id);
  const path = `/hospital/appointments/${visit.id}`;
  await must(DOCTOR.post(`${path}/vitals`, { pulse: 70 }));
  await must(DOCTOR.post(`${path}/allergies`, { substance: `${mark} dust` }));
  await must(DOCTOR.post(`${path}/lab-orders`, { testIds: [labTest.id], note: mark }));
  const written = await must(DOCTOR.put(`${path}/consultation`, { diagnosis: mark, medicines: [{ medicineId: medicine.id, name: `${mark} tablets` }], warningReason: mark, finish: true }));
  await must(DOCTOR.post('/hospital/note-templates', { name: mark, advice: mark, isShared: true }));
  await must(pharmacist.post('/hospital/pharmacy/safety/pairs', { first: `${mark} pills`, second: 'Warfarin', effect: mark }));
  const { bill } = await must(desk.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity: 1, carriedOutById: doctor.id }], ...cash({ expectedTotal: 100 }) }));
  const order = await prisma.labOrder.findFirst({ where: { hospitalId } });
  await must(lab.post(`/hospital/lab/orders/${order.id}/samples`));
  const { control } = await must(lab.post('/hospital/lab/controls', { name: `${mark} control`, lotNo: mark, expiresOn: tomorrow, targets: [{ testId: labTest.id, partName: 'Haemoglobin', mean: 12, sd: 1 }] }));
  await must(lab.post(`/hospital/lab/controls/${control.id}/runs`, { values: { [control.targets[0].id]: 12 }, note: mark }));
  const { lab: outsideLab } = await must(admin.post('/hospital/lab/outside-labs', { name: `${mark} other lab` }));
  // Someone else's tests: one critical, one sent away
  const tested = await newPatient(desk, { name: `${mark} tested` });
  const { test: rareTest } = await must(admin.post('/hospital/lab/tests', { name: `${mark} rare`, sample: 'BLOOD', price: 0, parts: [{ name: 'Rare' }] }));
  const { order: ownOrder } = await must(desk.post('/hospital/lab/orders', { patientId: tested.id, testIds: [labTest.id, rareTest.id] }));
  await must(lab.post(`/hospital/lab/orders/${ownOrder.id}/samples`));
  await must(lab.put(`/hospital/lab/orders/${ownOrder.id}/results`, { tests: [{ id: ownOrder.tests[0].id, values: { 1: '3' } }] }));
  const { order: sentOrder } = await must(lab.post(`/hospital/lab/orders/${ownOrder.id}/send-outs`, { labId: outsideLab.id, testIds: [ownOrder.tests[1].id], requestKey: key() }));
  const { medicine: strong } = await must(pharmacist.post('/hospital/pharmacy/medicines', { name: `${mark} morphine`, strength: '1 mg', form: 'TABLET', price: 1, saleRule: 'CONTROLLED' }));
  await must(pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: strong.id, batchNo: mark, expiresOn: tomorrow, quantity: 5, requestKey: key() }));

  const { order: scan } = await must(desk.post('/hospital/imaging/orders', { patientId: patient.id, studyIds: [study.id], note: mark }));
  await must(radiology.post(`/hospital/imaging/orders/${scan.id}/studies/${scan.studies[0].id}/pictures`));

  const inBed = await newPatient(desk, { name: `${mark} in bed` });
  const { admission } = await must(desk.post('/hospital/admissions', { patientId: inBed.id, doctorId: doctor.id, bedId: wards[0].beds[0].id }));
  await must(desk.post(`/hospital/admissions/${admission.id}/charges`, { serviceId: service.id, requestKey: key() }));
  const stay = `/hospital/admissions/${admission.id}`;
  await must(DOCTOR.post(`${stay}/rounds`, { findings: mark, medicines: [{ name: `${mark} drops` }], editor: key() }));
  const { chart } = await must(people.NURSE.get(`${stay}/chart`));
  const onWard = { prescribedId: chart.medicines[0].id, outcome: 'GIVEN', note: mark };
  const given = (await must(people.NURSE.post(`${stay}/chart/medicines`, { ...onWard, requestKey: key() }))).chart.medicines[0].entries[0];
  const fluid = (await must(people.NURSE.post(`${stay}/chart/fluids`, { kind: 'ORAL', amountMl: 100, requestKey: key() }))).chart.fluids[0];
  const plan = (await must(people.NURSE.post(`${stay}/chart/plans`, { problem: mark, actions: mark, requestKey: key() }))).chart.plans[0];
  const { room } = await must(admin.post('/hospital/theatre/rooms', { name: `${mark} theatre` }));
  const { surgery } = await must(DOCTOR.post('/hospital/theatre/surgeries', { admissionId: admission.id, operation: mark, roomId: room.id, surgeonId: doctor.id, startsAt: new Date().toISOString(), minutes: 10, requestKey: key() }));
  const inTheatre = async (what, body) => (await must(DOCTOR.post(`/hospital/theatre/surgeries/${surgery.id}/${what}`, { requestKey: key(), ...body }))).surgery;
  for (const step of ['SIGN_IN', 'TIME_OUT']) await inTheatre('checks', { step, confirmed: [], note: mark });
  await inTheatre('team', { role: 'OTHER', name: mark });
  await inTheatre('implants', { name: mark, batchNo: mark });
  await inTheatre('samples', { name: mark });
  const theatreRecord = await inTheatre('readings', { pulse: 70, note: mark });
  await must(pharmacist.post('/hospital/pharmacy/dispense', { onStay: true, patientId: inBed.id, lines: [{ medicineId: medicine.id, quantity: 1 }], allergiesAsked: true, requestKey: key() }));

  await must(people.NURSE.post(`${stay}/leaving`, { step: 'BELONGINGS', note: mark }));
  const nurseId = (await prisma.user.findFirst({ where: { hospitalId, role: 'NURSE' } })).id;
  await must(people.NURSE.put(`${stay}/nurse`, { nurseId }));
  await must(people.NURSE.post('/hospital/ward-board/handovers', { wardId: wards[0].id, note: mark, lateReason: mark, requestKey: key() }));
  const firstBatch = await prisma.stockBatch.findFirst({ where: { medicineId: medicine.id } });
  await must(pharmacist.post(`/hospital/pharmacy/stock/${firstBatch.id}/write-off`, { kind: 'OTHER', quantity: 1, reason: mark, requestKey: key() }));
  await must(admin.post('/hospital/licences', photo(null, { kind: 'OTHER', number: mark, authority: mark, issuedOn: '2026-01-01' })));

  const { equipment } = await must(admin.post('/hospital/equipment', { name: `${mark} monitor` }));
  // An unknown patient in the emergency department, brought by our ambulance, who owes for a test
  await must(admin.put('/hospital/emergency/setup', { places: [`${mark} bed`] }));
  const { ambulance } = await must(admin.post('/hospital/ambulances', { plateNo: `${mark} 1234` }));
  const { trip } = await must(desk.post('/hospital/ambulances/trips', { callerName: mark, pickUp: mark, destination: mark, comesHere: true, ambulanceId: ambulance.id, requestKey: key() }));
  await must(desk.post(`/hospital/ambulances/trips/${trip.id}/times`, { step: 'LEFT' }));
  const { visit: emergency } = await must(desk.post('/hospital/emergency', { unknown: { gender: 'MALE' }, complaint: mark, broughtBy: mark, tripId: trip.id, requestKey: key() }));
  await must(people.NURSE.post(`/hospital/emergency/${emergency.id}/triage`, { priority: 2, note: mark, readings: { pulse: 70 }, requestKey: key() }));
  const { visit: left } = await must(desk.post('/hospital/emergency', { patientId: tested.id, cameBy: 'WALKED', complaint: mark, requestKey: key() }));
  const { visit: treated } = await must(DOCTOR.post(`/hospital/emergency/${left.id}/take`, {}));
  const { test: paidTest } = await must(admin.post('/hospital/lab/tests', { name: `${mark} paid test`, sample: 'BLOOD', price: 20, parts: [{ name: 'Paid' }] }));
  await must(DOCTOR.post(`/hospital/appointments/${treated.appointmentId}/lab-orders`, { testIds: [paidTest.id] }));
  await must(DOCTOR.put(`/hospital/appointments/${treated.appointmentId}/consultation`, { diagnosis: mark, finish: true }));
  await must(DOCTOR.post(`/hospital/emergency/${left.id}/end`, { outcome: 'HOME' }));


  // The general store: goods from the supplier, some of them given to the ward
  const { item: gloves } = await must(pharmacist.post('/hospital/store/items', { name: `${mark} gloves`, unit: 'box', category: 'MEDICAL', lowAt: 1000 }));
  await must(pharmacist.post('/hospital/store/deliveries', { supplierId: supplier.id, invoiceNo: `${mark} store`, lines: [{ itemId: gloves.id, batchNo: mark, expiresOn: tomorrow, quantity: 50, unitCost: 1 }], requestKey: key() }));
  const { request: askedStore } = await must(people.NURSE.post('/hospital/store/requests', { wardId: wards[0].id, note: mark, lines: [{ itemId: gloves.id, quantity: 10 }], requestKey: key() }));
  const { request: handedOut } = await must(pharmacist.post(`/hospital/store/requests/${askedStore.id}/give`, { lines: [{ lineId: askedStore.lines[0].id, quantity: 5 }], requestKey: key() }));
  // A check-up package, and one sold
  const { package: checkup } = await must(admin.post('/hospital/packages', { name: `${mark} check-up`, price: 0, note: mark, testIds: [labTest.id], studyIds: [study.id], services: [{ serviceId: service.id, quantity: 1 }] }));
  const checked = await newPatient(desk, { name: `${mark} checked` });
  const { sale: soldPackage } = await must(desk.post('/hospital/packages/sales', { patientId: checked.id, packageId: checkup.id, seenAt: checkup.updatedAt, payment: cash({ expectedTotal: 0 }) }));

  // Something to clean, a diet, a meal of its own and one served
  await must(people.NURSE.post('/hospital/cleaning', { kind: 'SPILL', wardId: wards[0].id, place: mark, requestKey: key() }));
  const { times: mealTimes } = await must(admin.post('/hospital/meals/times', { name: `${mark} tea`, startsAt: '16:00', serviceId: service.id }));
  const mealId = mealTimes.find((time) => time.name === `${mark} tea`).id;
  await must(people.NURSE.post(`/hospital/records/${inBed.id}/diet`, { diet: 'OTHER', other: mark }));
  const { list: servedList } = await must(people.STAFF.post('/hospital/meals/marks', { mealId, marks: [{ admissionId: admission.id, isTaken: true }] }));
  const { website } = await must(admin.get('/hospital/website'));
  await must(admin.put('/hospital/website', { ...website, headline: mark, takesMessages: true }));
  await must(admin.patch('/hospital/website', { isPublished: true }));
  await must(browser().post(`/sites/${website.slug}/messages`, { name: mark, phone: '9800000000', text: mark }));
  const sitePicture = await must(admin.post('/hospital/website/files', photo(null, { name: mark })));
  const sitePage = await must(admin.post('/hospital/website/pages', { title: mark }));
  await must(admin.put(`/hospital/website/pages/${sitePage.page.id}`, { ...sitePage.page, sections: [{ type: 'TEXT', text: mark }] }));
  const { page: livePage } = await must(admin.post(`/hospital/website/pages/${sitePage.page.id}/publish`));
  const sitePost = await must(admin.post('/hospital/website/posts', { kind: 'NEWS', title: mark, body: mark, show: 'NOW' }));
  await must(admin.post('/hospital/website/faqs', { question: mark, answer: mark }));
  await must(admin.post('/hospital/website/testimonials', { name: mark, text: mark, hasAgreed: true }));
  // What stays true from one visit to the next, and a colleague to refer to
  const colleague = await newDoctor(admin, { name: `${mark} colleague` });
  const onRecord = async (what, body) => (await must(DOCTOR.post(`/hospital/records/${patient.id}/${what}`, body))).record;
  const { contacts } = await onRecord('contacts', { name: mark, relation: 'Mother', phone: '9841000001' });
  await must(desk.put(`/hospital/records/${patient.id}/photo`, photo()));
  const { health: { doctorsElsewhere } } = await onRecord('doctors', { name: mark, treats: 'Heart', place: mark });
  const { papers } = await onRecord('papers', photo(null, { kind: 'OTHER', title: mark }));
  const { notes: { problems } } = await onRecord('problems', { name: mark });
  const { section: { rows: [vitals] } } = await must(DOCTOR.post(`/hospital/records/${patient.id}/readings`, { pulse: 70 }));
  await must(DOCTOR.post(`/hospital/records/${patient.id}/notes`, { text: mark, requestKey: key() }));
  await onRecord('warnings', { kind: 'FALLS', detail: mark });
  await onRecord('vaccinations', { vaccine: mark, givenOn: '2026-01-01', givenHere: false });
  await onRecord('consents', { kind: 'TREATMENT', detail: mark, isGiven: true, byPatient: true });
  const { health: { wounds } } = await onRecord('wounds', { kind: 'INJURY', place: mark });
  const { health } = await onRecord(`wounds/${wounds[0].id}/checks`, photo(null, { looks: mark }));
  const { notes: { referrals } } = await onRecord('referrals', { toDoctorId: colleague.id, reason: mark, summary: mark, requestKey: key() });
  await must(colleague.me.post(`/hospital/records/${patient.id}/referrals/${referrals[0].id}/answer`, { answer: 'ACCEPT' }));

  // A pregnancy from the start to the birth, and a certificate
  const inMaternity = async (what, body) => (await must(DOCTOR.post(`/hospital/records/${patient.id}/maternity${what}`, { requestKey: key(), ...body }))).section.pregnancies[0];
  const { id: pregnancyId } = await inMaternity('', { lastPeriodOn: localDay(new Date(Date.now() - 270 * 24 * 60 * 60 * 1000)), risks: mark });
  const { checks: [pregnancyCheck] } = await inMaternity(`/${pregnancyId}/checks`, { note: mark });
  const { labour: [labourReading] } = await inMaternity(`/${pregnancyId}/labour`, { dilatation: 4, note: mark });
  const { birth } = await inMaternity(`/${pregnancyId}/births`, { bornAt: new Date().toISOString(), way: 'NORMAL', deliveredBy: mark, babies: [{ sex: 'FEMALE', isAlive: true }] });
  await inMaternity('', { datesUnknown: true }); // and one still followed
  const { section: { rows: [certificate] } } = await must(DOCTOR.post(`/hospital/records/${patient.id}/certificates`, { kind: 'OTHER', title: mark, text: mark, requestKey: key() }));

  // A task and a notice for the admin, and someone to phone about tomorrow
  const { id: adminId } = (await must(DOCTOR.get('/hospital/tasks/people'))).people.find((item) => item.role === 'ADMIN');
  await must(DOCTOR.post('/hospital/tasks', { title: mark, assigneeId: adminId, patientId: patient.id, requestKey: key() }));
  const { appointment: booked } = await must(desk.post('/hospital/appointments', { patientId: inBed.id, doctorId: colleague.id, startsAt: at('09:30') }));
  await must(desk.post('/hospital/reminders', { kind: 'APPOINTMENT', sourceId: booked.id, outcome: 'NO_ANSWER', note: mark }));

  // The doctor is also someone who is employed, planned in, on leave one day, here now and paid.
  const person = `/hospital/hr/people/${doctor.id}`;
  await must(admin.put(`${person}/job`, { jobTitle: mark, kind: 'FULL_TIME', joinedOn: '2020-01-01', licenceUntil: tomorrow }));
  await must(admin.post(`${person}/papers`, photo(null, { kind: 'OTHER', title: mark })));
  await must(admin.post(`${person}/salaries`, { basis: 'MONTHLY', effectiveFrom: '2020-01-01', amount: 100 }));
  await must(admin.post(`${person}/share-terms`, { effectiveFrom: '2020-01-01', service: 50 }));
  const { leaveType } = await must(admin.post('/hospital/hr/leave-types', { name: `${mark} leave`, isPaid: true, daysPerYear: 10 }));
  await must(DOCTOR.post('/hospital/hr/me/leave', { leaveTypeId: leaveType.id, fromDay: '2027-03-01', requestKey: key() }));
  await must(admin.post('/hospital/hr/roster', { staffIds: [doctor.id], days: [localDay()], start: '00:00', end: '23:59', note: mark }));
  await must(DOCTOR.post('/hospital/hr/me/clock', { isHere: true }));
  const { work: { notes: [note] } } = await must(DOCTOR.post('/hospital/hr/me/notes', { text: mark }));
  await must(DOCTOR.put('/hospital/hr/me/report', { day: localDay(), text: mark }));
  const { payroll } = await must(people.ACCOUNTANT.post('/hospital/hr/payroll', { fromDay: '2026-11-01', toDay: '2026-11-30', requestKey: key() }));
  await must(admin.post(`/hospital/hr/payroll/${payroll.id}/finish`));
  const paidRun = await must(people.ACCOUNTANT.post(`/hospital/hr/payroll/${payroll.id}/payments`, { payslipIds: [payroll.payslips[0].id], method: 'CASH' }));

  const priceFile = new FormData();
  priceFile.append('requestKey', key());
  priceFile.append('file', new Blob([`Name,Price\n${mark} from a file,1`]), `${mark}.csv`);
  await must(admin.post('/hospital/lists/services', priceFile));

  // The books: an account of its own with money spent on it, a cash count and a closed day
  const { account: ownAccount } = await must(admin.post('/hospital/accounts/chart', { code: '9000', name: `${mark} costs`, type: 'EXPENSE' }));
  const cashAccount = (await must(admin.get('/hospital/accounts/chart'))).accounts.find((item) => item.role === 'CASH');
  const spent = { kind: 'EXPENSE', accountId: ownAccount.id, moneyAccountId: cashAccount.id, amount: 1, memo: mark };
  const { entry } = await must(people.ACCOUNTANT.post('/hospital/accounts/entries', { ...spent, requestKey: key() }));
  const { expected } = await must(admin.get('/hospital/accounts/cash-counts'));
  await must(admin.post('/hospital/accounts/cash-counts', { expected, counted: 5, note: mark, requestKey: key() }));
  const { closings } = await must(admin.post('/hospital/accounts/closings', { throughDay: '2026-01-31', note: mark }));

  // The blood bank: one unit given with a reaction, one kept, and one with everything that can stop it
  const bank = async (path, body) => must(lab.post(`/hospital/blood/${path}`, body));
  await bank('setup/tests', { name: `${mark} test` });
  const screenTest = await prisma.bloodScreeningTest.findFirst({ where: { hospitalId } });
  const { donor } = await bank('donors', { name: `${mark} donor`, gender: 'MALE' });
  const wholeUnit = { component: 'RED_CELLS', volumeMl: 300, expiresOn: '2035-01-01', place: mark };
  await bank(`donors/${donor.id}/donations`, { fitNote: mark, bloodGroup: 'O-', units: [wholeUnit, { ...wholeUnit, component: 'PLASMA' }], requestKey: key() });
  const [cells, plasma] = await prisma.bloodUnit.findMany({ where: { hospitalId }, orderBy: { id: 'asc' } });
  await bank(`units/${cells.id}/group`, { bloodGroup: 'O-', wholeDonation: true });
  await bank(`units/${cells.id}/results`, { results: [{ testId: screenTest.id, isReactive: false }], wholeDonation: true });
  const { unit: readyUnit } = await bank('units', { ...wholeUnit, bloodGroup: 'O-', source: mark, sourceNo: `${mark} ready`, requestKey: key() });
  await bank(`units/${readyUnit.id}/group`, { bloodGroup: 'O-' });
  await bank(`units/${readyUnit.id}/results`, { results: [{ testId: screenTest.id, isReactive: false }] });
  const { unit: spareUnit } = await bank('units', { ...wholeUnit, bloodGroup: 'O-', source: mark, sourceNo: mark, requestKey: key() });
  for (const label of [`${mark} 1`, `${mark} 2`]) await bank('samples', { patientId: inBed.id, label, takenAt: `2026-01-0${label.at(-1)}T08:00:00+05:45`, takenBy: mark, bloodGroup: 'O-' });
  const bed = `/hospital/records/${inBed.id}/blood`;
  const askBlood = async (values) => (await must(DOCTOR.post(`${bed}/requests`, { component: 'RED_CELLS', units: 1, reason: mark, requestKey: key(), anyway: ['ALREADY_ASKED'], ...values }))).section.requests[0];
  const asked = await askBlood({});
  const { request: { matches: [given1] } } = await bank(`requests/${asked.id}/matches`, { unitId: cells.id, result: 'COMPATIBLE' });
  await bank(`matches/${given1.id}/issue`, { issuedTo: mark });
  const { patientNo } = await prisma.patient.findUnique({ where: { id: inBed.id } });
  await must(DOCTOR.post(`${bed}/units/${given1.id}/start`, { patientNo, unitNo: cells.unitNo, witnessId: nurseId, witnessPassword: PASSWORD }));
  const { section: { reactions: [reaction] } } = await must(DOCTOR.post(`${bed}/units/${given1.id}/reaction`, { signs: mark }));
  await bank(`units/${spareUnit.id}/holds`, { reason: mark });
  await bank(`donors/${donor.id}/bars`, { reason: mark });
  const openBlood = await askBlood({ component: 'PLASMA', units: 2 });

  // Something that went wrong, and somebody who complained
  await must(people.NURSE.post('/hospital/incidents', { kind: 'FALL', harm: 'NO_HARM', happenedAt: '2026-01-01T08:00:00+05:45', place: mark, text: mark, requestKey: key() }));
  const { complaint } = await must(desk.post('/hospital/complaints', { isPraise: false, about: 'WAITING', text: mark, requestKey: key() }));

  const document = await prisma.hospitalDocument.create({ data: { hospitalId, type: 'OTHER', fileName: `${mark}.pdf`, storageKey: `${hospitalId}/${mark}.pdf`, mimeType: 'application/pdf', sizeBytes: 1 } });
  const account = await prisma.hospitalBankAccount.create({ data: { hospitalId, accountName: mark, bankName: mark, accountNo: mark } });
  const first = async (model) => (await prisma[model].findFirst({ where: { hospitalId } })).id;
  const ids = {
    screenTestId: screenTest.id, donorId: donor.id, barId: (await prisma.bloodDonorBar.findFirst({ where: { donorId: donor.id } })).id, bloodUnitId: spareUnit.id, plasmaId: plasma.id,
    holdId: (await prisma.bloodHold.findFirst({ where: { unitId: spareUnit.id } })).id, reactionId: reaction.id, bloodSampleId: await first('bloodSample'), bloodRequestId: openBlood.id, matchId: given1.id,
    incidentId: await first('incident'), complaintId: complaint.id,
    documentId: document.id, accountId: account.id, staffId: doctor.id, doctorId: doctor.id, departmentId: department.id,
    timeOffId: (await prisma.doctorTimeOff.findFirst({ where: { doctorId: doctor.id } })).id,
    patientId: patient.id, insuranceId: insurances[0].id, insurerId: insurer.id, appointmentId: visit.id, code: visit.bookingCode,
    allergyId: (await prisma.allergy.findFirst({ where: { patientId: patient.id } })).id,
    pregnancyId, pregnancyCheckId: pregnancyCheck.id, labourReadingId: labourReading.id, birthId: birth.id, babyId: birth.babies[0].id, certificateId: certificate.id, certificateCode: certificate.code,
    contactId: contacts[0].id, paperId: papers[0].id, problemId: problems[0].id, vitalsId: vitals.id, patientNoteId: await first('patientNote'), warningId: await first('patientWarning'),
    vaccinationId: health.vaccinations[0].id, consentId: health.consents[0].id, woundId: wounds[0].id, checkId: health.wounds[0].checks[0].id,
    referralId: referrals[0].id, colleagueId: colleague.id,
    taxRuleId: taxRule?.id ?? (await first('taxRule')), serviceId: service.id, billId: bill.id, billLineId: bill.lines[0].id,
    wardId: wards[0].id, bedId: wards[0].beds[0].id, freeBedId: wards[0].beds[1].id, otherBedId: wards[0].beds[2].id,
    inBedId: inBed.id, admissionId: admission.id, chargeId: (await prisma.admissionCharge.findFirst({ where: { admissionId: admission.id } })).id,
    testId: labTest.id, orderId: order.id, orderTestId: (await prisma.labOrderTest.findFirst({ where: { orderId: order.id } })).id, sampleId: (await prisma.labSample.findFirst({ where: { orderId: order.id } })).id,
    controlId: control.id, outsideLabId: outsideLab.id, sendOutId: sentOrder.sendOuts[0].id, criticalId: await first('criticalResult'),
    wardPrescribedId: onWard.prescribedId, entryId: given.id, fluidId: fluid.id, planId: plan.id,
    studyId: study.id, orderStudyId: scan.studies[0].id, imagingOrderId: scan.id,
    prescribedId: (await prisma.prescribedMedicine.findFirst({ where: { consultationId: written.visit.consultation.id } })).id,
    writeOffId: await first('writeOff'), licenceId: await first('hospitalLicence'), equipmentId: equipment.id, emergencyId: emergency.id, ambulanceId: ambulance.id, tripId: trip.id,
    storeItemId: gloves.id, storeBatchId: await first('storeBatch'), storeMovementId: (await prisma.storeMovement.findFirst({ where: { hospitalId, change: 'ISSUED' } })).id, storeRequestId: askedStore.id, storeLineId: askedStore.lines[0].id, handedOverId: handedOut.handovers[0].id,
    packageId: checkup.id, packageSeenAt: checkup.updatedAt, packageSaleId: soldPackage.id,
    cleaningId: await first('cleaningTask'), mealId, servingId: servedList.wards[0].patients[0].serving.id,
    faqId: await first('faq'), testimonialId: await first('testimonial'), pageId: livePage.id, versionId: livePage.versions[0].id, postId: sitePost.post.id, fileId: sitePicture.file.id, fileKey: sitePicture.file.key, messageId: await first('siteMessage'), slug: livePage.slug, staffPaperId: await first('staffPaper'), leavingCheckId: await first('leavingCheck'), handoverId: await first('wardHandover'), nurseId,
    pairId: await first('medicinePair'), templateId: await first('noteTemplate'),
    roomId: room.id, surgeryId: surgery.id, memberId: theatreRecord.members[0].id, implantId: theatreRecord.implants[0].id, specimenId: theatreRecord.samples[0].id, readingId: theatreRecord.readings[0].id, taskId: await first('staffTask'), reminderId: booked.id,
    noteId: note.id, elsewhereId: doctorsElsewhere[0].id, leaveTypeId: leaveType.id, leaveId: await first('leave'), shiftId: await first('shift'), attendanceId: await first('attendance'),
    payrollId: payroll.id, payslipId: payroll.payslips[0].id, salaryPaymentId: paidRun.payroll.payslips[0].payment.id,
    bookAccountId: ownAccount.id, cashAccountId: cashAccount.id, journalId: entry.id, closingId: closings[0].id,
    supplierId: supplier.id, purchaseId: purchase.id, purchaseLineId: purchase.lines[0].id, deliveryId: delivery.id, supplierPaymentId: paidSupplier.id,
    medicineId: medicine.id, batchId: (await prisma.stockBatch.findFirst({ where: { medicineId: medicine.id }, orderBy: { id: 'asc' } })).id, consultationId: written.visit.consultation.id, dispenseId: await first('dispense'),
  };
  return { hospitalId, people, ids, arrive };
}

const someBirth = () => ({ bornAt: new Date().toISOString(), way: 'NORMAL', deliveredBy: 'Mine', babies: [{ sex: 'MALE', isAlive: true }] });

/** What a request must hold to get as far as looking for the record in its address. */
const BODIES = {
  'PUT /doctors/:doctorId': () => ({ slotMinutes: 15, hours: [] }),
  'POST /doctors/:doctorId/time-off': () => ({ startsAt: at('12:00'), endsAt: at('13:00') }),
  'PUT /patients/:patientId': () => ({ name: 'Taken', gender: 'MALE' }),
  'POST /patients/:patientId/insurance': (ids) => ({ insurerId: ids.insurerId, memberNo: '1' }),
  'PUT /patients/:patientId/insurance/:insuranceId': () => ({ memberNo: '1' }),
  'POST /patients/:patientId/insurance/:insuranceId/card': () => photo(),
  'PUT /records/:patientId/photo': () => photo(),
  'PUT /records/:patientId/doctors/:elsewhereId': () => ({ name: 'Mine', treats: 'Mine' }),
  'PUT /hr/me/notes/:noteId': () => ({ text: 'Mine' }),
  'PUT /records/:patientId/contacts/:contactId': () => ({ name: 'Mine', relation: 'Mine', phone: '9841000002' }),
  'POST /records/:patientId/vaccinations/:vaccinationId/remove': () => ({ reason: 'Mine' }),
  'POST /records/:patientId/wounds/:woundId/close': () => ({ closedAs: 'HEALED' }),
  'POST /records/:patientId/readings/:vitalsId/correct': () => ({ pulse: 70, reason: 'Mine' }),
  'POST /records/:patientId/care-plans/:planId/entries': () => ({ kind: 'HOLD', text: 'Mine' }),
  'POST /records/:patientId/care-plans/:planId/end': () => ({ outcome: 'Mine' }),
  'POST /records/:patientId/medicines/:prescribedId/stop': () => ({ reason: 'Mine' }),
  'POST /records/:patientId/problems/:problemId/close': () => ({ closedAs: 'RESOLVED' }),
  'POST /records/:patientId/referrals/:referralId/answer': () => ({ answer: 'REPLY', reply: 'Mine' }),
  'POST /records/:patientId/maternity/:pregnancyId/facts': () => ({ datesUnknown: true, reason: 'Mine' }),
  'POST /records/:patientId/maternity/:pregnancyId/checks': () => ({ note: 'Mine', requestKey: key() }),
  'POST /records/:patientId/maternity/:pregnancyId/checks/:pregnancyCheckId/cancel': () => ({ reason: 'Mine' }),
  'POST /records/:patientId/maternity/:pregnancyId/labour': () => ({ dilatation: 1, requestKey: key() }),
  'POST /records/:patientId/maternity/:pregnancyId/labour/:labourReadingId/cancel': () => ({ reason: 'Mine' }),
  'POST /records/:patientId/maternity/:pregnancyId/births': () => ({ ...someBirth(), requestKey: key() }),
  'POST /records/:patientId/maternity/:pregnancyId/births/:birthId/correct': () => ({ ...someBirth(), reason: 'Mine', requestKey: key() }),
  'POST /records/:patientId/maternity/:pregnancyId/births/:birthId/cancel': () => ({ reason: 'Mine' }),
  'POST /records/:patientId/maternity/:pregnancyId/end': () => ({ endedAs: 'MOVED' }),
  'POST /records/:patientId/maternity/:pregnancyId/reopen': () => ({ reason: 'Mine' }),
  'POST /records/:patientId/babies/:babyId/register': () => ({ name: 'Mine' }),
  'POST /records/:patientId/babies/:babyId/notes': () => ({ kind: 'CHECK', text: 'Mine', requestKey: key() }),
  'POST /records/:patientId/certificates/:certificateId/cancel': () => ({ reason: 'Mine' }),
  'POST /certificates/:certificateId/cancel': () => ({ reason: 'Mine' }),
  'POST /tasks/:taskId/pass': () => ({ role: 'NURSE' }),
  'POST /tasks/:taskId/close': () => ({ status: 'DONE' }),
  'PUT /insurers/:insurerId': () => ({ name: 'Taken', kind: 'PRIVATE', claimedBy: 'PATIENT' }),
  'POST /appointments/:appointmentId/reschedule': () => ({ startsAt: at('10:00') }),
  'POST /bills/:billId/refund': () => ({ ...cash(), reason: 'Mine' }),
  'POST /admissions/:admissionId/admit': (ids) => ({ bedId: ids.freeBedId }),
  'POST /admissions/:admissionId/move': (ids) => ({ bedId: ids.freeBedId }),
  'POST /admissions/:admissionId/charges/:chargeId/cancel': () => ({ reason: 'Mine' }),
  'POST /admissions/:admissionId/check-medicines': () => ({ kind: 'ROUND', medicines: [{ name: 'Mine' }] }),
  'POST /admissions/:admissionId/chart/medicines': (ids) => ({ prescribedId: ids.wardPrescribedId, outcome: 'GIVEN', requestKey: key(), again: true }),
  'POST /admissions/:admissionId/chart/medicines/:entryId/cancel': () => ({ reason: 'Mine' }),
  'POST /admissions/:admissionId/chart/stops': (ids) => ({ prescribedId: ids.wardPrescribedId }),
  'POST /admissions/:admissionId/chart/fluids': () => ({ kind: 'ORAL', amountMl: 1, requestKey: key() }),
  'POST /admissions/:admissionId/chart/fluids/:fluidId/cancel': () => ({ reason: 'Mine' }),
  'POST /admissions/:admissionId/chart/notes': () => ({ text: 'Mine', requestKey: key() }),
  'POST /admissions/:admissionId/chart/plans': () => ({ problem: 'Mine', actions: 'Mine', requestKey: key() }),
  'POST /admissions/:admissionId/chart/plans/:planId/end': () => ({ outcome: 'Mine' }),
  'POST /lab/samples/:sampleId/reject': () => ({ reason: 'Mine' }),
  'PUT /lab/orders/:orderId/results': (ids) => ({ tests: [{ id: ids.orderTestId, values: { 1: '12' } }] }),
  'POST /lab/critical/:criticalId/answer': () => ({ answer: 'Mine', toldName: 'Mine', repeated: true }),
  'PATCH /lab/controls/:controlId': () => ({ isActive: true }),
  'PATCH /lab/outside-labs/:outsideLabId': () => ({ isActive: true }),
  'POST /lab/orders/:orderId/send-outs': (ids) => ({ labId: ids.outsideLabId, testIds: [ids.orderTestId], requestKey: key() }),
  'POST /lab/send-outs/:sendOutId/cancel': () => ({ reason: 'Mine' }),
  'PATCH /imaging/studies/:studyId': () => ({ isActive: true }),
  'PUT /imaging/orders/:imagingOrderId/studies/:orderStudyId/report': () => ({ findings: 'x', impression: 'x' }),
  'PUT /hr/people/:staffId/job': () => ({ jobTitle: 'Mine', kind: 'FULL_TIME', joinedOn: '2020-01-01' }),
  'POST /hr/people/:staffId/salaries': () => ({ basis: 'MONTHLY', effectiveFrom: '2020-01-01', amount: 5 }),
  'POST /hr/people/:staffId/share-terms': () => ({ effectiveFrom: '2020-01-01', visit: 5 }),
  'PUT /bills/:billId/lines/:billLineId/doctor': (ids) => ({ doctorId: ids.colleagueId, reason: 'Mine' }),
  'PUT /admissions/:admissionId/charges/:chargeId/doctor': (ids) => ({ doctorId: ids.doctorId }),
  'PUT /hr/people/:staffId/allowance': (ids) => ({ leaveTypeId: ids.leaveTypeId, year: 2026, days: 3 }),
  'PATCH /hr/leave-types/:leaveTypeId': () => ({ isActive: true }),
  'POST /hr/leave/:leaveId/decide': () => ({ approve: true }),
  'POST /hr/attendance/:attendanceId/correct': () => ({ reason: 'Mine' }),
  'PUT /hr/payroll/:payrollId/people/:staffId': () => ({ extras: [] }),
  'POST /hr/payroll/:payrollId/cancel': () => ({ reason: 'Mine' }),
  'POST /hr/payroll/:payrollId/payments': (ids) => ({ payslipIds: [ids.payslipId], method: 'CASH' }),
  'POST /hr/payroll/:payrollId/payments/:salaryPaymentId/cancel': () => ({ reason: 'Mine' }),
  'PATCH /accounts/chart/:bookAccountId': () => ({ isActive: true }),
  'POST /accounts/entries/:journalId/cancel': () => ({ reason: 'Mine' }),
  'POST /accounts/closings/:closingId/reopen': () => ({ reason: 'Mine' }),
  'PATCH /theatre/rooms/:roomId': () => ({ isActive: true }),
  'PUT /theatre/surgeries/:surgeryId': (ids) => ({ operation: 'Mine', roomId: ids.roomId, surgeonId: ids.doctorId, startsAt: at('12:00'), minutes: 30 }),
  'POST /theatre/surgeries/:surgeryId/cancel': () => ({ reason: 'Mine' }),
  'POST /theatre/surgeries/:surgeryId/checks': () => ({ step: 'SIGN_IN', confirmed: [], note: 'Mine' }),
  'POST /theatre/surgeries/:surgeryId/team': () => ({ role: 'OTHER', name: 'Mine' }),
  'POST /theatre/surgeries/:surgeryId/counts': (ids) => ({ phase: 'FIRST', items: [{ kind: 'SWAB', counted: 1 }], countedWithId: ids.colleagueId, requestKey: key() }),
  'POST /theatre/surgeries/:surgeryId/implants': () => ({ name: 'Mine', requestKey: key() }),
  'POST /theatre/surgeries/:surgeryId/implants/:implantId/remove': () => ({ reason: 'Mine' }),
  'POST /theatre/surgeries/:surgeryId/samples': () => ({ name: 'Mine', requestKey: key() }),
  'POST /theatre/surgeries/:surgeryId/samples/send': (ids) => ({ sampleIds: [ids.specimenId], testIds: [ids.testId] }),
  'POST /theatre/surgeries/:surgeryId/samples/:specimenId/remove': () => ({ reason: 'Mine' }),
  'POST /theatre/surgeries/:surgeryId/readings': () => ({ pulse: 70, requestKey: key() }),
  'POST /theatre/surgeries/:surgeryId/readings/:readingId/cancel': () => ({ reason: 'Mine' }),
  'PUT /equipment/:equipmentId': () => ({ name: 'Mine' }),
  'PATCH /emergency/:emergencyId': () => ({ place: 'Mine' }),
  'POST /emergency/:emergencyId/triage': () => ({ priority: 1, requestKey: key() }),
  'POST /emergency/:emergencyId/identify': () => ({ patient: { name: 'Mine' } }),
  'POST /emergency/:emergencyId/end': () => ({ outcome: 'LEFT_UNSEEN' }),
  'POST /emergency/:emergencyId/take-back': () => ({ reason: 'Mine' }),
  'PUT /ambulances/:ambulanceId': () => ({ plateNo: 'Mine' }),
  'PATCH /ambulances/:ambulanceId': () => ({ isInService: false }),
  'PUT /ambulances/trips/:tripId': () => ({ callerName: 'Mine', pickUp: 'Mine', destination: 'Mine' }),
  'POST /ambulances/trips/:tripId/send': (ids) => ({ ambulanceId: ids.ambulanceId }),
  'POST /ambulances/trips/:tripId/times': () => ({ step: 'REACHED' }),
  'POST /ambulances/trips/:tripId/cancel': () => ({ reason: 'Mine' }),
  'PATCH /blood/setup/tests/:screenTestId': () => ({ isActive: true }),
  'PUT /blood/donors/:donorId': () => ({ name: 'Mine', gender: 'MALE' }),
  'POST /blood/donors/:donorId/donations': () => ({ fitNote: 'Mine', bloodGroup: 'O-', units: [{ component: 'PLASMA', volumeMl: 1, expiresOn: '2035-01-01' }], requestKey: key() }),
  'POST /blood/donors/:donorId/bars': () => ({ reason: 'Mine' }),
  'POST /blood/donors/:donorId/bars/:barId/end': () => ({ note: 'Mine' }),
  'POST /blood/units/:bloodUnitId/results': (ids) => ({ results: [{ testId: ids.screenTestId, isReactive: true }] }),
  'POST /blood/units/:bloodUnitId/group': () => ({ bloodGroup: 'O-' }),
  'POST /blood/units/:bloodUnitId/clear': () => ({ isSafe: true, statement: 'Mine' }),
  'POST /blood/units/:bloodUnitId/holds': () => ({ reason: 'Mine' }),
  'POST /blood/units/:bloodUnitId/holds/:holdId/end': () => ({ note: 'Mine' }),
  'POST /blood/units/:bloodUnitId/back': () => ({ isGood: true, note: 'Mine' }),
  'POST /blood/units/:bloodUnitId/place': () => ({ place: 'Mine' }),
  'POST /blood/units/:bloodUnitId/discard': () => ({ reason: 'Mine' }),
  'POST /blood/reactions/:reactionId/look': () => ({ finding: 'Mine', sisters: 'BLOCK' }),
  'POST /blood/samples/:bloodSampleId/cancel': () => ({ reason: 'Mine' }),
  'POST /blood/requests/:bloodRequestId/matches': (ids) => ({ unitId: ids.bloodUnitId, result: 'COMPATIBLE' }),
  'POST /blood/requests/:bloodRequestId/release': (ids) => ({ unitId: ids.bloodUnitId, issuedTo: 'Mine' }),
  'POST /blood/requests/:bloodRequestId/cancel': () => ({ reason: 'Mine' }),
  'POST /blood/matches/:matchId/issue': () => ({ issuedTo: 'Mine' }),
  'POST /blood/matches/:matchId/let-go': () => ({ reason: 'Mine' }),
  'POST /blood/matches/:matchId/return': () => ({ reason: 'Mine' }),
  'POST /records/:patientId/blood/requests': () => ({ component: 'PLASMA', units: 1, reason: 'Mine', requestKey: key() }),
  'POST /records/:patientId/blood/requests/:bloodRequestId/decisions': () => ({ kind: 'NO_CROSSMATCH', reason: 'Mine' }),
  'POST /records/:patientId/blood/requests/:bloodRequestId/release': (ids) => ({ unitId: ids.plasmaId, issuedTo: 'Mine', reason: 'Mine' }),
  'POST /records/:patientId/blood/requests/:bloodRequestId/cancel': () => ({ reason: 'Mine' }),
  'POST /records/:patientId/blood/units/:matchId/start': () => ({ patientNo: 1, unitNo: 1, witnessId: 1, witnessPassword: 'Mine' }),
  'POST /records/:patientId/blood/units/:matchId/readings': () => ({ pulse: 70 }),
  'POST /records/:patientId/blood/units/:matchId/end': () => ({ volumeMl: 1 }),
  'POST /records/:patientId/blood/units/:matchId/reaction': () => ({ signs: 'Mine' }),
  'POST /incidents/:incidentId/assign': (ids) => ({ assigneeId: ids.nurseId }),
  'POST /incidents/:incidentId/findings': () => ({ text: 'Mine' }),
  'POST /incidents/:incidentId/tasks': () => ({ title: 'Mine', role: 'NURSE', requestKey: key() }),
  'POST /incidents/:incidentId/close': () => ({ text: 'Mine' }),
  'POST /incidents/:incidentId/reopen': () => ({ text: 'Mine' }),
  'POST /complaints/:complaintId/entries': () => ({ kind: 'NOTE', text: 'Mine' }),
  'PUT /store/items/:storeItemId': () => ({ name: 'Mine', unit: 'box', category: 'OTHER' }),
  'POST /store/items/:storeItemId/stock': () => ({ quantity: 1, requestKey: key() }),
  'POST /store/batches/:storeBatchId/throw-away': () => ({ quantity: 1, reason: 'Mine', requestKey: key() }),
  'POST /store/movements/:storeMovementId/return': () => ({ quantity: 1, requestKey: key() }),
  'POST /store/requests/:storeRequestId/approve': (ids) => ({ lines: [{ lineId: ids.storeLineId, quantity: 1 }] }),
  'POST /store/requests/:storeRequestId/give': (ids) => ({ lines: [{ lineId: ids.storeLineId, quantity: 1 }], requestKey: key() }),
  'POST /store/requests/:storeRequestId/refuse': () => ({ reason: 'Mine' }),
  'POST /cleaning/:cleaningId/cancel': () => ({ reason: 'Mine' }),
  'PUT /packages/:packageId': () => ({ isActive: false }),
  'PUT /meals/times/:mealId': () => ({ name: 'Mine', startsAt: '10:00' }),
  'POST /records/:patientId/diet': () => ({ diet: 'SOFT' }),
  'PUT /website/faqs/:faqId': () => ({ question: 'Mine', answer: 'Mine' }),
  'PATCH /website/faqs/:faqId': () => ({ isActive: false }),
  'PUT /website/testimonials/:testimonialId': () => ({ name: 'Mine', text: 'Mine' }),
  'PATCH /website/testimonials/:testimonialId': () => ({ isActive: false }),
  'PUT /website/pages/:pageId': () => ({ title: 'Mine', slug: 'mine', sections: [] }),
  'POST /website/pages/:pageId/restore': (ids) => ({ versionId: ids.versionId }),
  'PUT /website/posts/:postId': () => ({ kind: 'NEWS', title: 'Mine', body: 'Mine', show: 'NO' }),
  'PUT /website/files/:fileId': () => ({ name: 'Mine' }),
  'PATCH /website/messages/:messageId': () => ({ isAnswered: true }),
  'POST /equipment/:equipmentId/broken': () => ({ note: 'Mine', requestKey: key() }),
  'POST /equipment/:equipmentId/events': () => ({ kind: 'SERVICE', requestKey: key() }),
  'PUT /theatre/surgeries/:surgeryId/notes': () => ({ kind: 'OPERATION', procedure: 'Mine' }),
  'PATCH /purchasing/suppliers/:supplierId': () => ({ isActive: true }),
  'POST /purchasing/suppliers/:supplierId/payments': () => ({ amount: 1, method: 'CASH', requestKey: key() }),
  'POST /purchasing/suppliers/:supplierId/payments/:supplierPaymentId/cancel': () => ({ reason: 'Mine' }),
  'POST /purchasing/orders/:purchaseId/close': () => ({ reason: 'Mine' }),
  'POST /pharmacy/stock/:batchId/correct': () => ({ counted: 1, expected: 499, reason: 'Mine' }),
  'POST /pharmacy/stock/:batchId/write-off': () => ({ kind: 'OTHER', quantity: 1, reason: 'Mine', requestKey: key() }),
  'POST /pharmacy/write-offs/:writeOffId/refuse': () => ({ reason: 'Mine' }),
  'POST /pharmacy/write-offs/:writeOffId/disposal': () => ({ day: '2026-01-01', how: 'Mine' }),
  'POST /admissions/:admissionId/leaving': () => ({ step: 'BELONGINGS' }),
  'PUT /admissions/:admissionId/nurse': (ids) => ({ nurseId: ids.nurseId }),
  'PUT /admissions/:admissionId/doctor': (ids) => ({ doctorId: ids.colleagueId }),
  'PUT /admissions/:admissionId/home-day': () => ({ homeOn: null }),
  'POST /licences/:licenceId/renew': () => ({ number: 'Mine', authority: 'Mine', issuedOn: '2026-01-01' }),
  'POST /licences/:licenceId/end': () => ({ endedAs: 'GIVEN_UP' }),
  'POST /hr/people/:staffId/papers': () => photo(null, { kind: 'OTHER', title: 'Mine' }),
  'POST /pharmacy/bills/:billId/return': () => ({ ...cash(), backToStock: true, reason: 'Mine' }),
  'POST /pharmacy/dispenses/:dispenseId/return': () => ({ backToStock: true, reason: 'Mine' }),
};

const QUERIES = { 'GET /doctors/:doctorId/slots': `?day=${tomorrow}` };

const listRoutes = (router, prefix = '') =>
  router.stack.filter((layer) => layer.route).flatMap(({ route }) =>
    Object.keys(route.methods).map((method) => ({ method: method.toUpperCase(), path: (prefix + route.path).replace(/(.)\/$/, '$1') })));

const ROUTES = [
  ...listRoutes(hospitalRoutes),
  ...listRoutes(recordRoutes, '/records'),
  ...listRoutes(taskRoutes, '/tasks'),
  ...listRoutes(admissionRoutes, '/admissions'),
  ...listRoutes(labRoutes, '/lab'),
  ...listRoutes(imagingRoutes, '/imaging'),
  ...listRoutes(pharmacyRoutes, '/pharmacy'),
  ...listRoutes(purchasingRoutes, '/purchasing'),
  ...listRoutes(theatreRoutes, '/theatre'),
  ...listRoutes(hrRoutes, '/hr').filter((route) => !route.path.endsWith('/file')), // the shares again, line by line (doctorShare.test.js)
  ...listRoutes(licenceRoutes, '/licences'),
  ...listRoutes(equipmentRoutes, '/equipment'),
  ...listRoutes(emergencyRoutes, '/emergency'),
  ...listRoutes(ambulanceRoutes, '/ambulances'),
  ...listRoutes(bloodRoutes, '/blood'),
  ...listRoutes(incidentRoutes, '/incidents'),
  ...listRoutes(complaintRoutes, '/complaints'),
  ...listRoutes(certificateRoutes, '/certificates'),
  ...listRoutes(storeRoutes, '/store'),
  ...listRoutes(cleaningRoutes, '/cleaning'),
  ...listRoutes(mealRoutes, '/meals'),
  ...listRoutes(packageRoutes, '/packages'),
  ...listRoutes(listFileRoutes, '/lists'),
  ...listRoutes(figuresRoutes, '/figures').filter((route) => !/\/(file|paper)$/.test(route.path)), // the same again, and each writes itself into the log (figures.test.js)
  ...listRoutes(websiteRoutes, '/website'),
  ...listRoutes(accountsRoutes, '/accounts').filter((route) => !route.path.endsWith('/file')), // not JSON: the journal again, and the bills (accounts.test.js)
];

/** Everything in the database except sign-ins, as one value. */
async function fingerprint() {
  const tables = await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'sessions' ORDER BY 1`;
  const parts = [];
  for (const { tablename } of tables) {
    const [{ sum }] = await prisma.$queryRawUnsafe(`SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS sum FROM "${tablename}" t`);
    parts.push(`${tablename} ${sum}`);
  }
  return parts;
}

// These are pictures, and take no number: everyone gets their own hospital's.
const PICTURES = ['/logo', '/website/cover'];
const LISTS = ROUTES.filter((route) => route.method === 'GET' && !route.path.includes(':') && !PICTURES.includes(route.path) && !route.path.endsWith('/file')) // files are not JSON: bringIn.test.js
  .map((route) => route.path);

/** What every list and report says to the admin of a hospital. */
async function readAll(admin) {
  const answers = {};
  for (const path of LISTS) answers[path] = await admin.get(`/hospital${path}`);
  return answers;
}

let mine;
let theirs;
let quiet; // a hospital where nothing happens, and what its admin saw before the others came

before(async () => {
  await startApp();
  const { admin } = await newHospital();
  await admin.post('/hospital/hr/me/clock', { isHere: false }); // the time at work would go on
  quiet = { admin, seen: await readAll(admin) };
  theirs = await fullHospital('Secret');
  mine = await fullHospital('Own');
});
after(stopApp);

const fillIn = (path, ids) =>
  path.replace(/:(\w+)/g, (_, name) => {
    assert.ok(ids[name], `this test has no ${name} yet: add one to fullHospital()`);
    return ids[name];
  });

const send = (person, { method, path }, ids, body) =>
  person[method.toLowerCase()](`/hospital${fillIn(path, ids)}${QUERIES[`${method} ${path}`] ?? ''}`, body);

test("no address opens or changes another hospital's record, whatever the person's role", async () => {
  const routes = ROUTES.filter((route) => route.path.includes(':'));
  assert.ok(routes.length > 60, `only ${routes.length} addresses found`);
  const before = await fingerprint();
  const wrong = [];
  for (const route of routes) {
    const name = `${route.method} ${route.path}`;
    const params = route.path.match(/:\w+/g).map((param) => param.slice(1));
    // Their record; and where an address names two, theirs inside my own.
    const attempts = [theirs.ids, ...(params.length > 1 ? [{ ...mine.ids, [params.at(-1)]: theirs.ids[params.at(-1)] }] : [])];
    for (const [number, ids] of attempts.entries()) {
      const statuses = [];
      for (const role of ROLES) {
        const body = route.method === 'GET' || route.method === 'DELETE' ? undefined : (BODIES[name]?.(mine.ids) ?? {});
        const answer = await send(mine.people[role], route, ids, body);
        statuses.push(answer.status);
        // Inside my own stay, "this can't be taken off" is a refusal too.
        if (![403, 404, ...(number ? [409] : [])].includes(answer.status)) wrong.push(`${name} as ${role}, attempt ${number + 1}: ${answer.status} ${answer.message}`);
        if (JSON.stringify(answer).includes('Secret')) wrong.push(`${name} as ${role} shows something of theirs`);
      }
      if (!statuses.some((status) => status === 404 || status === 409)) wrong.push(`${name}: nobody got as far as the record (${statuses})`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(await fingerprint(), before, 'nothing changed anywhere');
});

test("no list, search or report shows anything of another hospital's", async () => {
  assert.ok(LISTS.length > 20);
  const { patientId, doctorId, departmentId, medicineId } = theirs.ids;
  const queries = ['', '?search=Secret', `?patientId=${patientId}`, `?doctorId=${doctorId}&departmentId=${departmentId}&ids=${medicineId}`];
  for (const path of LISTS) {
    const statuses = new Set();
    let hasNames = /^\/(reports|figures$|limits$|warnings$|notifications\/unread$|accounts\/(overview|balance-sheet)$|website\/overview$|blood\/stock$|incidents\/figures$|lists$)/.test(path); // figures only
    for (const role of ROLES) {
      for (const query of queries) {
        const answer = await mine.people[role].get(`/hospital${path}${query}`);
        statuses.add(answer.status);
        assert.ok(!JSON.stringify(answer).includes('Secret'), `${path}${query} as ${role}`);
      }
      hasNames ||= JSON.stringify(await theirs.people[role].get(`/hospital${path}`)).includes('Secret');
    }
    assert.deepEqual([...statuses].filter((status) => status !== 403), [200], path);
    assert.ok(hasNames, `${path} shows nothing to its own hospital, so this proves nothing: add some to fullHospital()`);
  }
  assert.deepEqual(await readAll(quiet.admin), quiet.seen, 'figures and lists of a hospital where nothing happened');
});

test('no hospital address opens for a platform admin or someone signed out', async () => {
  const platform = await newSuperAdmin();
  const visitor = browser();
  for (const route of ROUTES) {
    const name = `${route.method} ${route.path}`;
    assert.equal((await send(platform, route, theirs.ids)).status, 403, `${name} as platform admin`);
    assert.equal((await send(visitor, route, theirs.ids)).status, 401, `${name} signed out`);
  }
});

/**
 * Requests that name other records in their body. Each is sent with one of them
 * swapped for another hospital's, which must be refused, and then as it should be,
 * which shows that the swapped number was the reason.
 */
const USES = [
  ['RECEPTIONIST', 'POST /appointments', ['patientId', 'doctorId'], (ids) => ({ patientId: ids.patientId, doctorId: ids.doctorId, startsAt: at('09:00') })],
  ['RECEPTIONIST', 'POST /appointments/:bookedId/reschedule', ['doctorId'], (ids) => ({ doctorId: ids.doctorId, startsAt: at('10:30') })],
  ['RECEPTIONIST', 'POST /appointments/walk-in', ['walkInPatientId', 'doctorId'], (ids) => ({ ...HERE, patientId: ids.walkInPatientId, doctorId: ids.doctorId })],
  ['ADMIN', 'PUT /doctors/:doctorId', ['departmentId'], (ids) => ({ slotMinutes: 15, hours: [], departmentId: ids.departmentId })],
  ['DOCTOR', 'POST /records/:patientId/referrals', ['colleagueId'], (ids) => ({ toDoctorId: ids.colleagueId, reason: 'x', summary: 'x', requestKey: key() })],
  ['DOCTOR', 'POST /records/:patientId/certificates', ['babyId'], (ids) => ({ kind: 'BIRTH', babyId: ids.babyId, requestKey: key() })],
  ['DOCTOR', 'POST /tasks', ['patientId', 'staffId'], (ids) => ({ title: 'x', assigneeId: ids.staffId, patientId: ids.patientId, requestKey: key() })],
  ['RECEPTIONIST', 'POST /reminders', ['reminderId'], (ids) => ({ kind: 'APPOINTMENT', sourceId: ids.reminderId, outcome: 'NO_ANSWER' })],
  ['RECEPTIONIST', 'POST /patients/:newPatientId/insurance', ['insurerId'], (ids) => ({ insurerId: ids.insurerId, memberNo: '1' })],
  ['DOCTOR', 'PUT /appointments/:openVisitId/consultation', ['medicineId'], (ids) => ({ medicines: [{ medicineId: ids.medicineId, name: 'x' }] })],
  ['DOCTOR', 'POST /note-templates', ['medicineId'], (ids) => ({ name: 'x', medicines: [{ medicineId: ids.medicineId, name: 'x' }] })],
  ['PHARMACIST', 'PUT /pharmacy/safety/high-alert', ['medicineId'], (ids) => ({ medicineIds: [ids.medicineId], isHighAlert: false })],
  ['PHARMACIST', 'PUT /pharmacy/safety/time-critical', ['medicineId'], (ids) => ({ medicineIds: [ids.medicineId], isTimeCritical: false })],
  ['DOCTOR', 'POST /appointments/:openVisitId/lab-orders', ['testId'], (ids) => ({ testIds: [ids.testId] })],
  ['RECEPTIONIST', 'POST /bills', ['patientId', 'serviceId', 'insuranceId'], (ids) => ({ patientId: ids.patientId, services: [{ serviceId: ids.serviceId, quantity: 1 }], insuranceId: ids.insuranceId, ...cash({ expectedTotal: 90 }) })],
  ['RECEPTIONIST', 'POST /bills', ['appointmentId'], (ids) => ({ appointmentId: ids.appointmentId, services: [{ serviceId: ids.serviceId, quantity: 1 }], ...cash({ expectedTotal: 100 }) })],
  ['RECEPTIONIST', 'POST /admissions', ['patientId', 'doctorId', 'freeBedId'], (ids) => ({ patientId: ids.patientId, doctorId: ids.doctorId, bedId: ids.freeBedId })],
  ['RECEPTIONIST', 'POST /admissions/:admissionId/move', ['otherBedId'], (ids) => ({ bedId: ids.otherBedId })],
  ['NURSE', 'POST /admissions/:admissionId/charges', ['serviceId'], (ids) => ({ serviceId: ids.serviceId, requestKey: key() })],
  ['DOCTOR', 'POST /admissions/:admissionId/lab-orders', ['testId'], (ids) => ({ testIds: [ids.testId] })],
  ['DOCTOR', 'POST /admissions/:admissionId/rounds', ['medicineId'], (ids) => ({ findings: 'x', medicines: [{ medicineId: ids.medicineId, name: 'x' }], editor: key() })],
  ['NURSE', 'POST /admissions/:admissionId/chart/medicines', ['wardPrescribedId'], (ids) => ({ prescribedId: ids.wardPrescribedId, outcome: 'GIVEN', requestKey: key(), again: true })],
  ['NURSE', 'PUT /admissions/:admissionId/nurse', ['nurseId'], (ids) => ({ nurseId: ids.nurseId })],
  ['RECEPTIONIST', 'PUT /admissions/:admissionId/doctor', ['colleagueId'], (ids) => ({ doctorId: ids.colleagueId })],
  ['NURSE', 'POST /ward-board/handovers', ['wardId'], (ids) => ({ wardId: ids.wardId, lateReason: 'x', requestKey: key() })],
  ['ADMIN', 'PUT /hr/people/:staffId/job', ['departmentId'], (ids) => ({ jobTitle: 'x', kind: 'FULL_TIME', joinedOn: '2020-01-01', departmentId: ids.departmentId })],
  ['ADMIN', 'PUT /hr/people/:staffId/allowance', ['leaveTypeId'], (ids) => ({ leaveTypeId: ids.leaveTypeId, year: 2026, days: 3 })],
  ['ADMIN', 'POST /hr/leave', ['staffId', 'leaveTypeId'], (ids) => ({ staffId: ids.staffId, leaveTypeId: ids.leaveTypeId, fromDay: '2027-04-01', requestKey: key() })],
  ['ADMIN', 'POST /hr/roster', ['staffId', 'wardId'], (ids) => ({ staffIds: [ids.staffId], wardId: ids.wardId, days: ['2027-05-01'], start: '08:00', end: '16:00' })],
  ['ACCOUNTANT', 'POST /accounts/entries', ['bookAccountId', 'cashAccountId'], (ids) => ({ kind: 'EXPENSE', accountId: ids.bookAccountId, moneyAccountId: ids.cashAccountId, amount: 1, memo: 'x', requestKey: key() })],
  ['ACCOUNTANT', 'POST /hr/payroll/:payrollId/payments', ['payslipId'], (ids) => ({ payslipIds: [ids.payslipId], method: 'CASH' })],
  ['ADMIN', 'POST /hr/attendance', ['staffId'], (ids) => ({ staffId: ids.staffId, cameAt: '2026-12-01T08:00:00+05:45', leftAt: '2026-12-01T16:00:00+05:45', note: 'x' })],
  ['DOCTOR', 'POST /hr/me/leave', ['leaveTypeId'], (ids) => ({ leaveTypeId: ids.leaveTypeId, fromDay: '2027-06-01', requestKey: key() })],
  ['DOCTOR', 'POST /theatre/surgeries', ['admissionId', 'roomId', 'doctorId', 'colleagueId', 'serviceId'], (ids) => ({ admissionId: ids.admissionId, operation: 'x', roomId: ids.roomId, surgeonId: ids.doctorId, anaesthetistId: ids.colleagueId, serviceId: ids.serviceId, startsAt: at('18:00'), minutes: 30, requestKey: key() })],
  ['RECEPTIONIST', 'POST /lab/orders', ['labPatientId', 'testId'], (ids) => ({ patientId: ids.labPatientId, testIds: [ids.testId] })],
  ['DOCTOR', 'POST /appointments/:openVisitId/imaging-orders', ['studyId'], (ids) => ({ studyIds: [ids.studyId] })],
  ['RECEPTIONIST', 'POST /imaging/orders', ['inBedId', 'studyId'], (ids) => ({ patientId: ids.inBedId, studyIds: [ids.studyId] })],
  ['LAB_TECHNICIAN', 'POST /lab/controls', ['testId'], (ids) => ({ name: key(), lotNo: 'x', expiresOn: '2035-01-01', targets: [{ testId: ids.testId, partName: 'Haemoglobin', mean: 1, sd: 1 }] })],
  ['LAB_TECHNICIAN', 'POST /lab/orders/:orderId/send-outs', ['outsideLabId', 'orderTestId'], (ids) => ({ labId: ids.outsideLabId, testIds: [ids.orderTestId], requestKey: key() })],
  ['LAB_TECHNICIAN', 'PUT /lab/orders/:orderId/results', ['orderTestId'], (ids) => ({ tests: [{ id: ids.orderTestId, values: { 1: '12' } }] })],
  ['PHARMACIST', 'POST /pharmacy/stock/receive', ['medicineId'], (ids) => ({ medicineId: ids.medicineId, batchNo: 'N', expiresOn: '2035-01-01', quantity: 1, requestKey: key() })],
  ['PHARMACIST', 'POST /purchasing/orders', ['supplierId', 'medicineId'], (ids) => ({ supplierId: ids.supplierId, lines: [{ medicineId: ids.medicineId, quantity: 1, unitCost: 1 }], requestKey: key() })],
  ['PHARMACIST', 'POST /purchasing/deliveries', ['supplierId', 'medicineId'], (ids) => ({ supplierId: ids.supplierId, lines: [{ medicineId: ids.medicineId, batchNo: 'D', expiresOn: '2035-01-01', quantity: 1, unitCost: 1 }], requestKey: key() })],
  ['PHARMACIST', 'POST /purchasing/deliveries', ['purchaseId', 'purchaseLineId'], (ids) => ({ orderId: ids.purchaseId, lines: [{ purchaseLineId: ids.purchaseLineId, batchNo: 'E', expiresOn: '2035-01-01', quantity: 1, unitCost: 1 }], requestKey: key() })],
  ['RECEPTIONIST', 'POST /ambulances/trips', ['patientId'], (ids) => ({ callerName: 'x', pickUp: 'x', destination: 'x', patientId: ids.patientId, requestKey: key() })],
  ['RECEPTIONIST', 'POST /ambulances/trips', ['spareAmbulanceId'], (ids) => ({ callerName: 'x', pickUp: 'x', destination: 'x', ambulanceId: ids.spareAmbulanceId, requestKey: key() })],
  ['RECEPTIONIST', 'POST /emergency', ['patientId', 'tripId'], (ids) => ({ patientId: ids.patientId, tripId: ids.tripId, cameBy: 'WALKED', complaint: 'x', requestKey: key() })],
  ['RECEPTIONIST', 'POST /emergency/:emergencyId/identify', ['labPatientId'], (ids) => ({ patientId: ids.labPatientId, reason: 'x', anyway: ['DIFFERENT'] })],
  ['LAB_TECHNICIAN', 'PUT /blood/setup/components', ['serviceId'], (ids) => ({ component: 'PLASMA', serviceId: ids.serviceId })],
  ['LAB_TECHNICIAN', 'POST /blood/samples', ['patientId'], (ids) => ({ patientId: ids.patientId, label: key(), takenAt: '2026-01-01T08:00:00Z', takenBy: 'x', bloodGroup: 'O+' })],
  ['LAB_TECHNICIAN', 'POST /blood/units/:plasmaId/results', ['screenTestId'], (ids) => ({ results: [{ testId: ids.screenTestId, isReactive: false }] })],
  ['LAB_TECHNICIAN', 'POST /blood/reactions/:reactionId/look', [], () => ({ finding: 'x', sisters: 'FREE' })],
  ['LAB_TECHNICIAN', 'POST /blood/requests/:bloodRequestId/matches', ['plasmaId'], (ids) => ({ unitId: ids.plasmaId, result: 'NOT_NEEDED' })],
  ['NURSE', 'POST /incidents', ['staffId'], (ids) => ({ kind: 'OTHER', harm: 'NEAR_MISS', happenedAt: '2026-01-01T08:00:00Z', place: 'x', text: 'x', staffId: ids.staffId, requestKey: key() })],
  ['ADMIN', 'POST /incidents/:incidentId/assign', ['staffId'], (ids) => ({ assigneeId: ids.staffId })],
  ['RECEPTIONIST', 'POST /complaints', ['staffId', 'departmentId'], (ids) => ({ isPraise: true, about: 'STAFF', text: 'x', staffId: ids.staffId, departmentId: ids.departmentId, requestKey: key() })],
  ['PHARMACIST', 'POST /store/deliveries', ['supplierId', 'storeItemId'], (ids) => ({ supplierId: ids.supplierId, lines: [{ itemId: ids.storeItemId, quantity: 1, unitCost: 1 }], requestKey: key() })],
  ['PHARMACIST', 'POST /store/counts', ['storeBatchId'], (ids) => ({ lines: [{ batchId: ids.storeBatchId, counted: 45, expected: 45 }], requestKey: key() })],
  ['NURSE', 'POST /store/requests', ['wardId', 'storeItemId'], (ids) => ({ wardId: ids.wardId, lines: [{ itemId: ids.storeItemId, quantity: 1 }], requestKey: key() })],
  ['NURSE', 'POST /store/requests', ['departmentId'], (ids) => ({ departmentId: ids.departmentId, lines: [{ itemId: ids.storeItemId, quantity: 1 }], requestKey: key() })],
  ['PHARMACIST', 'POST /store/requests/:storeRequestId/approve', ['storeLineId'], (ids) => ({ lines: [{ lineId: ids.storeLineId, quantity: 6 }] })],
  ['PHARMACIST', 'POST /store/requests/:storeRequestId/give', ['storeLineId'], (ids) => ({ lines: [{ lineId: ids.storeLineId, quantity: 1 }], requestKey: key() })],
  ['STAFF', 'POST /cleaning', ['freeBedId'], (ids) => ({ kind: 'BED', bedId: ids.freeBedId, requestKey: key() })],
  ['STAFF', 'POST /cleaning', ['wardId'], (ids) => ({ kind: 'ROUND', wardId: ids.wardId, requestKey: key() })],
  ['STAFF', 'POST /meals/marks', ['mealId', 'admissionId'], (ids) => ({ mealId: ids.mealId, marks: [{ admissionId: ids.admissionId, isTaken: true }] })],
  ['ADMIN', 'POST /packages', ['testId', 'studyId', 'serviceId'], (ids) => ({ name: key(), price: 1, testIds: [ids.testId], studyIds: [ids.studyId], services: [{ serviceId: ids.serviceId, quantity: 1 }] })],
  ['RECEPTIONIST', 'POST /packages/sales', ['patientId', 'packageId'], (ids) => ({ patientId: ids.patientId, packageId: ids.packageId, seenAt: ids.packageSeenAt, anyway: ['ALREADY_ORDERED'], payment: cash({ expectedTotal: 0 }) })],
  ['ADMIN', 'POST /meals/times', ['serviceId'], (ids) => ({ name: key(), startsAt: '16:00', serviceId: ids.serviceId })],
  ['ADMIN', 'POST /website/posts', ['fileId'], (ids) => ({ kind: 'NEWS', title: 'x', body: 'x', show: 'NO', pictureId: ids.fileId })],
  ['ADMIN', 'POST /website/pages/:pageId/restore', ['versionId'], (ids) => ({ versionId: ids.versionId })],
  ['PHARMACIST', 'POST /pharmacy/reviews', ['consultationId'], (ids) => ({ kind: 'PRESCRIBED', id: ids.consultationId, result: 'FINE' })],
  ['PHARMACIST', 'POST /pharmacy/dispense', ['medicineId', 'patientId'], (ids) => ({ patientId: ids.patientId, lines: [{ medicineId: ids.medicineId, quantity: 1 }], allergiesAsked: true, allergyReason: 'x', payment: cash({ expectedTotal: 1 }) })],
  ['PHARMACIST', 'POST /pharmacy/dispense', ['consultationId', 'prescribedId'], (ids) => ({ consultationId: ids.consultationId, lines: [{ medicineId: ids.medicineId, prescribedId: ids.prescribedId, quantity: 1 }], allergiesAsked: true, allergyReason: 'x', payment: cash({ expectedTotal: 1 }) })],
  ['DOCTOR', 'POST /records/:patientId/notes', ['patientNoteId'], (ids) => ({ text: 'x', addsToId: ids.patientNoteId, requestKey: key() })],
  ['DOCTOR', 'POST /theatre/surgeries/:surgeryId/team', ['nurseId'], (ids) => ({ role: 'OTHER', userId: ids.nurseId })],
  ['DOCTOR', 'POST /theatre/surgeries/:surgeryId/counts', ['nurseId'], (ids) => ({ phase: 'FIRST', items: [{ kind: 'SWAB', counted: 1 }], countedWithId: ids.nurseId, requestKey: key() })],
  ['DOCTOR', 'POST /theatre/surgeries/:surgeryId/samples/send', ['specimenId', 'testId'], (ids) => ({ sampleIds: [ids.specimenId], testIds: [ids.testId], anyway: ['ALREADY_ORDERED'] })],
  ['ADMIN', 'POST /tasks/hand-over', ['taskId', 'nurseId'], (ids) => ({ taskIds: [ids.taskId], assigneeId: ids.nurseId })],
  ['NURSE', 'POST /tasks/:taskId/pass', ['staffId'], (ids) => ({ assigneeId: ids.staffId })],
  ['RECEPTIONIST', 'POST /appointments/:waitingId/change-doctor', ['colleagueId'], (ids) => ({ doctorId: ids.colleagueId, anyway: ['DOCTOR_NOT_IN'] })],
  ['RECEPTIONIST', 'POST /appointments/call-next', ['colleagueId'], (ids) => ({ doctorId: ids.colleagueId })],
  ['RECEPTIONIST', 'POST /admissions/:askedId/admit', ['bedId'], (ids) => ({ bedId: ids.bedId, anyway: ['BED_NOT_CLEAN'] })], // the one the move above left free
];

test("another hospital's records can't be used inside my own", async () => {
  const { RECEPTIONIST: desk } = mine.people;
  const stranger = await newPatient(desk, { name: 'Own new patient' });
  const { appointment: booked } = await must(desk.post('/hospital/appointments', { patientId: stranger.id, doctorId: mine.ids.doctorId, startsAt: at('10:00') }));
  Object.assign(mine.ids, { labPatientId: (await newPatient(desk, { name: 'Own lab patient' })).id, newPatientId: stranger.id, walkInPatientId: stranger.id, bookedId: booked.id, openVisitId: (await mine.arrive(stranger.id)).id });
  mine.ids.spareAmbulanceId = (await must(mine.people.ADMIN.post('/hospital/ambulances', { plateNo: 'Own spare' }))).ambulance.id;
  mine.ids.waitingId = (await mine.arrive((await newPatient(desk, { name: 'Own waiting patient' })).id)).id;
  const { id: visitId } = await mine.arrive((await newPatient(desk, { name: 'Own patient to admit' })).id);
  await must(mine.people.DOCTOR.post(`/hospital/appointments/${visitId}/admission`, { reason: 'x' }));
  mine.ids.askedId = (await prisma.admission.findFirst({ where: { hospitalId: mine.hospitalId, status: 'REQUESTED' } })).id;
  const ids = { ...theirs.ids, walkInPatientId: theirs.ids.patientId, labPatientId: theirs.ids.patientId, spareAmbulanceId: theirs.ids.ambulanceId };

  for (const [role, name, swaps, body] of USES) {
    const [method, path] = name.split(' ');
    const ask = (values) => send(mine.people[role], { method, path }, mine.ids, body(values));
    for (const swap of swaps) {
      const refused = await ask({ ...mine.ids, [swap]: ids[swap] });
      assert.ok([400, 404, 409].includes(refused.status), `${name} with their ${swap}: ${refused.status} ${refused.message}`);
      assert.ok(!JSON.stringify(refused).includes('Secret'), `${name} with their ${swap} names it: ${refused.message}`);
    }
    const allowed = await ask(mine.ids);
    assert.ok(allowed.status < 300, `${name} with my own: ${allowed.status} ${allowed.message}`);
  }

  // One of their nurses is no witness here, though the password is right.
  const throwAway = (witnessId) => mine.people.PHARMACIST.post(`/hospital/pharmacy/stock/${mine.ids.batchId}/write-off`, { kind: 'OTHER', quantity: 1, reason: 'x', witnessId, witnessPassword: PASSWORD, requestKey: key() });
  assert.equal((await throwAway(theirs.ids.nurseId)).code, 'WRONG_WITNESS');
  await must(throwAway(mine.ids.nurseId));

  // The key that stops a payment being taken twice is each hospital's own.
  const { requestKey } = await prisma.bill.findUnique({ where: { id: theirs.ids.billId } });
  const paid = await must(desk.post('/hospital/bills', { patientId: stranger.id, services: [{ serviceId: mine.ids.serviceId, quantity: 1 }], ...cash({ expectedTotal: 100 }), requestKey }));
  assert.equal(paid.bill.patient.name, 'Own new patient');
});

test('in the database, no record of one hospital points to a record of another', async () => {
  const links = await prisma.$queryRaw`
    SELECT c.conname AS name, c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent, a.attname AS column
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND array_length(c.conkey, 1) = 1
      AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c.conrelid AND attname = 'hospital_id')
      AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = c.confrelid AND attname = 'hospital_id')`;
  assert.ok(links.length > 30, `only ${links.length} links found`);
  for (const { child, parent, column } of links) {
    const [{ crossed }] = await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS crossed FROM ${child} c JOIN ${parent} p ON p.id = c."${column}" WHERE p.hospital_id <> c.hospital_id`,
    );
    assert.equal(crossed, 0, `${child}.${column}`);
  }
});
