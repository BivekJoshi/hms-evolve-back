import './env.js';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { localDay } from '../src/utils/localTime.js';
import { newHospital, newPatient, newStaff, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

let keys = 0;
const key = () => `incident-test-${++keys}`;
const AT = '/hospital/incidents';
const COMPLAINTS = '/hospital/complaints';
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
const report = (values) => ({ kind: 'FALL', harm: 'SOME_HARM', happenedAt: ago(1), place: 'Ward A', text: 'Slipped on a wet floor', requestKey: key(), ...values });

async function must(answer) {
  const result = await answer;
  assert.ok(result.status < 300, `${result.status} ${result.message}`);
  return result;
}

test('anyone reports, the admin follows it up, and the reporter reads what is changed', async () => {
  const { admin } = await newHospital();
  const cleaner = await newStaff(admin, 'STAFF');
  const nurse = await newStaff(admin, 'NURSE');
  const desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  const patient = await newPatient(desk);

  assert.equal((await cleaner.me.post(AT, report({ text: '' }))).status, 400);
  assert.equal((await cleaner.me.post(AT, report({ happenedAt: ago(-2) }))).status, 400);
  assert.equal((await cleaner.me.post(AT, report({ patientNo: 999 }))).code, 'NO_PATIENT');
  assert.ok((await cleaner.me.get(`${AT}/options`)).readers.some((reader) => reader.name === 'Asha Rai'), 'who will read it is said first');
  const body = report({ patientNo: patient.patientNo, staffId: nurse.id, doneAtOnce: 'Helped up' });
  for (let i = 0; i < 2; i++) await must(cleaner.me.post(AT, body));

  const { rows, counts } = await must(admin.get(AT));
  assert.deepEqual([rows.length, counts.NEW, rows[0].patient.id, rows[0].incidentNo], [1, 1, patient.id, 1]);
  assert.match(rows[0].reportedBy, /STAFF/);
  const { id } = rows[0];
  assert.ok((await admin.get('/hospital/notifications')).rows.some((notice) => notice.page === 'INCIDENT' && notice.targetId === id && !notice.text.includes('Slipped')));

  // Nobody else reads it, until they are asked to
  for (const person of [cleaner.me, nurse.me, desk]) {
    assert.equal((await person.get(`${AT}/${id}`)).status, 404);
    assert.equal((await person.get(AT)).rows.length, 0);
    assert.equal((await person.post(`${AT}/${id}/findings`, { text: 'x' })).status, 404);
    assert.equal((await person.post(`${AT}/${id}/close`, { text: 'x' })).status, 403);
    assert.equal((await person.get(`${AT}/figures`)).status, 403);
  }
  assert.equal((await admin.post(`${AT}/${id}/assign`, { assigneeId: nurse.id })).code, 'IS_CONCERNED');
  const other = await newStaff(admin, 'NURSE');
  await must(admin.post(`${AT}/${id}/assign`, { assigneeId: other.id }));
  assert.equal((await other.me.get(AT)).mine, 1);
  assert.equal((await must(other.me.get(`${AT}/${id}`))).incident.canManage, false);
  await must(other.me.post(`${AT}/${id}/findings`, { text: 'No warning sign was put up' }));

  const task = { title: 'Buy two warning signs', role: 'STAFF', requestKey: key() };
  for (let i = 0; i < 2; i++) await must(admin.post(`${AT}/${id}/tasks`, task));
  const { rows: tasks } = await must(cleaner.me.get('/hospital/tasks?list=ROLE'));
  assert.deepEqual(tasks.map((item) => [item.title, item.patient]), [['Buy two warning signs', null]]);

  assert.equal((await admin.post(`${AT}/${id}/close`, {})).status, 400);
  const { incident } = await must(admin.post(`${AT}/${id}/close`, { text: 'A sign goes up before mopping' }));
  assert.deepEqual(incident.entries.map((entry) => entry.kind), ['CLOSED', 'TASK', 'FINDING', 'ASSIGNED']);
  assert.equal((await admin.post(`${AT}/${id}/findings`, { text: 'x' })).code, 'CLOSED');
  const { rows: [mine] } = await must(cleaner.me.get(`${AT}/mine`));
  assert.deepEqual([mine.status, mine.outcome, mine.entries], ['CLOSED', 'A sign goes up before mopping', undefined]);
  assert.ok((await cleaner.me.get('/hospital/notifications')).rows.some((notice) => notice.page === 'INCIDENTS'));
  await must(admin.post(`${AT}/${id}/reopen`, { text: 'It happened again' }));
  assert.equal((await must(cleaner.me.get(`${AT}/mine`))).rows[0].outcome, null);

  await assert.rejects(prisma.incidentEntry.deleteMany({ where: { incidentId: id } }), /cannot be changed/);
  await assert.rejects(prisma.incident.update({ where: { id }, data: { text: 'Nothing happened' } }), /cannot be changed/);
});

test('a report without a name names nobody: not in the answer, the lists, the notices, the audit log or the database', async () => {
  const { admin, hospitalId } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE', 'Quiet Nurse');
  const before = await prisma.auditEntry.count({ where: { userId: nurse.id } });
  const body = report({ text: 'The doctor shouted at us' });
  const answer = await must(nurse.me.post(`${AT}/unnamed`, body));
  assert.deepEqual(Object.keys(answer).sort(), ['message', 'status', 'success']);

  const { rows: [row] } = await must(admin.get(AT));
  const { incident } = await must(admin.get(`${AT}/${row.id}`));
  assert.deepEqual([row.reportedBy, incident.reportedBy], [null, null]);
  assert.ok(!JSON.stringify([row, incident, (await admin.get('/hospital/notifications')).rows]).includes('Quiet Nurse'));
  assert.equal(await prisma.auditEntry.count({ where: { userId: nurse.id } }), before);
  assert.ok(!JSON.stringify((await admin.get('/hospital/audit?pageSize=100')).rows).includes('unnamed'));
  assert.equal((await must(nurse.me.get(`${AT}/mine`))).rows.length, 0);

  // Nowhere in the database is the person tied to it
  const tables = await prisma.$queryRaw`SELECT c.table_name AS name FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.column_name = 'user_id'`;
  for (const { name } of tables.filter((table) => table.name !== 'sessions')) {
    const found = await prisma.$queryRawUnsafe(`SELECT 1 FROM "${name}" t WHERE t::text ILIKE '%shouted%' OR t::text ILIKE '%unnamed%' OR t::text LIKE '%${body.requestKey}%'`);
    assert.equal(found.length, 0, name);
  }
  const kept = await prisma.incident.findFirst({ where: { hospitalId } });
  assert.deepEqual([kept.reportedById, kept.staffId, kept.assigneeId], [null, null, null]);

  // An admin who reports without a name is told of it like the other admins: a missing notice would show who it was
  await must(admin.post(`${AT}/unnamed`, report()));
  assert.equal((await admin.get('/hospital/notifications')).rows.filter((notice) => notice.page === 'INCIDENT').length, 2);
  // Closing it tells nobody, and does not fail for want of a reporter
  await must(admin.post(`${AT}/${row.id}/close`, { text: 'Spoken to' }));
});

test('complaints and praise: the desk takes them, the admin answers and closes', async () => {
  const { admin } = await newHospital();
  const desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  const colleague = (await newStaff(admin, 'RECEPTIONIST')).me;
  const nurse = (await newStaff(admin, 'NURSE')).me;
  assert.equal((await nurse.get(COMPLAINTS)).status, 403);
  const said = { isPraise: false, about: 'WAITING', text: 'Waited three hours', fromName: 'Maya', phone: '9841000009', requestKey: key() };
  const { complaint } = await must(desk.post(COMPLAINTS, said));
  assert.equal((await must(desk.post(COMPLAINTS, said))).complaint.id, complaint.id, 'sent twice, written once');
  assert.deepEqual([complaint.daysOpen, complaint.canAnswer, complaint.complaintNo], [0, false, 1]);
  const at = `${COMPLAINTS}/${complaint.id}`;
  assert.equal((await colleague.get(at)).status, 404, 'only whoever took it, and the admin');
  assert.equal((await desk.post(`${at}/entries`, { kind: 'ANSWER', text: 'x' })).status, 403);

  assert.equal((await admin.post(`${at}/entries`, { kind: 'CLOSED', text: 'Done' })).code, 'NO_ANSWER');
  await must(admin.post(`${at}/entries`, { kind: 'NOTE', text: 'The doctor was in theatre' }));
  await must(admin.post(`${at}/entries`, { kind: 'ANSWER', text: 'We are sorry, a second doctor comes on Sundays' }));
  await must(admin.post(`${at}/entries`, { kind: 'CLOSED', text: 'She is content' }));
  assert.deepEqual((await must(desk.get(at))).complaint.entries.map((entry) => entry.kind), ['CLOSED', 'ANSWER'], 'the notes are the admin’s own');
  assert.equal((await admin.post(`${at}/entries`, { kind: 'NOTE', text: 'x' })).code, 'CLOSED');
  const { complaint: open } = await must(admin.post(`${at}/entries`, { kind: 'REOPENED', text: 'She came back' }));
  assert.equal(open.closedAt, null);

  const praise = await must(desk.post(COMPLAINTS, { isPraise: true, about: 'STAFF', text: 'Kind nurses', requestKey: key() }));
  assert.equal(praise.complaint.daysOpen, null);
  assert.equal((await admin.post(`${COMPLAINTS}/${praise.complaint.id}/entries`, { kind: 'ANSWER', text: 'x' })).code, 'IS_PRAISE');
  assert.deepEqual((await must(admin.get(COMPLAINTS))).counts, { OPEN: 1, CLOSED: 0, PRAISE: 1 });

  await must(nurse.post(AT, report({ kind: 'VIOLENCE', happenedAt: new Date().toISOString() })));
  const figures = await must(admin.get(`${AT}/figures`));
  assert.deepEqual([figures.months.length, figures.months.at(-1)], [12, localDay().slice(0, 7)]);
  assert.equal(figures.incidents.find((row) => row.kind === 'VIOLENCE').counts.at(-1), 1);
  assert.equal(figures.complaints.find((row) => row.kind === 'WAITING').total, 1);
  assert.equal(figures.praise.find((row) => row.kind === 'STAFF').total, 1);
  await assert.rejects(prisma.complaint.deleteMany({ where: { id: complaint.id } }), /cannot be changed/);
});

test('a report without a name can be sent from home, and only its day is kept', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  await must(nurse.me.post('/hospital/hr/me/clock', { isHere: false }));
  assert.equal((await nurse.me.post(AT, report())).code, 'NOT_HERE');
  await must(nurse.me.post(`${AT}/unnamed`, report()));
  const midnight = new Date(`${localDay()}T00:00:00+05:45`).toISOString();
  const { rows: [row] } = await must(admin.get(AT));
  assert.equal(row.createdAt, midnight);
  const { rows } = await must(admin.get('/hospital/notifications'));
  assert.equal(rows.find((notice) => notice.page === 'INCIDENT').createdAt, midnight);
});

