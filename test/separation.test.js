import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import admissionRoutes from '../src/routes/admission.routes.js';
import hospitalRoutes from '../src/routes/hospital.routes.js';
import labRoutes from '../src/routes/lab.routes.js';
import pharmacyRoutes from '../src/routes/pharmacy.routes.js';
import { localDay } from '../src/utils/localTime.js';
import { browser, newDoctor, newHospital, newPatient, newStaff, newSuperAdmin, startApp, stopApp } from './helpers.js';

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
const ROLES = ['ADMIN', 'DOCTOR', 'NURSE', 'RECEPTIONIST', 'PHARMACIST', 'LAB_TECHNICIAN', 'ACCOUNTANT', 'STAFF'];

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}

const photo = (type) => {
  const form = new FormData();
  if (type) form.append('type', type);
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
  const { DOCTOR, RECEPTIONIST: desk, PHARMACIST: pharmacist, LAB_TECHNICIAN: lab } = people;

  const { department } = await must(admin.post('/hospital/departments', { name: `${mark} eye` }));
  await must(admin.post(`/hospital/doctors/${doctor.id}/time-off`, { startsAt: at('15:00'), endsAt: at('16:00'), reason: mark }));
  const { service } = await must(admin.post('/hospital/services', { name: `${mark} X-ray`, price: 100 }));
  const { rule: taxRule } = await must(admin.post('/hospital/tax-rules', { name: `${mark} tax`, ratePercent: 0 }));
  const { test: labTest } = await must(admin.post('/hospital/lab/tests', { name: `${mark} blood`, sample: 'BLOOD', price: 0, parts: [{ name: 'Haemoglobin', unit: 'g/dL' }] }));
  const { insurer } = await must(admin.post('/hospital/insurers', { name: `${mark} insurer`, kind: 'PRIVATE', claimedBy: 'PATIENT', discountPercent: 10 }));
  const { wards } = await must(admin.post('/hospital/wards', { name: `${mark} ward`, dailyPrice: 10, bedCount: 5 }));
  const { medicine } = await must(pharmacist.post('/hospital/pharmacy/medicines', { name: `${mark} tablets`, strength: '1 mg', form: 'TABLET', price: 1, saleRule: 'ANYONE' }));
  await must(pharmacist.post('/hospital/pharmacy/stock/receive', { medicineId: medicine.id, batchNo: mark, expiresOn: tomorrow, quantity: 500, requestKey: key() }));

  const patient = await newPatient(desk, { name: `${mark} patient` });
  const { insurances } = await must(desk.post(`/hospital/patients/${patient.id}/insurance`, { insurerId: insurer.id, memberNo: mark }));
  await must(desk.post(`/hospital/patients/${patient.id}/insurance/${insurances[0].id}/card`, photo()));
  await must(desk.post(`/hospital/deposits/${patient.id}`, cash({ treatment: 1000 })));

  const arrive = async (patientId) => (await must(desk.post('/hospital/appointments/walk-in', { patientId, doctorId: doctor.id }))).appointment;
  const visit = await arrive(patient.id);
  const path = `/hospital/appointments/${visit.id}`;
  await must(DOCTOR.post(`${path}/vitals`, { pulse: 70 }));
  await must(DOCTOR.post(`${path}/allergies`, { substance: `${mark} dust` }));
  await must(DOCTOR.post(`${path}/lab-orders`, { testIds: [labTest.id], note: mark }));
  const written = await must(DOCTOR.put(`${path}/consultation`, { diagnosis: mark, medicines: [{ medicineId: medicine.id, name: `${mark} tablets` }], finish: true }));
  const { bill } = await must(desk.post('/hospital/bills', { patientId: patient.id, services: [{ serviceId: service.id, quantity: 1 }], ...cash({ expectedTotal: 100 }) }));
  const order = await prisma.labOrder.findFirst({ where: { hospitalId } });
  await must(lab.post(`/hospital/lab/orders/${order.id}/samples`));

  const inBed = await newPatient(desk, { name: `${mark} in bed` });
  const { admission } = await must(desk.post('/hospital/admissions', { patientId: inBed.id, doctorId: doctor.id, bedId: wards[0].beds[0].id }));
  await must(desk.post(`/hospital/admissions/${admission.id}/charges`, { serviceId: service.id, requestKey: key() }));
  await must(pharmacist.post('/hospital/pharmacy/dispense', { onStay: true, patientId: inBed.id, lines: [{ medicineId: medicine.id, quantity: 1 }], allergiesAsked: true, requestKey: key() }));

  const document = await prisma.hospitalDocument.create({ data: { hospitalId, type: 'OTHER', fileName: `${mark}.pdf`, storageKey: `${hospitalId}/${mark}.pdf`, mimeType: 'application/pdf', sizeBytes: 1 } });
  const account = await prisma.hospitalBankAccount.create({ data: { hospitalId, accountName: mark, bankName: mark, accountNo: mark } });
  const first = async (model) => (await prisma[model].findFirst({ where: { hospitalId } })).id;
  const ids = {
    documentId: document.id, accountId: account.id, staffId: doctor.id, doctorId: doctor.id, departmentId: department.id,
    timeOffId: (await prisma.doctorTimeOff.findFirst({ where: { doctorId: doctor.id } })).id,
    patientId: patient.id, insuranceId: insurances[0].id, insurerId: insurer.id, appointmentId: visit.id, code: visit.bookingCode,
    allergyId: (await prisma.allergy.findFirst({ where: { patientId: patient.id } })).id,
    taxRuleId: taxRule?.id ?? (await first('taxRule')), serviceId: service.id, billId: bill.id,
    wardId: wards[0].id, bedId: wards[0].beds[0].id, freeBedId: wards[0].beds[1].id, otherBedId: wards[0].beds[2].id,
    admissionId: admission.id, chargeId: (await prisma.admissionCharge.findFirst({ where: { admissionId: admission.id } })).id,
    testId: labTest.id, orderId: order.id, orderTestId: (await prisma.labOrderTest.findFirst({ where: { orderId: order.id } })).id, sampleId: (await prisma.labSample.findFirst({ where: { orderId: order.id } })).id,
    prescribedId: (await prisma.prescribedMedicine.findFirst({ where: { consultationId: written.visit.consultation.id } })).id,
    medicineId: medicine.id, batchId: await first('stockBatch'), consultationId: written.visit.consultation.id, dispenseId: await first('dispense'),
  };
  return { hospitalId, people, ids, arrive };
}

