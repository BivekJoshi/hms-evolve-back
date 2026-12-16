import './env.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import prisma from '../src/lib/prisma.js';
import { deviceName } from '../src/utils/deviceName.js';
import { seal, unseal } from '../src/utils/secretBox.js';
import { codeAt, newSecret, stepOfCode } from '../src/utils/totp.js';
import { browser, newHospital, newStaff, PASSWORD, startApp, stopApp } from './helpers.js';

before(startApp);
after(stopApp);

const now = () => Math.floor(Date.now() / 30000);
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

/** Turn it on for someone. `code()` gives a code that was not used yet: the server takes each half minute once. */
async function turnOn(me) {
  const { status, secret, address } = await me.post('/auth/two-step', { password: PASSWORD });
  assert.equal(status, 200);
  let step = now() - 1;
  const code = () => codeAt(secret, step++);
  const on = await me.post('/auth/two-step/confirm', { code: code() });
  assert.equal(on.status, 200);
  return { secret, address, codes: on.codes, code };
}

const enterPassword = async (email, who = browser()) => ({ who, ...(await who.post('/auth/login', { email, password: PASSWORD })) });

test('codes are the ones every authenticator app shows (RFC 6238)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']]) {
    assert.equal(codeAt(secret, Math.floor(seconds / 30)), code);
    assert.equal(stepOfCode(secret, code, seconds * 1000), Math.floor(seconds / 30));
    assert.notEqual(stepOfCode(secret, code, (seconds + 30) * 1000), null);
    assert.equal(stepOfCode(secret, code, (seconds + 90) * 1000), null);
  }
  assert.match(newSecret(), /^[A-Z2-7]{32}$/);
});

test('a kept secret can be read back, and not once anything in it was changed', () => {
  const box = seal('some secret');
  assert.ok(!box.includes('some'));
  assert.notEqual(seal('some secret'), box);
  assert.equal(unseal(box), 'some secret');
  assert.equal(unseal(box.replace(/.$/, (last) => (last === 'A' ? 'Q' : 'A'))), null);
  assert.equal(unseal('nonsense'), null);
});

test('with two-step sign-in the password alone signs nobody in', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  assert.equal((await nurse.me.post('/auth/two-step', { password: 'wrong-password' })).code, 'WRONG_PASSWORD');
  assert.equal((await nurse.me.post('/auth/two-step/confirm', { code: '123456' })).status, 400); // not started

  const { secret, address, codes, code } = await turnOn(nurse.me);
  assert.ok(address.startsWith('otpauth://totp/') && address.includes(secret) && address.includes(encodeURIComponent(nurse.email)));
  assert.equal(new Set(codes).size, 10);
  const row = await prisma.user.findUnique({ where: { id: nurse.id } });
  assert.ok(!row.twoStepSecret.includes(secret));
  assert.equal((await nurse.me.get('/auth/check-auth')).user.twoStepOn, true);

  const first = await enterPassword(nurse.email);
  assert.equal(first.status, 200);
  assert.ok(first.ticket);
  assert.equal(first.user, undefined);
  assert.equal(first.who.cookie, '');
  // The ticket is not a session.
  first.who.cookie = `hms_token=${first.ticket}`;
  assert.equal((await first.who.get('/auth/check-auth')).status, 401);

  const right = code();
  assert.equal((await first.who.post('/auth/login/code', { ticket: first.ticket, code: codeAt(newSecret(), now()) })).code, 'WRONG_CODE');
  assert.equal((await first.who.post('/auth/login/code', { ticket: 'nonsense', code: right })).code, 'SIGN_IN_AGAIN');
  const signedIn = await first.who.post('/auth/login/code', { ticket: first.ticket, code: `${right.slice(0, 3)} ${right.slice(3)}` });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.user.email, nurse.email);
  assert.equal((await first.who.get('/auth/check-auth')).status, 200);

  // Someone who saw the code can't use it as well.
  const thief = await enterPassword(nurse.email);
  assert.equal((await thief.who.post('/auth/login/code', { ticket: thief.ticket, code: right })).code, 'WRONG_CODE');

  const { rows } = await admin.get('/hospital/audit?kind=SIGN_IN_FAILED');
  assert.ok(rows.some((entry) => entry.text === 'Right password, wrong code' && entry.user.id === nurse.id));
});