test('sent again in another way or with other words, a report is not said to be saved', async () => {
  const { admin } = await newHospital();
  const nurse = (await newStaff(admin, 'NURSE')).me;
  const body = report();
  await must(nurse.post(AT, body));
  const answer = await nurse.post(`${AT}/unnamed`, body);
  assert.deepEqual([answer.status, answer.code], [409, 'ALREADY_SENT']);
  assert.match(answer.message, /with your name/);
  assert.equal((await nurse.post(AT, { ...body, harm: 'SERIOUS_HARM' })).code, 'ALREADY_SENT');
  const { id: staffId } = await newStaff(admin, 'STAFF');
  assert.equal((await nurse.post(AT, { ...body, staffId })).code, 'ALREADY_SENT', 'whom it is about decides who follows it up');
  const complaint = { isPraise: false, about: 'OTHER', text: 'Loud', requestKey: key() };
  for (let i = 0; i < 2; i++) await must(admin.post(COMPLAINTS, complaint));
  assert.equal((await admin.post(COMPLAINTS, { ...complaint, staffId })).code, 'ALREADY_SENT');
  for (let i = 0; i < 3; i++) await must(nurse.post(AT, body));
  await must(nurse.post(AT, report()));
  assert.deepEqual((await must(admin.get(AT))).rows.map((row) => row.incidentNo), [1, 2], 'no number is skipped');
});