/** What a request must hold to get as far as looking for the record in its address. */
const BODIES = {
  'PUT /doctors/:doctorId': () => ({ slotMinutes: 15, hours: [] }),
  'POST /doctors/:doctorId/time-off': () => ({ startsAt: at('12:00'), endsAt: at('13:00') }),
  'PUT /patients/:patientId': () => ({ name: 'Taken', gender: 'MALE' }),
  'POST /patients/:patientId/insurance': (ids) => ({ insurerId: ids.insurerId, memberNo: '1' }),
  'PUT /patients/:patientId/insurance/:insuranceId': () => ({ memberNo: '1' }),
  'POST /patients/:patientId/insurance/:insuranceId/card': () => photo(),
  'PUT /insurers/:insurerId': () => ({ name: 'Taken', kind: 'PRIVATE', claimedBy: 'PATIENT' }),
  'POST /appointments/:appointmentId/reschedule': () => ({ startsAt: at('10:00') }),
  'POST /bills/:billId/refund': () => ({ ...cash(), reason: 'Mine' }),
  'POST /admissions/:admissionId/admit': (ids) => ({ bedId: ids.freeBedId }),
  'POST /admissions/:admissionId/move': (ids) => ({ bedId: ids.freeBedId }),
  'POST /admissions/:admissionId/charges/:chargeId/cancel': () => ({ reason: 'Mine' }),
  'POST /lab/samples/:sampleId/reject': () => ({ reason: 'Mine' }),
  'PUT /lab/orders/:orderId/results': (ids) => ({ tests: [{ id: ids.orderTestId, values: { 1: '12' } }] }),
  'POST /pharmacy/stock/:batchId/correct': () => ({ counted: 1, expected: 499, reason: 'Mine' }),
  'POST /pharmacy/stock/:batchId/write-off': () => ({ quantity: 1, reason: 'Mine' }),
  'POST /pharmacy/bills/:billId/return': () => ({ ...cash(), backToStock: true, reason: 'Mine' }),
  'POST /pharmacy/dispenses/:dispenseId/return': () => ({ backToStock: true, reason: 'Mine' }),
};

const QUERIES = { 'GET /doctors/:doctorId/slots': `?day=${tomorrow}` };

const listRoutes = (router, prefix = '') =>
  router.stack.filter((layer) => layer.route).flatMap(({ route }) =>
    Object.keys(route.methods).map((method) => ({ method: method.toUpperCase(), path: (prefix + route.path).replace(/(.)\/$/, '$1') })));

