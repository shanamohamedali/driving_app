import { randomInt, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isInServiceArea, MAX_BOOKING_HOURS, MIN_BOOKING_HOURS, SERVICE_AREA } from '@app/shared';
import type { Ctx } from '../app.ts';
import { currentUser, requireRole } from '../auth.ts';
import { now, tx, type Row } from '../db.ts';
import { BOOKING_SELECT, getBookingRow, toBooking, transition } from '../lib/bookings.ts';
import { HttpError, parse } from '../lib/http.ts';
import { computeFare, getPricingRules } from '../lib/pricing.ts';

const SCHEDULE_MIN_LEAD_MS = 30 * 60_000;
const SCHEDULE_MAX_AHEAD_MS = 14 * 86_400_000;

const estimateSchema = z.object({
  // Hourly bookings only, booked in whole hours. The final fare still uses the actual trip time.
  estimatedMinutes: z
    .number()
    .int()
    .min(MIN_BOOKING_HOURS * 60)
    .max(MAX_BOOKING_HOURS * 60)
    .multipleOf(60, 'Bookings are in whole hours'),
  /** Omit for an instant booking. */
  scheduledAt: z.iso.datetime({ offset: true }).optional(),
});

function tripStart(scheduledAt: string | undefined): Date {
  if (!scheduledAt) return new Date();
  const at = new Date(scheduledAt);
  const ahead = at.getTime() - Date.now();
  if (ahead < SCHEDULE_MIN_LEAD_MS) throw new HttpError(400, 'Scheduled bookings must be at least 30 minutes ahead');
  if (ahead > SCHEDULE_MAX_AHEAD_MS) throw new HttpError(400, 'Scheduled bookings can be at most 14 days ahead');
  return at;
}

/** Customer-facing booking routes. */
export function bookingRoutes(app: FastifyInstance, { db }: Ctx) {
  const customerOnly = { preHandler: requireRole('customer') };

  app.post('/bookings/estimate', customerOnly, async (request) => {
    const body = parse(estimateSchema, request.body);
    const fare = computeFare(getPricingRules(db), tripStart(body.scheduledAt), body.estimatedMinutes);
    // Commission is internal: customers see what they pay, not the split.
    return {
      basePaise: fare.basePaise,
      extraPaise: fare.extraPaise,
      nightSurchargePaise: fare.nightSurchargePaise,
      totalPaise: fare.totalPaise,
    };
  });

  app.post('/bookings', customerOnly, async (request) => {
    const user = currentUser(request);
    const body = parse(
      estimateSchema.extend({
        carId: z.string(),
        pickupAddress: z.string().trim().min(5).max(300),
        pickupLat: z.number().min(-90).max(90),
        pickupLng: z.number().min(-180).max(180),
      }),
      request.body,
    );
    if (!user.phone) throw new HttpError(400, 'Add your phone number before booking, so your driver can reach you');
    if (!isInServiceArea(body.pickupLat, body.pickupLng)) {
      throw new HttpError(400, `Sorry, we only serve ${SERVICE_AREA.name} for now`);
    }
    const start = tripStart(body.scheduledAt);

    const id = tx(db, () => {
      const car = db
        .prepare('SELECT id FROM cars WHERE id = ? AND owner_id = ? AND deleted_at IS NULL')
        .get(body.carId, user.id);
      if (!car) throw new HttpError(404, 'Car not found');
      if (!body.scheduledAt) {
        const openInstant = db
          .prepare(
            `SELECT 1 FROM bookings WHERE customer_id = ? AND scheduled_at IS NULL
             AND status IN ('searching', 'assigned', 'in_progress')`,
          )
          .get(user.id);
        if (openInstant) throw new HttpError(409, 'You already have an active booking');
      }

      const rules = getPricingRules(db);
      const fare = computeFare(rules, start, body.estimatedMinutes);
      const bookingId = randomUUID();
      const ts = now();
      db.prepare(
        `INSERT INTO bookings (id, customer_id, car_id, status, pickup_address, pickup_lat, pickup_lng,
           scheduled_at, estimated_minutes, estimated_fare_paise, otp, pricing_snapshot, created_at, updated_at)
         VALUES (?, ?, ?, 'searching', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        bookingId,
        user.id,
        body.carId,
        body.pickupAddress,
        body.pickupLat,
        body.pickupLng,
        body.scheduledAt ? start.toISOString() : null,
        body.estimatedMinutes,
        fare.totalPaise,
        String(randomInt(0, 10_000)).padStart(4, '0'),
        JSON.stringify(rules),
        ts,
        ts,
      );
      db.prepare(
        `INSERT INTO booking_events (booking_id, from_status, to_status, actor_id, created_at)
         VALUES (?, NULL, 'searching', ?, ?)`,
      ).run(bookingId, user.id, ts);
      return bookingId;
    });

    return toBooking(getBookingRow(db, id), 'customer');
  });

  app.get('/bookings', customerOnly, async (request) => {
    const rows = db
      .prepare(`${BOOKING_SELECT} WHERE b.customer_id = ? ORDER BY b.created_at DESC LIMIT 50`)
      .all(currentUser(request).id) as Row[];
    return rows.map((r) => toBooking(r, 'customer'));
  });

  app.get('/bookings/:id', customerOnly, async (request) => {
    const { id } = parse(z.object({ id: z.string() }), request.params);
    const row = getBookingRow(db, id);
    if (row.customer_id !== currentUser(request).id) throw new HttpError(404, 'Booking not found');
    return toBooking(row, 'customer');
  });

  app.post('/bookings/:id/cancel', customerOnly, async (request) => {
    const user = currentUser(request);
    const { id } = parse(z.object({ id: z.string() }), request.params);
    const { reason } = parse(z.object({ reason: z.string().max(300).optional() }), request.body);
    if (getBookingRow(db, id).customer_id !== user.id) throw new HttpError(404, 'Booking not found');
    transition(db, {
      bookingId: id,
      to: 'cancelled',
      actorId: user.id,
      allowedFrom: ['searching', 'assigned'],
      set: { cancel_reason: reason ?? 'Cancelled by customer' },
      where: { sql: 'customer_id = ?', params: [user.id] },
      note: 'customer cancelled',
    });
    return toBooking(getBookingRow(db, id), 'customer');
  });
}
