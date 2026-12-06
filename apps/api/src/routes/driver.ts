import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DriverProfile, PricingRules } from '@app/shared';
import type { Ctx } from '../app.ts';
import { currentUser, requireRole } from '../auth.ts';
import { now, type DB, type Row } from '../db.ts';
import { BOOKING_SELECT, getBookingRow, toBooking, transition } from '../lib/bookings.ts';
import { boundingBox, haversineKm } from '../lib/geo.ts';
import { HttpError, parse } from '../lib/http.ts';
import { computeFare } from '../lib/pricing.ts';

/** Scheduled bookings show up in drivers' request lists this far ahead. */
const SCHEDULED_VISIBLE_MS = 48 * 3_600_000;

export function toDriverProfile(r: Row): DriverProfile {
  return {
    userId: String(r.user_id),
    name: String(r.name),
    email: String(r.email),
    phone: r.phone == null ? null : String(r.phone),
    approved: r.approved === 1,
    canDriveManual: r.can_drive_manual === 1,
    canDriveAutomatic: r.can_drive_automatic === 1,
    online: r.online === 1,
    lastLat: r.last_lat == null ? null : Number(r.last_lat),
    lastLng: r.last_lng == null ? null : Number(r.last_lng),
    lastSeenAt: r.last_seen_at == null ? null : String(r.last_seen_at),
  };
}

export const DRIVER_PROFILE_SELECT = `
  SELECT p.*, u.name, u.email, u.phone FROM driver_profiles p JOIN users u ON u.id = p.user_id
`;

function getProfile(db: DB, userId: string): DriverProfile {
  const row = db.prepare(`${DRIVER_PROFILE_SELECT} WHERE p.user_id = ?`).get(userId) as Row | undefined;
  if (!row) throw new HttpError(403, 'Your driver profile is missing. Contact support.');
  return toDriverProfile(row);
}

const idParam = z.object({ id: z.string() });

