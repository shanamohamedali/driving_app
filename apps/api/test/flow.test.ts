import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Booking, Car } from '@app/shared';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';

// End-to-end booking lifecycle against an in-memory database, signing in with dev-login.

const config = { ...loadConfig({ DEV_LOGIN: '1', ADMIN_EMAILS: 'admin@example.com' }), databasePath: ':memory:' };
const db = openDb(':memory:');
const app = await buildApp({ db, config }, { logger: false });

before(() => app.ready());
after(async () => {
  await app.close();
  db.close();
});

async function call<T = any>(cookie: string | null, method: string, url: string, body?: unknown) {
  const res = await app.inject({
    method: method as 'GET',
    url: `/api${url}`,
    headers: cookie ? { cookie, 'x-povaam-app': cookie.slice(4, cookie.indexOf('=')) } : {},
    ...(body === undefined ? {} : { payload: body as object }),
  });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

/** Signs in to one app (customer, driver or admin) and returns its session cookie, e.g. "sid_admin=…". */
async function login(email: string, name: string, appName: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/dev-login',
    headers: { 'x-povaam-app': appName },
    payload: { email, name },
  });
  assert.equal(res.statusCode, 200, res.body);
  const sid = res.cookies.find((c) => c.name === `sid_${appName}`);
  assert.ok(sid);
  return `sid_${appName}=${sid.value}`;
}

