import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';

// The three apps share one address, so each must keep its own session: one browser can be
// signed in to Povaam Admin and the customer app at once, with different accounts.

const config = { ...loadConfig({ DEV_LOGIN: '1', ADMIN_EMAILS: 'admin@example.com' }), databasePath: ':memory:' };
const db = openDb(':memory:');
const app = await buildApp({ db, config }, { logger: false });
after(async () => {
  await app.close();
  db.close();
});

async function signIn(email: string, appName: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/dev-login',
    headers: { 'x-povaam-app': appName },
    payload: { email, name: email },
  });
  assert.equal(res.statusCode, 200, res.body);
  const cookie = res.cookies.find((c) => c.name === `sid_${appName}`);
  assert.ok(cookie, `expected a sid_${appName} cookie`);
  return `sid_${appName}=${cookie.value}`;
}

/** What a browser sends: every cookie it holds for the address, plus the calling app's header. */
const me = (cookies: string, appName?: string) =>
  app.inject({ method: 'GET', url: '/api/me', headers: { cookie: cookies, ...(appName ? { 'x-povaam-app': appName } : {}) } });

test('each app keeps its own sign-in in the same browser', async () => {
  const admin = await signIn('admin@example.com', 'admin');
  const customer = await signIn('priya@example.com', 'customer');
  const browser = `${admin}; ${customer}`;

  assert.equal((await me(browser, 'admin')).json().email, 'admin@example.com');
  assert.equal((await me(browser, 'customer')).json().email, 'priya@example.com');
  assert.equal((await me(browser, 'driver')).statusCode, 401, 'not signed in to the driver app');
  assert.equal((await me(browser)).statusCode, 401, 'no app header, no session');

  // Signing out of the admin app leaves the customer app signed in.
  const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: browser, 'x-povaam-app': 'admin' } });
  assert.equal(out.statusCode, 204);
  assert.equal((await me(browser, 'admin')).statusCode, 401);
  assert.equal((await me(browser, 'customer')).json().email, 'priya@example.com');
});

test('signing in needs to know which app it is for', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/auth/dev-login', payload: { email: 'x@example.com', name: 'x' } });
  assert.equal(res.statusCode, 400);
});