test('an admin does not follow up what is about themselves, unless there is nobody else', async () => {
  const { admin } = await newHospital();
  const nurse = (await newStaff(admin, 'NURSE')).me;
  const desk = (await newStaff(admin, 'RECEPTIONIST')).me;
  const second = await newStaff(admin, 'ADMIN');
  await must(nurse.post(AT, report({ staffId: second.id })));
  const { rows: [{ id }] } = await must(admin.get(AT));
  const told = async (person) => (await person.get('/hospital/notifications')).rows.filter((notice) => ['INCIDENT', 'COMPLAINT'].includes(notice.page)).length;
  assert.deepEqual([await told(admin), await told(second.me)], [1, 0]);
  for (const [step, body] of [['findings', { text: 'x' }], ['close', { text: 'x' }], ['tasks', { title: 'x', role: 'STAFF', requestKey: key() }]]) {
    assert.equal((await second.me.post(`${AT}/${id}/${step}`, body)).code, 'IS_CONCERNED', step);
  }
  const { complaint } = await must(desk.post(COMPLAINTS, { isPraise: false, about: 'STAFF', text: 'Rude', staffId: second.id, requestKey: key() }));
  const at = `${COMPLAINTS}/${complaint.id}/entries`;
  assert.equal((await second.me.post(at, { kind: 'ANSWER', text: 'x' })).code, 'IS_CONCERNED');
  assert.equal((await must(admin.post(at, { kind: 'ANSWER', text: 'x' }))).message, 'Complaint answered');
  await prisma.user.update({ where: { id: second.id }, data: { isActive: false } });
  const { readers: [only] } = await must(admin.get(`${AT}/options`));
  await must(nurse.post(AT, report({ staffId: only.id })));
  const { rows } = await must(admin.get(AT));
  await must(admin.post(`${AT}/${rows.at(-1).id}/findings`, { text: 'Spoken about with the owner' }));
});

test('a task given while the incident is being closed leaves it open', async () => {
  const { admin } = await newHospital();
  const second = (await newStaff(admin, 'ADMIN')).me;
  for (let round = 0; round < 5; round++) {
    await must(admin.post(AT, report()));
    const { rows } = await must(second.get(AT));
    const { id } = rows.at(-1);
    await Promise.all([second.post(`${AT}/${id}/tasks`, { title: 'Dry the floor', role: 'STAFF', requestKey: key() }), admin.post(`${AT}/${id}/close`, { text: 'Done' })]);
    const { incident } = await must(admin.get(`${AT}/${id}`));
    if (incident.entries[0].kind === 'TASK') assert.equal(incident.status, 'LOOKING');
    else await must(admin.post(`${AT}/${id}/reopen`, { text: 'x' }));
  }
});
