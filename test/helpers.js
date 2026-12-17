import app from '../src/app.js';
import { env } from '../src/config/env.js';
import prisma from '../src/lib/prisma.js';
import { hashPassword } from '../src/utils/password.js';

export const PASSWORD = 'correct-horse-1';

let server;
let count = 0;

export async function startApp() {
  if (!new URL(process.env.DATABASE_URL).pathname.endsWith('_test')) throw new Error('Refusing to empty a non-test database');
  await prisma.$executeRaw`TRUNCATE hospitals, users, plans, token_counters RESTART IDENTITY CASCADE`;
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
}

export async function stopApp() {
  server.close();
  await prisma.$disconnect();
}

/** One browser: keeps its cookie between requests, like a person's own tab would. */
export function browser() {
  let cookie = '';
  const send = async (method, path, body, headers = {}) => {
    const response = await fetch(`http://localhost:${server.address().port}/api${path}`, {
      method,
      headers: {
        Origin: env.clientUrl,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body && !(body instanceof FormData) ? JSON.stringify(body) : body,
    });
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0].endsWith('=') ? '' : set.split(';')[0];
    return { status: response.status, ...(await response.json()) };
  };
  return {
    get: (path, headers) => send('GET', path, undefined, headers),
    post: (path, body, headers) => send('POST', path, body, headers),
    put: (path, body) => send('PUT', path, body),
    patch: (path, body) => send('PATCH', path, body),
    delete: (path) => send('DELETE', path),
    get cookie() { return cookie; },
    set cookie(value) { cookie = value; },
  };
}

/** A freshly registered hospital admin, signed in. */
export async function newAdmin() {
  const email = `admin${++count}@hospital.test`;
  const me = browser();
  const signup = await me.post('/auth/signup', { hospitalName: `Hospital ${count}`, name: 'Asha Rai', email, password: PASSWORD });
  return { me, email, signup };
}

/** A platform admin, signed in. */
export async function newSuperAdmin() {
  const email = `platform${++count}@hms.test`;
  await prisma.user.create({ data: { name: 'Platform', email, role: 'SUPER_ADMIN', password: await hashPassword(PASSWORD) } });
  const me = browser();
  await me.post('/auth/login', { email, password: PASSWORD });
  return me;
}

/** Say they are at work: until then nobody in a hospital can change anything (middleware/clockGate.js). */
export const arrive = (me) => me.post('/hospital/hr/me/clock', { isHere: true });

/** A verified hospital with its admin signed in and at work. */
export async function newHospital() {
  const { me, signup } = await newAdmin();
  await prisma.hospital.update({ where: { id: signup.hospital.id }, data: { status: 'ACTIVE' } });
  await arrive(me);
  return { admin: me, hospitalId: signup.hospital.id, adminId: signup.user.id };
}

/** A staff member the admin added, signed in and at work. */
export async function newStaff(admin, role, name = `${role} ${++count}`) {
  const email = `staff${++count}@hospital.test`;
  const { staff } = await admin.post('/hospital/staff', { name, email, role, password: PASSWORD });
  const me = browser();
  await me.post('/auth/login', { email, password: PASSWORD });
  await arrive(me);
  return { me, id: staff.id, email };
}

/** Part of a booking or walk-in: yes, we mean it. Tests run at any time of the day, whatever the doctor's hours, and use one patient often. */
export const HERE = { anyway: ['DOCTOR_NOT_IN', 'ALREADY_BOOKED'] };

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

/** A doctor who works the given hours every day, in 15-minute appointments, free unless given a fee. */
export async function newDoctor(admin, { start = '09:00', end = '11:00', slotMinutes = 15, consultationFee = 0, name } = {}) {
  const doctor = await newStaff(admin, 'DOCTOR', name);
  const hours = EVERY_DAY.map((weekday) => ({ weekday, start, end }));
  await admin.put(`/hospital/doctors/${doctor.id}`, { slotMinutes, consultationFee, hours });
  return doctor;
}

export async function newPatient(desk, values = {}) {
  const { patient } = await desk.post('/hospital/patients', { name: `Patient ${++count}`, gender: 'FEMALE', ...values });
  return patient;
}

/** Put some of a batch aside and have the admin approve it, so that it leaves the stock. */
export async function writeOff(pharmacist, admin, batchId, values) {
  const raised = await pharmacist.post(`/hospital/pharmacy/stock/${batchId}/write-off`, { kind: 'DAMAGED', reason: 'Broken', requestKey: `write-off-${++count}`, ...values });
  if (raised.status >= 300) return raised;
  const { rows } = await admin.get('/hospital/pharmacy/write-offs?pageSize=100');
  return admin.post(`/hospital/pharmacy/write-offs/${rows.at(-1).id}/approve`);
}