const ROUTES = [
  ...listRoutes(hospitalRoutes),
  ...listRoutes(admissionRoutes, '/admissions'),
  ...listRoutes(labRoutes, '/lab'),
  ...listRoutes(pharmacyRoutes, '/pharmacy'),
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

const LISTS = ROUTES.filter((route) => route.method === 'GET' && !route.path.includes(':')).map((route) => route.path);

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
    let hasNames = path.startsWith('/reports'); // figures only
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
  ['RECEPTIONIST', 'POST /appointments/walk-in', ['walkInPatientId', 'doctorId'], (ids) => ({ patientId: ids.walkInPatientId, doctorId: ids.doctorId })],
  ['ADMIN', 'PUT /doctors/:doctorId', ['departmentId'], (ids) => ({ slotMinutes: 15, hours: [], departmentId: ids.departmentId })],
  ['RECEPTIONIST', 'POST /patients/:newPatientId/insurance', ['insurerId'], (ids) => ({ insurerId: ids.insurerId, memberNo: '1' })],
  ['DOCTOR', 'PUT /appointments/:openVisitId/consultation', ['medicineId'], (ids) => ({ medicines: [{ medicineId: ids.medicineId, name: 'x' }] })],
  ['DOCTOR', 'POST /appointments/:openVisitId/lab-orders', ['testId'], (ids) => ({ testIds: [ids.testId] })],
  ['RECEPTIONIST', 'POST /bills', ['patientId', 'serviceId', 'insuranceId'], (ids) => ({ patientId: ids.patientId, services: [{ serviceId: ids.serviceId, quantity: 1 }], insuranceId: ids.insuranceId, ...cash({ expectedTotal: 90 }) })],
  ['RECEPTIONIST', 'POST /bills', ['appointmentId'], (ids) => ({ appointmentId: ids.appointmentId, services: [{ serviceId: ids.serviceId, quantity: 1 }], ...cash({ expectedTotal: 100 }) })],
  ['RECEPTIONIST', 'POST /admissions', ['patientId', 'doctorId', 'freeBedId'], (ids) => ({ patientId: ids.patientId, doctorId: ids.doctorId, bedId: ids.freeBedId })],
  ['RECEPTIONIST', 'POST /admissions/:admissionId/move', ['otherBedId'], (ids) => ({ bedId: ids.otherBedId })],
  ['NURSE', 'POST /admissions/:admissionId/charges', ['serviceId'], (ids) => ({ serviceId: ids.serviceId, requestKey: key() })],
  ['DOCTOR', 'POST /admissions/:admissionId/lab-orders', ['testId'], (ids) => ({ testIds: [ids.testId] })],
  ['DOCTOR', 'POST /admissions/:admissionId/rounds', ['medicineId'], (ids) => ({ findings: 'x', medicines: [{ medicineId: ids.medicineId, name: 'x' }], editor: key() })],
  ['RECEPTIONIST', 'POST /lab/orders', ['labPatientId', 'testId'], (ids) => ({ patientId: ids.labPatientId, testIds: [ids.testId] })],
  ['LAB_TECHNICIAN', 'PUT /lab/orders/:orderId/results', ['orderTestId'], (ids) => ({ tests: [{ id: ids.orderTestId, values: { 1: '12' } }] })],
  ['PHARMACIST', 'POST /pharmacy/stock/receive', ['medicineId'], (ids) => ({ medicineId: ids.medicineId, batchNo: 'N', expiresOn: '2035-01-01', quantity: 1, requestKey: key() })],
  ['PHARMACIST', 'POST /pharmacy/dispense', ['medicineId', 'patientId'], (ids) => ({ patientId: ids.patientId, lines: [{ medicineId: ids.medicineId, quantity: 1 }], allergiesAsked: true, payment: cash({ expectedTotal: 1 }) })],
  ['PHARMACIST', 'POST /pharmacy/dispense', ['consultationId', 'prescribedId'], (ids) => ({ consultationId: ids.consultationId, lines: [{ medicineId: ids.medicineId, prescribedId: ids.prescribedId, quantity: 1 }], allergiesAsked: true, payment: cash({ expectedTotal: 1 }) })],
];

test("another hospital's records can't be used inside my own", async () => {
  const { RECEPTIONIST: desk } = mine.people;
  const stranger = await newPatient(desk, { name: 'Own new patient' });
  const { appointment: booked } = await must(desk.post('/hospital/appointments', { patientId: stranger.id, doctorId: mine.ids.doctorId, startsAt: at('10:00') }));
  Object.assign(mine.ids, { labPatientId: (await newPatient(desk, { name: 'Own lab patient' })).id, newPatientId: stranger.id, walkInPatientId: stranger.id, bookedId: booked.id, openVisitId: (await mine.arrive(stranger.id)).id });
  const ids = { ...theirs.ids, walkInPatientId: theirs.ids.patientId, labPatientId: theirs.ids.patientId };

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
