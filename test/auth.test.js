import './env.js';
import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { errorHandler } from '../src/middleware/errorMiddleware.js';
import prisma from '../src/lib/prisma.js';
import { browser, newAdmin, newHospital, newStaff, newSuperAdmin, PASSWORD, startApp, stopApp } from './helpers.js';

const mails = [];

before(async () => {
  mock.method(console, 'log', (text) => mails.push(String(text)));
  await startApp();
});
after(stopApp);

/** The token from the newest reset email sent to this address. The email is sent after the answer, so wait for it. */
async function resetTokenFor(email) {
  for (let i = 0; i < 50; i++) {
    const mail = mails.findLast((text) => text.includes(`to ${email}`) && text.includes('/reset-password#'));
    if (mail) return mail.match(/reset-password#(\S+)/)[1];
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

test('signup signs the admin in, with permissions and never a password', async () => {
  const { me, email, signup } = await newAdmin();
  assert.equal(signup.status, 201);
  assert.equal(signup.hospital.status, 'PENDING_KYB');
  assert.ok(signup.permissions.includes('kyb:manage'));
  assert.ok(!signup.permissions.includes('plan:manage'));
  assert.ok(!JSON.stringify(signup).includes('"password"'));

  const session = await me.get('/auth/check-auth');
  assert.equal(session.status, 200);
  assert.equal(session.user.email, email);
  assert.deepEqual(session.permissions, signup.permissions);
});

test('signup refuses bad input and a taken email', async () => {
  const { email } = await newAdmin();
  const valid = { hospitalName: 'X', name: 'Y', email, password: PASSWORD };
  assert.equal((await browser().post('/auth/signup', { ...valid, email: email.toUpperCase() })).status, 409);
  for (const notOne of ['nope', 'a,b@hospital.test', 'x;someone@else.test', 'asha(home)@hospital.test']) {
    assert.equal((await browser().post('/auth/signup', { ...valid, email: notOne })).status, 400, `${notOne}: the mail would go elsewhere`);
  }
  assert.equal((await browser().post('/auth/signup', { ...valid, password: 'short' })).status, 400);
  assert.equal((await browser().post('/auth/signup', { ...valid, name: { a: 1 } })).status, 400);
});

test('login ignores email case; a wrong password and an unknown email get the same answer', async () => {
  const { email } = await newAdmin();
  assert.equal((await browser().post('/auth/login', { email: ` ${email.toUpperCase()} `, password: PASSWORD })).status, 200);

  const wrong = await browser().post('/auth/login', { email, password: 'wrong-password' });
  const unknown = await browser().post('/auth/login', { email: 'nobody@hospital.test', password: 'wrong-password' });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong, unknown);
});

test('logout ends the session on the server: a copied cookie stops working', async () => {
  const { me } = await newAdmin();
  const copied = me.cookie;
  assert.equal((await me.post('/auth/logout')).status, 200);

  const thief = browser();
  thief.cookie = copied;
  const answer = await thief.get('/auth/check-auth');
  assert.equal(answer.status, 401);
  assert.equal(answer.code, 'SESSION_ENDED');
  assert.equal((await browser().get('/auth/check-auth')).code, 'AUTH_REQUIRED');
});

test('an expired session and a deactivated account are both turned away', async () => {
  const expired = await newAdmin();
  await prisma.session.updateMany({ where: { user: { email: expired.email } }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await expired.me.get('/auth/check-auth')).code, 'SESSION_ENDED');

  const disabled = await newAdmin();
  await prisma.user.update({ where: { email: disabled.email }, data: { isActive: false } });
  const answer = await disabled.me.get('/auth/check-auth');
  assert.equal(answer.status, 401);
  assert.equal(answer.code, 'ACCOUNT_DISABLED');
  assert.equal((await browser().post('/auth/login', { email: disabled.email, password: PASSWORD })).status, 403);
});

test('changing the password ends other sign-ins and keeps this one', async () => {
  const { me, email } = await newAdmin();
  const other = browser();
  await other.post('/auth/login', { email, password: PASSWORD });

  const body = { currentPassword: PASSWORD, newPassword: 'new-password-2' };
  assert.equal((await me.post('/auth/change-password', { ...body, currentPassword: 'wrong' })).code, 'WRONG_PASSWORD');
  assert.equal((await me.post('/auth/change-password', { ...body, newPassword: 'short' })).status, 400);
  assert.equal((await me.post('/auth/change-password', { ...body, newPassword: PASSWORD })).status, 400);
  assert.equal((await me.post('/auth/change-password', body)).status, 200);

  assert.equal((await me.get('/auth/check-auth')).status, 200);
  assert.equal((await other.get('/auth/check-auth')).status, 401);
  assert.equal((await browser().post('/auth/login', { email, password: PASSWORD })).status, 401);
  assert.equal((await browser().post('/auth/login', { email, password: 'new-password-2' })).status, 200);
});

test('a reset link works once, replaces the last one and ends every sign-in', async () => {
  const { me, email } = await newAdmin();
  await browser().post('/auth/forgot-password', { email });
  const first = await resetTokenFor(email);
  mails.length = 0;
  await browser().post('/auth/forgot-password', { email });
  const second = await resetTokenFor(email);
  assert.notEqual(first, second);

  const password = 'after-reset-3';
  assert.equal((await browser().post('/auth/reset-password', { token: first, password })).code, 'RESET_LINK_INVALID');
  assert.equal((await browser().post('/auth/reset-password', { token: second, password: 'short' })).status, 400);
  // Two uses at the same moment: exactly one wins.
  const both = await Promise.all([1, 2].map(() => browser().post('/auth/reset-password', { token: second, password })));
  assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 400]);

  assert.equal((await me.get('/auth/check-auth')).status, 401);
  assert.equal((await browser().post('/auth/login', { email, password })).status, 200);
});