test('two requests at once with one code: one gets in', async () => {
  const { admin } = await newHospital();
  const { email, me } = await newStaff(admin, 'NURSE');
  const { code, codes } = await turnOn(me);
  for (const typed of [code(), codes[0]]) {
    const { ticket } = await enterPassword(email);
    const both = await Promise.all([1, 2].map(() => browser().post('/auth/login/code', { ticket, code: typed })));
    assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 400]);
  }
});

test('a recovery code works once, and new ones replace the old', async () => {
  const { admin } = await newHospital();
  const { email, me } = await newStaff(admin, 'NURSE');
  const { codes, code } = await turnOn(me);
  const use = async (typed) => {
    const { who, ticket } = await enterPassword(email);
    return (await who.post('/auth/login/code', { ticket, code: typed })).status;
  };
  assert.equal(await use(codes[0].toLowerCase().replace('-', ' ')), 200);
  assert.equal(await use(codes[0]), 400);
  assert.equal((await me.get('/auth/security')).codesLeft, 9);

  assert.equal((await me.post('/auth/two-step/codes', { password: 'wrong-password', code: codes[1] })).code, 'WRONG_PASSWORD');
  const renewed = await me.post('/auth/two-step/codes', { password: PASSWORD, code: code() });
  assert.equal(renewed.codes.length, 10);
  assert.equal(await use(codes[2]), 400);
  assert.equal(await use(renewed.codes[0]), 200);
});

test('turning it on signs other devices out; turning it off needs password and code', async () => {
  const { admin } = await newHospital();
  const { email, me } = await newStaff(admin, 'NURSE');
  const { who: other } = await enterPassword(email);
  const { code } = await turnOn(me);
  assert.equal((await other.get('/auth/check-auth')).status, 401);
  assert.equal((await me.post('/auth/two-step', { password: PASSWORD })).status, 409);

  assert.equal((await me.post('/auth/two-step/off', { password: PASSWORD })).code, 'WRONG_CODE');
  assert.equal((await me.post('/auth/two-step/off', { code: code() })).status, 400);
  assert.equal((await me.post('/auth/two-step/off', { password: PASSWORD, code: code() })).status, 200);
  assert.ok((await enterPassword(email)).user);
  assert.equal((await me.get('/auth/security')).codesLeft, 0);
  assert.equal((await me.post('/auth/two-step/off', { password: PASSWORD, code: '123456' })).status, 409);
});

test('a changed password or a switched-off account ends a sign-in that is half done', async () => {
  const { admin } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  const { codes } = await turnOn(nurse.me);
  const changed = await enterPassword(nurse.email);
  await nurse.me.post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another-horse-2' });
  assert.equal((await changed.who.post('/auth/login/code', { ticket: changed.ticket, code: codes[0] })).code, 'SIGN_IN_AGAIN');

  const { ticket } = await browser().post('/auth/login', { email: nurse.email, password: 'another-horse-2' });
  await admin.patch(`/hospital/staff/${nurse.id}`, { isActive: false });
  assert.equal((await browser().post('/auth/login/code', { ticket, code: codes[0] })).code, 'ACCOUNT_DISABLED');
});

test('ten wrong codes stop the guessing for that account only', async () => {
  const { admin } = await newHospital();
  const victim = await newStaff(admin, 'NURSE');
  const colleague = await newStaff(admin, 'NURSE');
  const { codes } = await turnOn(victim.me);
  const others = await turnOn(colleague.me);
  for (let i = 0; i < 10; i++) {
    const { ticket } = await enterPassword(victim.email); // a new ticket gives no new guesses
    assert.equal((await browser().post('/auth/login/code', { ticket, code: 'WRONG-WRONG' })).code, 'WRONG_CODE');
  }
  const { ticket } = await enterPassword(victim.email);
  assert.equal((await browser().post('/auth/login/code', { ticket, code: codes[0] })).code, 'TOO_MANY_ATTEMPTS');
  const next = await enterPassword(colleague.email);
  assert.equal((await browser().post('/auth/login/code', { ticket: next.ticket, code: others.codes[0] })).status, 200);
});

