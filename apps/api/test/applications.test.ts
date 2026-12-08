import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { DriverApplication } from '@app/shared';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';

// Public "Drive with us" form through to an approved driver who can sign in.

const config = { ...loadConfig({ DEV_LOGIN: '1', ADMIN_EMAILS: 'admin@example.com' }), databasePath: ':memory:' };
const db = openDb(':memory:');
const app = await buildApp({ db, config }, { logger: false });
after(async () => {
  await app.close();
  db.close();
});

async function call<T = any>(cookie: string | null, method: string, url: string, body?: unknown, ip = '10.0.0.1') {
  const res = await app.inject({
    method: method as 'GET',
    url: `/api${url}`,
    remoteAddress: ip,
    headers: cookie ? { cookie, 'x-povaam-app': cookie.slice(4, cookie.indexOf('=')) } : {},
    ...(body === undefined ? {} : { payload: body as object }),
  });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function login(email: string, appName: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/dev-login',
    headers: { 'x-povaam-app': appName },
    payload: { email, name: email },
  });
  return `sid_${appName}=${res.cookies.find((c) => c.name === `sid_${appName}`)!.value}`;
}

const application = {
  name: 'Suresh Kumar',
  phone: '94470 12345',
  district: 'Thrissur',
  yearsDriving: 8,
  canDriveManual: true,
  canDriveAutomatic: false,
  heardFrom: 'Friend',
  consent: true,
};

test('public pricing hides the commission', async () => {
  const res = await call(null, 'GET', '/public/pricing');
  assert.equal(res.status, 200);
  assert.equal(res.body.baseFarePaise, 35_000);
  assert.equal(res.body.commissionBps, undefined);
});

test('application form validates and stores one application per phone', async () => {
  assert.equal((await call(null, 'POST', '/public/driver-applications', { ...application, consent: false })).status, 400);
  assert.equal((await call(null, 'POST', '/public/driver-applications', { ...application, district: 'Goa' })).status, 400);
  assert.equal(
    (await call(null, 'POST', '/public/driver-applications', { ...application, canDriveManual: false })).status,
    400,
    'must drive at least one transmission',
  );
  assert.equal((await call(null, 'POST', '/public/driver-applications', application)).status, 200);
  assert.equal((await call(null, 'POST', '/public/driver-applications', application)).status, 200, 'duplicate is accepted quietly');
  // Honeypot filled in: looks accepted, nothing stored.
  assert.equal(
    (await call(null, 'POST', '/public/driver-applications', { ...application, phone: '9000000009', website: 'spam.example' }, '10.0.0.2')).status,
    200,
  );

  const admin = await login('admin@example.com', 'admin');
  const list = (await call<DriverApplication[]>(admin, 'GET', '/admin/driver-applications')).body;
  assert.equal(list.length, 1);
  assert.equal(list[0]?.phone, '+919447012345');
  assert.equal(list[0]?.status, 'new');
});

test('too many applications from one connection are refused', async () => {
  const ip = '10.0.0.3';
  for (let i = 0; i < 5; i++) {
    await call(null, 'POST', '/public/driver-applications', { ...application, phone: `900000010${i}` }, ip);
  }
  assert.equal((await call(null, 'POST', '/public/driver-applications', application, ip)).status, 429);
});

test('admin approves an application and the driver can sign in', async () => {
  const admin = await login('admin@example.com', 'admin');
  const customer = await login('someone@example.com', 'customer');
  assert.equal((await call(customer, 'GET', '/admin/driver-applications')).status, 403);

  const app1 = (await call<DriverApplication[]>(admin, 'GET', '/admin/driver-applications?status=new')).body.find(
    (a) => a.phone === '+919447012345',
  )!;
  const contacted = await call<DriverApplication>(admin, 'PATCH', `/admin/driver-applications/${app1.id}`, {
    status: 'contacted',
    adminNotes: 'Licence checked in office',
  });
  assert.equal(contacted.body.status, 'contacted');

  assert.equal((await call(admin, 'POST', `/admin/driver-applications/${app1.id}/approve`, {})).status, 400, 'needs an email');
  const approved = await call<DriverApplication>(admin, 'POST', `/admin/driver-applications/${app1.id}/approve`, {
    email: 'suresh@example.com',
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.status, 'approved');
  assert.equal((await call(admin, 'POST', `/admin/driver-applications/${app1.id}/approve`, {})).status, 409);

  const driver = await login('suresh@example.com', 'driver');
  assert.equal((await call(driver, 'GET', '/me')).body.role, 'driver');
  const profile = (await call(driver, 'GET', '/driver/profile')).body;
  assert.equal(profile.approved, true);
  assert.equal(profile.canDriveAutomatic, false);
  assert.equal(profile.phone, '+919447012345');
});