test('full booking lifecycle', async () => {
  const admin = await login('admin@example.com', 'Ops', 'admin');
  assert.equal((await call(admin, 'GET', '/me')).body.role, 'admin');

  // Admin onboards two drivers.
  for (const [email, name] of [['ravi@example.com', 'Ravi'], ['arun@example.com', 'Arun']]) {
    const res = await call(admin, 'POST', '/admin/drivers', { email, name, phone: '98765 43210', approved: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }

  // Customer sets up and books.
  const customer = await login('priya@example.com', 'Priya', 'customer');
  assert.equal((await call(customer, 'GET', '/me')).body.role, 'customer');
  const noPhone = await call(customer, 'POST', '/bookings', {});
  assert.equal(noPhone.status, 400);
  assert.equal((await call(customer, 'PATCH', '/me', { phone: '+91 91234 56789' })).body.phone, '+919123456789');

  const car = (await call<Car>(customer, 'POST', '/cars', {
    make: 'Hyundai',
    model: 'Creta',
    transmission: 'automatic',
    registrationNumber: 'kl-07-ab-1234',
  })).body;
  assert.equal(car.registrationNumber, 'KL07AB1234');

  const estimate = await call(customer, 'POST', '/bookings/estimate', { estimatedMinutes: 180 });
  assert.equal(estimate.status, 200);
  assert.equal(estimate.body.commissionPaise, undefined, 'customers must not see commission');
  assert.equal((await call(customer, 'POST', '/bookings/estimate', { estimatedMinutes: 90 })).status, 400, 'whole hours only');

  // Kerala only: a pickup in Bengaluru is refused.
  const outside = await call(customer, 'POST', '/bookings', {
    carId: car.id,
    pickupAddress: '12th Main, Indiranagar, Bengaluru',
    pickupLat: 12.9719,
    pickupLng: 77.6412,
    estimatedMinutes: 120,
  });
  assert.equal(outside.status, 400);
  assert.match(outside.body.error, /Kerala/);

  const created = await call<Booking>(customer, 'POST', '/bookings', {
    carId: car.id,
    pickupAddress: 'Near Lulu Mall, Edappally, Kochi',
    pickupLat: 10.0261,
    pickupLng: 76.3083,
    estimatedMinutes: 180,
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const booking = created.body;
  assert.equal(booking.status, 'searching');
  assert.match(booking.otp ?? '', /^\d{4}$/);

  // A second instant booking while one is open is refused.
  const dup = await call(customer, 'POST', '/bookings', {
    carId: car.id,
    pickupAddress: 'Near Lulu Mall, Edappally, Kochi',
    pickupLat: 10.0261,
    pickupLng: 76.3083,
    estimatedMinutes: 120,
  });
  assert.equal(dup.status, 409);

  // Drivers come online nearby and see the request without the customer's phone.
  const ravi = await login('ravi@example.com', 'Ravi', 'driver');
  const arun = await login('arun@example.com', 'Arun', 'driver');
  assert.equal((await call(ravi, 'GET', '/me')).body.role, 'driver');
  for (const d of [ravi, arun]) {
    assert.equal((await call(d, 'PUT', '/driver/status', { online: true, lat: 10.0159, lng: 76.3419 })).status, 200);
  }
  const requests = await call<Booking[]>(ravi, 'GET', '/driver/requests');
  assert.equal(requests.body.length, 1);
  assert.equal(requests.body[0]?.customer.phone, null);
  assert.equal(requests.body[0]?.otp, undefined, 'drivers must not see the OTP');

  // First to accept wins.
  assert.equal((await call(ravi, 'POST', `/driver/bookings/${booking.id}/accept`)).status, 200);
  assert.equal((await call(arun, 'POST', `/driver/bookings/${booking.id}/accept`)).status, 409);
  assert.equal((await call<Booking[]>(arun, 'GET', '/driver/requests')).body.length, 0);

  // Customer sees the driver; driver starts with the OTP.
  const assigned = (await call<Booking>(customer, 'GET', `/bookings/${booking.id}`)).body;
  assert.equal(assigned.status, 'assigned');
  assert.equal(assigned.driver?.name, 'Ravi');
  const wrongOtp = assigned.otp === '0000' ? '1111' : '0000';
  assert.equal((await call(ravi, 'POST', `/driver/bookings/${booking.id}/start`, { otp: wrongOtp })).status, 400);
  assert.equal((await call(arun, 'POST', `/driver/bookings/${booking.id}/start`, { otp: assigned.otp })).status, 404);
  assert.equal((await call(ravi, 'POST', `/driver/bookings/${booking.id}/start`, { otp: assigned.otp })).status, 200);
  assert.equal((await call(customer, 'POST', `/bookings/${booking.id}/cancel`)).status, 409, 'no cancelling mid-trip');

  // End: fare is the base fare (short trip), split 80/20.
  const ended = (await call<Booking>(ravi, 'POST', `/driver/bookings/${booking.id}/end`)).body;
  assert.equal(ended.status, 'completed');
  assert.ok(ended.farePaise && ended.farePaise >= 35_000);
  assert.equal((ended.commissionPaise ?? 0) + (ended.driverEarningPaise ?? 0), ended.farePaise);
  const customerView = (await call<Booking>(customer, 'GET', `/bookings/${booking.id}`)).body;
  assert.equal(customerView.commissionPaise, undefined);

  // No cash: admins can't mark a booking paid by hand, only waive the fare.
  assert.equal(customerView.paymentStatus, 'unpaid');
  assert.equal((await call(admin, 'POST', `/admin/bookings/${booking.id}/payment`, { paymentStatus: 'paid' })).status, 400);
  assert.equal((await call(admin, 'POST', `/admin/bookings/${booking.id}/payment`, { paymentStatus: 'waived' })).status, 200);
  assert.equal((await call(admin, 'POST', `/admin/bookings/${booking.id}/payment`, { paymentStatus: 'waived' })).status, 409);

  // Admin records a payout; the driver's balance follows.
  const raviId = assigned.driver!.id;
  await call(admin, 'POST', '/admin/payouts', { driverId: raviId, amountPaise: 10_000, reference: 'UTR123' });
  const earnings = (await call(ravi, 'GET', '/driver/bookings')).body.earnings;
  assert.equal(earnings.owedPaise, (ended.driverEarningPaise ?? 0) - 10_000);

  const events = (await call<unknown[]>(admin, 'GET', `/admin/bookings/${booking.id}/events`)).body;
  assert.equal(events.length, 5); // created, assigned, in_progress, completed, payment
});

test('admin can reassign a booking', async () => {
  const admin = await login('admin@example.com', 'Ops', 'admin');
  const customer = await login('meera@example.com', 'Meera', 'customer');
  await call(customer, 'PATCH', '/me', { phone: '9000000001' });
  const car = (await call<Car>(customer, 'POST', '/cars', { make: 'Maruti', model: 'Swift', transmission: 'manual', registrationNumber: 'KL08MN4321' })).body;
  const booking = (await call<Booking>(customer, 'POST', '/bookings', {
    carId: car.id,
    pickupAddress: 'Round South, Thrissur',
    pickupLat: 10.5276,
    pickupLng: 76.2144,
    estimatedMinutes: 120,
  })).body;
  const drivers = (await call<{ userId: string; name: string }[]>(admin, 'GET', '/admin/drivers')).body;
  const [first, second] = drivers;
  assert.ok(first && second);
  assert.equal((await call<Booking>(admin, 'POST', `/admin/bookings/${booking.id}/assign`, { driverId: first.userId })).body.driver?.id, first.userId);
  assert.equal((await call<Booking>(admin, 'POST', `/admin/bookings/${booking.id}/assign`, { driverId: second.userId })).body.driver?.id, second.userId);
});

test('roles are enforced', async () => {
  assert.equal((await call(null, 'GET', '/me')).status, 401);
  const customer = await login('someone@example.com', 'Someone', 'customer');
  assert.equal((await call(customer, 'GET', '/admin/bookings')).status, 403);
  assert.equal((await call(customer, 'GET', '/driver/requests')).status, 403);
});