test('an admin helps someone who lost their phone, but not themselves', async () => {
  const { admin, adminId } = await newHospital();
  const nurse = await newStaff(admin, 'NURSE');
  const path = `/hospital/staff/${nurse.id}`;
  assert.equal((await admin.delete(`${path}/two-step`)).status, 409);
  await turnOn(nurse.me);

  const { access } = await admin.get(`${path}/access`);
  assert.equal(access.twoStepOn, true);
  assert.equal(access.sessions.length, 1);
  assert.ok(!('isActive' in access));
  assert.equal((await nurse.me.get(`${path}/access`)).status, 403);

  assert.equal((await admin.delete(`${path}/two-step`)).status, 200);
  assert.ok((await enterPassword(nurse.email)).user);
  assert.equal((await admin.delete(`${path}/sessions`)).status, 200);
  assert.equal((await nurse.me.get('/auth/check-auth')).status, 401);
  for (const own of ['two-step', 'sessions']) assert.equal((await admin.delete(`/hospital/staff/${adminId}/${own}`)).status, 400);

  const { rows } = await admin.get('/hospital/audit?kind=CHANGED');
  for (const text of ['is signed out everywhere', 'now signs in with a password only', 'Turned on two-step sign-in']) {
    assert.ok(rows.some((entry) => entry.text.includes(text)), text);
  }
});

test('the only admin can be helped on the server', async () => {
  const { admin, adminId } = await newHospital();
  await turnOn(admin);
  const { email } = await prisma.user.findUnique({ where: { id: adminId } });
  const said = execFileSync('node', ['scripts/turnOffTwoStep.js', email.toUpperCase()], { encoding: 'utf8' });
  assert.ok(said.includes('now signs in with a password only'));
  assert.ok((await enterPassword(email)).user);
});

test('the account page lists the devices, and signs one or all others out', async () => {
  const { admin } = await newHospital();
  const { me, email } = await newStaff(admin, 'NURSE');
  const phone = browser();
  const ward = browser();
  await phone.post('/auth/login', { email, password: PASSWORD }, { 'User-Agent': IPHONE });
  await ward.post('/auth/login', { email, password: PASSWORD }, { 'User-Agent': WINDOWS });

  const { sessions } = await me.get('/auth/security');
  assert.equal(sessions.length, 3);
  assert.equal(sessions[0].isThis, true);
  const byName = Object.fromEntries(sessions.map((session) => [session.device, session]));
  assert.equal(byName['Chrome on Windows'].ip, '127.0.0.1');

  // Not your own, not another person's, not anything else.
  const stranger = await newStaff(admin, 'NURSE');
  assert.equal((await stranger.me.delete(`/auth/sessions/${byName['Safari on iPhone'].id}`)).status, 404);
  assert.equal((await me.delete('/auth/sessions/1')).status, 404);
  assert.equal((await me.delete(`/auth/sessions/${sessions[0].id}`)).status, 400);

  assert.equal((await me.delete(`/auth/sessions/${byName['Safari on iPhone'].id}`)).status, 200);
  assert.equal((await phone.get('/auth/check-auth')).status, 401);
  assert.equal((await ward.get('/auth/check-auth')).status, 200);
  assert.equal((await me.delete('/auth/sessions')).status, 200);
  assert.equal((await ward.get('/auth/check-auth')).status, 401);
  assert.equal((await me.get('/auth/check-auth')).status, 200);
});

test('a device that is used again says so, every few minutes', async () => {
  const { admin } = await newHospital();
  const { me, id } = await newStaff(admin, 'NURSE');
  const ages = async (minutes) => {
    const lastSeenAt = new Date(Date.now() - minutes * 60 * 1000);
    await prisma.session.updateMany({ where: { userId: id }, data: { lastSeenAt } });
    await me.get('/auth/check-auth');
    const after = await prisma.session.findFirst({ where: { userId: id } });
    return Math.round((Date.now() - after.lastSeenAt) / 60000);
  };
  assert.equal(await ages(3), 3);
  assert.equal(await ages(30), 0);
});

test('devices have names people know', () => {
  assert.equal(deviceName(WINDOWS), 'Chrome on Windows');
  assert.equal(deviceName(WINDOWS.replace('Safari/537.36', 'Safari/537.36 Edg/140.0.0.0')), 'Edge on Windows');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 15; SM-A556E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36'), 'Chrome on Android');
  assert.equal(deviceName('Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0'), 'Firefox on Linux');
  assert.equal(deviceName('curl/8.5.0'), 'Unknown device');
  assert.equal(deviceName(null), 'Unknown device');
});