export function driverRoutes(app: FastifyInstance, { db, config }: Ctx) {
  const driverOnly = { preHandler: requireRole('driver') };

  app.get('/driver/profile', driverOnly, async (request) => getProfile(db, currentUser(request).id));

  /** Go online/offline and report location. The driver app calls this every ~30s while online. */
  app.put('/driver/status', driverOnly, async (request) => {
    const user = currentUser(request);
    const body = parse(
      z.object({
        online: z.boolean(),
        lat: z.number().min(-90).max(90).optional(),
        lng: z.number().min(-180).max(180).optional(),
      }),
      request.body,
    );
    const profile = getProfile(db, user.id);
    if (body.online && !profile.approved) throw new HttpError(403, 'Your account is waiting for approval');
    db.prepare(
      `UPDATE driver_profiles SET online = ?, last_lat = COALESCE(?, last_lat), last_lng = COALESCE(?, last_lng),
       last_seen_at = ? WHERE user_id = ?`,
    ).run(body.online ? 1 : 0, body.lat ?? null, body.lng ?? null, now(), user.id);
    return getProfile(db, user.id);
  });

  /** Open bookings near the driver that they can drive. Polled by the driver app for now. */
  app.get('/driver/requests', driverOnly, async (request) => {
    const profile = getProfile(db, currentUser(request).id);
    if (!profile.approved || !profile.online || profile.lastLat == null || profile.lastLng == null) return [];

    const box = boundingBox(profile.lastLat, profile.lastLng, config.driverRadiusKm);
    const transmissions = [profile.canDriveManual && 'manual', profile.canDriveAutomatic && 'automatic'].filter(
      (t): t is string => Boolean(t),
    );
    if (!transmissions.length) return [];

    const rows = db
      .prepare(
        `${BOOKING_SELECT}
         WHERE b.status = 'searching'
           AND b.pickup_lat BETWEEN ? AND ? AND b.pickup_lng BETWEEN ? AND ?
           AND c.transmission IN (${transmissions.map(() => '?').join(', ')})
           AND (b.scheduled_at IS NULL OR b.scheduled_at <= ?)
         ORDER BY COALESCE(b.scheduled_at, b.created_at)
         LIMIT 50`,
      )
      .all(
        box.minLat,
        box.maxLat,
        box.minLng,
        box.maxLng,
        ...transmissions,
        new Date(Date.now() + SCHEDULED_VISIBLE_MS).toISOString(),
      ) as Row[];

    return rows
      .map((r) => ({
        // Customer contact stays hidden until the driver accepts.
        ...toBooking(r, 'driver', { hideCustomerContact: true }),
        distanceKm:
          Math.round(haversineKm(profile.lastLat!, profile.lastLng!, Number(r.pickup_lat), Number(r.pickup_lng)) * 10) / 10,
      }))
      .filter((b) => b.distanceKm <= config.driverRadiusKm)
      .sort((a, b) => a.distanceKm - b.distanceKm);
  });

  /** The driver's own bookings plus earnings totals. */
  app.get('/driver/bookings', driverOnly, async (request) => {
    const user = currentUser(request);
    const rows = db
      .prepare(
        `${BOOKING_SELECT} WHERE b.driver_id = ?
         ORDER BY CASE WHEN b.status IN ('assigned', 'in_progress') THEN 0 ELSE 1 END,
                  COALESCE(b.scheduled_at, b.created_at) DESC
         LIMIT 100`,
      )
      .all(user.id) as Row[];
    const earned = db
      .prepare(`SELECT COALESCE(SUM(driver_earning_paise), 0) AS total FROM bookings WHERE driver_id = ? AND status = 'completed'`)
      .get(user.id) as { total: number };
    const paid = db
      .prepare('SELECT COALESCE(SUM(amount_paise), 0) AS total FROM payouts WHERE driver_id = ?')
      .get(user.id) as { total: number };
    return {
      bookings: rows.map((r) => toBooking(r, 'driver')),
      earnings: { earnedPaise: earned.total, paidOutPaise: paid.total, owedPaise: earned.total - paid.total },
    };
  });

  app.post('/driver/bookings/:id/accept', driverOnly, async (request) => {
    const user = currentUser(request);
    const { id } = parse(idParam, request.params);
    const profile = getProfile(db, user.id);
    if (!profile.approved || !profile.online) throw new HttpError(403, 'Go online to accept bookings');
    const row = getBookingRow(db, id);
    const canDrive = row.car_transmission === 'manual' ? profile.canDriveManual : profile.canDriveAutomatic;
    if (!canDrive) throw new HttpError(403, `This booking needs a driver for a ${String(row.car_transmission)} car`);

    // The status check inside transition() makes this first-come-first-served:
    // if two drivers accept at once, the second gets a 409.
    transition(db, {
      bookingId: id,
      to: 'assigned',
      actorId: user.id,
      allowedFrom: ['searching'],
      set: { driver_id: user.id },
      where: { sql: 'driver_id IS NULL', params: [] },
      note: 'driver accepted',
    });
    return toBooking(getBookingRow(db, id), 'driver');
  });

  /** Driver backs out before starting. The booking goes back to searching. */
  app.post('/driver/bookings/:id/release', driverOnly, async (request) => {
    const user = currentUser(request);
    const { id } = parse(idParam, request.params);
    const { reason } = parse(z.object({ reason: z.string().max(300).optional() }), request.body);
    transition(db, {
      bookingId: id,
      to: 'searching',
      actorId: user.id,
      set: { driver_id: null },
      where: { sql: 'driver_id = ?', params: [user.id] },
      note: `driver released: ${reason ?? 'no reason given'}`,
    });
    return { ok: true };
  });

  app.post('/driver/bookings/:id/start', driverOnly, async (request) => {
    const user = currentUser(request);
    const { id } = parse(idParam, request.params);
    const { otp } = parse(z.object({ otp: z.string().regex(/^\d{4}$/, 'Enter the 4-digit code') }), request.body);
    const row = getBookingRow(db, id);
    if (row.driver_id !== user.id) throw new HttpError(404, 'Booking not found');
    if (row.otp !== otp) throw new HttpError(400, "That code doesn't match. Ask the customer to check the app.");
    transition(db, {
      bookingId: id,
      to: 'in_progress',
      actorId: user.id,
      set: { started_at: now() },
      where: { sql: 'driver_id = ?', params: [user.id] },
      note: 'trip started with OTP',
    });
    return toBooking(getBookingRow(db, id), 'driver');
  });

  app.post('/driver/bookings/:id/end', driverOnly, async (request) => {
    const user = currentUser(request);
    const { id } = parse(idParam, request.params);
    const row = getBookingRow(db, id);
    if (row.driver_id !== user.id) throw new HttpError(404, 'Booking not found');
    if (row.started_at == null) throw new HttpError(409, 'This trip has not started');

    // Price with the rules saved at booking time, so admin price changes don't affect it.
    const rules = JSON.parse(String(row.pricing_snapshot)) as PricingRules;
    const startedAt = new Date(String(row.started_at));
    const endedAt = new Date();
    const fare = computeFare(rules, startedAt, (endedAt.getTime() - startedAt.getTime()) / 60_000);
    transition(db, {
      bookingId: id,
      to: 'completed',
      actorId: user.id,
      set: {
        ended_at: endedAt.toISOString(),
        fare_paise: fare.totalPaise,
        commission_paise: fare.commissionPaise,
        driver_earning_paise: fare.driverEarningPaise,
      },
      where: { sql: 'driver_id = ?', params: [user.id] },
      note: 'trip ended',
    });
    return toBooking(getBookingRow(db, id), 'driver');
  });
}
