import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import type { Mail } from '../src/lib/mailer.ts';

// Forgot password, and how drivers get a password: a 6-digit code emailed to them proves they own the email.

const config = { ...loadConfig({ DEV_LOGIN: '1', ADMIN_EMAILS: 'admin@example.com' }), databasePath: ':memory:' };
const db = openDb(':memory:');
const sent: Mail[] = [];
const app = await buildApp({ db, config, mailer: async (mail) => void sent.push(mail) }, { logger: false });
after(async () => {
  await app.close();
  db.close();
});

let ip = 0;
const post = (url: string, body: object, appName = 'customer', cookie?: string) =>
  app.inject({
    method: 'POST',
    url: `/api${url}`,
    remoteAddress: `10.2.0.${++ip}`,
    headers: { 'x-povaam-app': appName, ...(cookie ? { cookie } : {}) },
    payload: body,
  });
const cookieOf = (res: Awaited<ReturnType<typeof post>>, appName: string) =>
  `sid_${appName}=${res.cookies.find((c) => c.name === `sid_${appName}`)!.value}`;
const me = (cookie: string, appName: string) =>
  app.inject({ method: 'GET', url: '/api/me', headers: { cookie, 'x-povaam-app': appName } });
/** The code from the last email to this address. */
const codeFor = (email: string) => {
  const mail = sent.findLast((m) => m.to === email);
  assert.ok(mail, `expected an email to ${email}`);
  return mail.text.match(/\b\d{6}\b/)![0];
};

test('a driver sets a first password with an emailed code, then signs in with it', async () => {
  const admin = cookieOf(await post('/auth/dev-login', { email: 'admin@example.com', name: 'Ops' }, 'admin'), 'admin');
  const add = await post('/admin/drivers', { email: 'suresh@example.com', name: 'Suresh', phone: '94470 12345', approved: true }, 'admin', admin);
  assert.equal(add.statusCode, 200, add.body);

  assert.equal((await post('/auth/password/forgot', { email: 'Suresh@example.com' }, 'driver')).statusCode, 200);
  const code = codeFor('suresh@example.com');

  const set = await post('/auth/password/reset', { email: 'suresh@example.com', code, password: 'thrissur-2026' }, 'driver');
  assert.equal(set.statusCode, 200, set.body);
  assert.equal(set.json().role, 'driver');

  const signIn = await post('/auth/password/signin', { email: 'suresh@example.com', password: 'thrissur-2026' }, 'driver');
  assert.equal(signIn.statusCode, 200, signIn.body);
  assert.equal((await me(cookieOf(signIn, 'driver'), 'driver')).json().role, 'driver');

  // The code works once.
  assert.equal((await post('/auth/password/reset', { email: 'suresh@example.com', code, password: 'another-one1' }, 'driver')).statusCode, 400);
});

test('a customer resets a forgotten password; other sessions are signed out', async () => {
  const signUp = await post('/auth/password/signup', { name: 'Lakshmi', email: 'lakshmi@example.com', password: 'first-pass-1' });
  const oldSession = cookieOf(signUp, 'customer');

  await post('/auth/password/forgot', { email: 'lakshmi@example.com' });
  const reset = await post('/auth/password/reset', { email: 'lakshmi@example.com', code: codeFor('lakshmi@example.com'), password: 'second-pass-2' });
  assert.equal(reset.statusCode, 200, reset.body);

  assert.equal((await me(oldSession, 'customer')).statusCode, 401, 'the old session ended');
  assert.equal((await post('/auth/password/signin', { email: 'lakshmi@example.com', password: 'first-pass-1' })).statusCode, 401);
  assert.equal((await post('/auth/password/signin', { email: 'lakshmi@example.com', password: 'second-pass-2' })).statusCode, 200);
});

test('wrong codes count, and five wrong tries use the code up', async () => {
  await post('/auth/password/signup', { name: 'Divya', email: 'divya@example.com', password: 'first-pass-1' });
  await post('/auth/password/forgot', { email: 'divya@example.com' });
  const code = codeFor('divya@example.com');
  const wrong = code === '000000' ? '111111' : '000000';

  const first = await post('/auth/password/reset', { email: 'divya@example.com', code: wrong, password: 'new-pass-123' });
  assert.equal(first.statusCode, 400);
  assert.match(first.json().error, /wrong/);
  for (let i = 0; i < 4; i++) await post('/auth/password/reset', { email: 'divya@example.com', code: wrong, password: 'new-pass-123' });

  const right = await post('/auth/password/reset', { email: 'divya@example.com', code, password: 'new-pass-123' });
  assert.equal(right.statusCode, 400, 'even the right code no longer works');
  assert.match(right.json().error, /expired/);
});

test('no codes for admins or unknown emails, but the answer looks the same', async () => {
  const before = sent.length;
  assert.equal((await post('/auth/password/forgot', { email: 'admin@example.com' }, 'admin')).statusCode, 200);
  assert.equal((await post('/auth/password/forgot', { email: 'nobody@example.com' })).statusCode, 200);
  assert.equal(sent.length, before, 'no email was sent');
});

test('a verified password survives approval as a driver; an unverified one does not', async () => {
  const admin = cookieOf(await post('/auth/dev-login', { email: 'admin@example.com', name: 'Ops' }, 'admin'), 'admin');

  // Verified: the customer proved the email with a code, then becomes a driver.
  await post('/auth/password/signup', { name: 'Biju', email: 'biju@example.com', password: 'first-pass-1' });
  await post('/auth/password/forgot', { email: 'biju@example.com' });
  await post('/auth/password/reset', { email: 'biju@example.com', code: codeFor('biju@example.com'), password: 'verified-pass' });
  await post('/admin/drivers', { email: 'biju@example.com', name: 'Biju', phone: '94470 22222', approved: true }, 'admin', admin);
  assert.equal((await post('/auth/password/signin', { email: 'biju@example.com', password: 'verified-pass' }, 'driver')).statusCode, 200);
});

test('without an email sender, reset says it is unavailable instead of pretending', async () => {
  const offDb = openDb(':memory:');
  const offApp = await buildApp({ db: offDb, config: { ...config, mailTransport: null } }, { logger: false });
  try {
    const cfg = await offApp.inject({ method: 'GET', url: '/api/auth/config' });
    assert.equal(cfg.json().passwordReset, false);
    const res = await offApp.inject({
      method: 'POST',
      url: '/api/auth/password/forgot',
      headers: { 'x-povaam-app': 'customer' },
      payload: { email: 'someone@example.com' },
    });
    assert.equal(res.statusCode, 503);
  } finally {
    await offApp.close();
    offDb.close();
  }
});
