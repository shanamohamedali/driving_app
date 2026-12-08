import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { hashPassword, verifyPassword } from '../src/lib/passwords.ts';

// Email and password accounts are for customers. Typing an email doesn't prove you own it,
// so a password must never become a way into an admin or driver account.

const config = { ...loadConfig({ DEV_LOGIN: '1', ADMIN_EMAILS: 'admin@example.com' }), databasePath: ':memory:' };
const db = openDb(':memory:');
const app = await buildApp({ db, config }, { logger: false });
after(async () => {
  await app.close();
  db.close();
});

let ip = 0;
/** Each call comes from its own address so the per-connection limits don't trip. */
const post = (url: string, body: object, appName = 'customer', cookie?: string) =>
  app.inject({
    method: 'POST',
    url: `/api${url}`,
    remoteAddress: `10.1.0.${++ip}`,
    headers: { 'x-povaam-app': appName, ...(cookie ? { cookie } : {}) },
    payload: body,
  });
const cookieOf = (res: Awaited<ReturnType<typeof post>>, appName = 'customer') =>
  `sid_${appName}=${res.cookies.find((c) => c.name === `sid_${appName}`)!.value}`;
const me = (cookie: string, appName = 'customer') =>
  app.inject({ method: 'GET', url: '/api/me', headers: { cookie, 'x-povaam-app': appName } });

test('hashes verify only with the right password', async () => {
  const hash = await hashPassword('correct horse');
  assert.match(hash, /^scrypt\$/);
  assert.equal(await verifyPassword('correct horse', hash), true);
  assert.equal(await verifyPassword('wrong horse', hash), false);
  assert.equal(await verifyPassword('anything', null), false);
});

test('a customer signs up, signs out and signs back in', async () => {
  const signUp = await post('/auth/password/signup', { name: 'Anu', email: ' Anu@Example.com ', password: 'kochi-2026' });
  assert.equal(signUp.statusCode, 200, signUp.body);
  assert.equal(signUp.json().role, 'customer');
  assert.equal(signUp.json().email, 'anu@example.com');

  assert.equal((await post('/auth/password/signin', { email: 'anu@example.com', password: 'nope-nope' })).statusCode, 401);
  assert.equal((await post('/auth/password/signin', { email: 'nobody@example.com', password: 'kochi-2026' })).statusCode, 401);

  const signIn = await post('/auth/password/signin', { email: 'ANU@example.com', password: 'kochi-2026' });
  assert.equal(signIn.statusCode, 200, signIn.body);
  assert.equal((await me(cookieOf(signIn))).json().email, 'anu@example.com');

  const again = await post('/auth/password/signup', { name: 'Anu', email: 'anu@example.com', password: 'another-one' });
  assert.equal(again.statusCode, 409);
});

test('weak or invalid details are refused with a clear message', async () => {
  const short = await post('/auth/password/signup', { name: 'Bina', email: 'bina@example.com', password: 'short' });
  assert.equal(short.statusCode, 400);
  assert.match(short.json().error, /at least 8 characters/);
  assert.equal((await post('/auth/password/signup', { name: 'Bina', email: 'not-an-email', password: 'long-enough' })).statusCode, 400);
});

test('nobody can claim an admin email, or create accounts from the driver or admin app', async () => {
  assert.equal((await post('/auth/password/signup', { name: 'X', email: 'admin@example.com', password: 'takeover-1' })).statusCode, 403);
  assert.equal((await post('/auth/password/signup', { name: 'X', email: 'new@example.com', password: 'long-enough' }, 'driver')).statusCode, 403);
  assert.equal((await post('/auth/password/signup', { name: 'X', email: 'new@example.com', password: 'long-enough' }, 'admin')).statusCode, 403);
});

test('an email that already signs in with Google cannot be given a password', async () => {
  await post('/auth/dev-login', { email: 'google.user@example.com', name: 'G' });
  const res = await post('/auth/password/signup', { name: 'X', email: 'google.user@example.com', password: 'takeover-1' });
  assert.equal(res.statusCode, 409);
  assert.match(res.json().error, /Google/);
});

test('making a password account a driver removes the password and its sessions', async () => {
  // Someone sets a password on an email before the real person is approved as a driver.
  const squatter = cookieOf(await post('/auth/password/signup', { name: 'Ravi?', email: 'ravi@example.com', password: 'squatting-1' }));

  const admin = cookieOf(await post('/auth/dev-login', { email: 'admin@example.com', name: 'Ops' }, 'admin'), 'admin');
  const add = await post('/admin/drivers', { email: 'ravi@example.com', name: 'Ravi', phone: '98765 43210', approved: true }, 'admin', admin);
  assert.equal(add.statusCode, 200, add.body);

  assert.equal((await me(squatter)).statusCode, 401, 'the old session is gone');
  const retry = await post('/auth/password/signin', { email: 'ravi@example.com', password: 'squatting-1' }, 'driver');
  assert.equal(retry.statusCode, 401, 'the password no longer works');
});

test('signing in with Google removes a password set on that email and ends its sessions', async () => {
  const { upsertUser } = await import('../src/auth.ts');
  const squatter = cookieOf(await post('/auth/password/signup', { name: 'Meera?', email: 'meera@example.com', password: 'squatting-2' }));

  // The real owner signs in with Google (which has verified the email).
  upsertUser(db, { email: 'meera@example.com', name: 'Meera', googleSub: 'google-123', photoUrl: null }, config.adminEmails);

  assert.equal((await me(squatter)).statusCode, 401, 'the squatter is signed out');
  assert.equal((await post('/auth/password/signin', { email: 'meera@example.com', password: 'squatting-2' })).statusCode, 401);
});