test('an expired reset link is refused, and the token is stored only as a hash', async () => {
  const { email } = await newAdmin();
  await browser().post('/auth/forgot-password', { email });
  const token = await resetTokenFor(email);
  const row = await prisma.passwordResetToken.findFirst({ where: { user: { email } } });
  assert.notEqual(row.tokenHash, token);
  await prisma.passwordResetToken.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await browser().post('/auth/reset-password', { token, password: PASSWORD })).code, 'RESET_LINK_INVALID');
});

test('a password the admin sets ends a reset link that was sent before', async () => {
  const { admin } = await newHospital();
  const { id, email } = await newStaff(admin, 'NURSE');
  await browser().post('/auth/forgot-password', { email });
  const token = await resetTokenFor(email);
  assert.equal((await admin.patch(`/hospital/staff/${id}`, { password: 'set-by-admin-1' })).status, 200);
  assert.equal((await browser().post('/auth/reset-password', { token, password: 'from-old-link-1' })).code, 'RESET_LINK_INVALID');
  assert.equal((await browser().post('/auth/login', { email, password: 'set-by-admin-1' })).status, 200);
});

test('two admins switching each other off leave one', async () => {
  const { admin, hospitalId, adminId } = await newHospital();
  const other = await newStaff(admin, 'ADMIN');
  const answers = await Promise.all([admin.patch(`/hospital/staff/${other.id}`, { isActive: false }), other.me.patch(`/hospital/staff/${adminId}`, { isActive: false })]);
  assert.equal(answers.filter((answer) => answer.status === 200).length, 1);
  assert.equal(await prisma.user.count({ where: { hospitalId, role: 'ADMIN', isActive: true } }), 1);
});

test('forgot password answers the same for an address with no account', async () => {
  const { email } = await newAdmin();
  const known = await browser().post('/auth/forgot-password', { email });
  const unknown = await browser().post('/auth/forgot-password', { email: 'ghost@hospital.test' });
  assert.equal(known.status, 200);
  assert.deepEqual(known, unknown);
});

test('profile: name and phone can change; role, email and hospital cannot', async () => {
  const { me, email } = await newAdmin();
  const answer = await me.patch('/auth/me', { name: ' Sita ', phone: '9800000000', role: 'SUPER_ADMIN', email: 'x@y.zz', hospitalId: 1 });
  assert.equal(answer.user.name, 'Sita');
  assert.equal(answer.user.phone, '9800000000');
  assert.equal(answer.user.role, 'ADMIN');
  assert.equal(answer.user.email, email);
  assert.equal((await me.patch('/auth/me', { name: '' })).status, 400);
});

test('each role reaches only its own area', async () => {
  const { me, email } = await newAdmin();
  assert.equal((await me.get('/hospital/kyb')).status, 200);
  assert.equal((await me.get('/hospital/overview')).code, 'KYB_REQUIRED');
  assert.equal((await me.get('/platform/kyb')).code, 'NOT_ALLOWED');
  assert.equal((await me.get('/platform/plans')).status, 403);

  // The role is read on every request, so this applies to the open session.
  await prisma.user.update({ where: { email }, data: { role: 'DOCTOR' } });
  assert.equal((await me.get('/hospital/kyb')).code, 'NOT_ALLOWED');
  assert.ok(!(await me.get('/auth/check-auth')).permissions.includes('kyb:manage'));

  const platform = await newSuperAdmin();
  assert.equal((await platform.get('/platform/kyb')).status, 200);
  assert.equal((await platform.get('/platform/plans')).status, 200);
  assert.equal((await platform.get('/hospital/kyb')).status, 403);
  assert.equal((await browser().get('/platform/kyb')).status, 401);
});

test('a change sent from another website is refused', async () => {
  const { me } = await newAdmin();
  const answer = await me.post('/hospital/kyb/submit', undefined, { Origin: 'https://evil.example' });
  assert.equal(answer.status, 403);
  assert.equal(answer.code, 'ORIGIN_NOT_ALLOWED');
  assert.equal((await me.get('/auth/check-auth')).status, 200);
});

test('ten wrong passwords lock one account for that address, not a colleague on the same network', async () => {
  const victim = await newAdmin();
  const colleague = await newAdmin();
  for (let i = 0; i < 10; i++) await browser().post('/auth/login', { email: victim.email, password: 'wrong-password' });
  assert.equal((await browser().post('/auth/login', { email: victim.email, password: PASSWORD })).code, 'TOO_MANY_ATTEMPTS');
  for (let i = 0; i < 12; i++) {
    assert.equal((await browser().post('/auth/login', { email: colleague.email, password: PASSWORD })).status, 200);
  }
});

test('unexpected errors are logged, and their details never reach the client', () => {
  const log = mock.method(console, 'error', () => {});
  const answerTo = (err) => {
    const sent = {};
    const res = { status: (code) => ((sent.status = code), res), json: (body) => Object.assign(sent, body) };
    errorHandler(err, {}, res, () => {});
    return sent;
  };
  const missingFile = Object.assign(new Error("ENOENT: stat '/srv/app/uploads/kyb/1/x.pdf'"), { status: 404, expose: false });
  assert.equal(answerTo(missingFile).message, 'Not found');
  assert.equal(answerTo(new Error('secret detail')).message, 'Internal Server Error');
  assert.equal(log.mock.callCount(), 2);
  log.mock.restore();
});
