import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BOOKING_STATUSES } from '@app/shared';
import type { Ctx } from '../app.ts';
import { currentUser, requireRole } from '../auth.ts';
import { now, tx, type Row } from '../db.ts';
import { BOOKING_SELECT, getBookingRow, toBooking, transition } from '../lib/bookings.ts';
import { HttpError, parse } from '../lib/http.ts';
import { getPricingRules } from '../lib/pricing.ts';
import { phoneSchema } from './account.ts';
import { DRIVER_PROFILE_SELECT, toDriverProfile } from './driver.ts';

const idParam = z.object({ id: z.string() });

export function adminRoutes(app: FastifyInstance, { db }: Ctx) {
  const adminOnly = { preHandler: requireRole('admin') };

  // ---- Bookings ----

  app.get('/admin/bookings', adminOnly, async (request) => {
    const { status } = parse(z.object({ status: z.enum(BOOKING_STATUSES).optional() }), request.query);
    const rows = (
      status
        ? db.prepare(`${BOOKING_SELECT} WHERE b.status = ? ORDER BY b.created_at DESC LIMIT 200`).all(status)
        : db.prepare(`${BOOKING_SELECT} ORDER BY b.created_at DESC LIMIT 200`).all()
    ) as Row[];
    return rows.map((r) => toBooking(r, 'admin'));
  });

  app.get('/admin/bookings/:id/events', adminOnly, async (request) => {
    const { id } = parse(idParam, request.params);
    return db
      .prepare(
        `SELECT e.from_status AS fromStatus, e.to_status AS toStatus, e.note, e.created_at AS createdAt,
                u.name AS actorName, u.role AS actorRole
         FROM booking_events e LEFT JOIN users u ON u.id = e.actor_id
         WHERE e.booking_id = ? ORDER BY e.id`,
      )
      .all(id);
  });

  /** Assign (or reassign) a driver by hand: the fallback when nobody accepts. */
  app.post('/admin/bookings/:id/assign', adminOnly, async (request) => {
    const admin = currentUser(request);
    const { id } = parse(idParam, request.params);
    const { driverId } = parse(z.object({ driverId: z.string() }), request.body);

    tx(db, () => {
      const booking = getBookingRow(db, id);
      const driver = db.prepare(`${DRIVER_PROFILE_SELECT} WHERE p.user_id = ?`).get(driverId) as Row | undefined;
      if (!driver) throw new HttpError(404, 'Driver not found');
      if (driver.approved !== 1) throw new HttpError(409, 'That driver is not approved yet');
      const canDrive = booking.car_transmission === 'manual' ? driver.can_drive_manual : driver.can_drive_automatic;
      if (canDrive !== 1) throw new HttpError(409, `That driver doesn't drive ${String(booking.car_transmission)} cars`);
      if (booking.driver_id === driverId) return;

      if (booking.status === 'assigned') {
        transition(db, {
          bookingId: id,
          to: 'searching',
          actorId: admin.id,
          set: { driver_id: null },
          note: 'admin unassigned for reassignment',
        });
      }
      transition(db, {
        bookingId: id,
        to: 'assigned',
        actorId: admin.id,
        allowedFrom: ['searching'],
        set: { driver_id: driverId },
        note: `admin assigned ${String(driver.name)}`,
      });
    });
    return toBooking(getBookingRow(db, id), 'admin');
  });

  app.post('/admin/bookings/:id/cancel', adminOnly, async (request) => {
    const { id } = parse(idParam, request.params);
    const { reason } = parse(z.object({ reason: z.string().trim().min(1).max(300) }), request.body);
    transition(db, {
      bookingId: id,
      to: 'cancelled',
      actorId: currentUser(request).id,
      set: { cancel_reason: reason },
      note: 'admin cancelled',
    });
    return toBooking(getBookingRow(db, id), 'admin');
  });

  /**
   * Waive a fare (goodwill, disputes) or undo a waiver. There is no cash: "paid" is
   * set only by a verified online payment, never by hand.
   */
  app.post('/admin/bookings/:id/payment', adminOnly, async (request) => {
    const { id } = parse(idParam, request.params);
    const { paymentStatus } = parse(z.object({ paymentStatus: z.enum(['waived', 'unpaid']) }), request.body);
    const from = paymentStatus === 'waived' ? 'unpaid' : 'waived';
    const result = db
      .prepare(
        `UPDATE bookings SET payment_status = ?, updated_at = ?
         WHERE id = ? AND status = 'completed' AND payment_status = ?`,
      )
      .run(paymentStatus, now(), id, from);
    if (result.changes === 0) throw new HttpError(409, `Only completed, ${from} bookings can be marked ${paymentStatus}`);
    db.prepare(
      'INSERT INTO booking_events (booking_id, from_status, to_status, actor_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, 'completed', 'completed', currentUser(request).id, `payment marked ${paymentStatus}`, now());
    return toBooking(getBookingRow(db, id), 'admin');
  });

  // ---- Drivers ----

  app.get('/admin/drivers', adminOnly, async () => {
    const rows = db.prepare(`${DRIVER_PROFILE_SELECT} ORDER BY p.online DESC, u.name`).all() as Row[];
    return rows.map(toDriverProfile);
  });

  const driverFlags = {
    approved: z.boolean().optional(),
    canDriveManual: z.boolean().optional(),
    canDriveAutomatic: z.boolean().optional(),
    notes: z.string().max(2000).optional(),
  };

  /** Onboard a driver by email. They become a driver the first time they sign in with that email. */
  app.post('/admin/drivers', adminOnly, async (request) => {
    const body = parse(
      z.object({ email: z.email(), name: z.string().trim().min(1).max(80), phone: phoneSchema, ...driverFlags }),
      request.body,
    );
    const email = body.email.toLowerCase();
    const userId = tx(db, () => {
      const existing = db.prepare('SELECT id, role FROM users WHERE email = ?').get(email) as Row | undefined;
      let id: string;
      if (existing) {
        if (existing.role !== 'customer') throw new HttpError(409, `${email} is already a ${String(existing.role)}`);
        const open = db
          .prepare(`SELECT 1 FROM bookings WHERE customer_id = ? AND status IN ('searching', 'assigned', 'in_progress')`)
          .get(String(existing.id));
        if (open) throw new HttpError(409, `${email} has open bookings as a customer`);
        id = String(existing.id);
        db.prepare(`UPDATE users SET role = 'driver', name = ?, phone = ? WHERE id = ?`).run(body.name, body.phone, id);
      } else {
        id = randomUUID();
        db.prepare(`INSERT INTO users (id, role, email, name, phone, created_at) VALUES (?, 'driver', ?, ?, ?, ?)`).run(
          id,
          email,
          body.name,
          body.phone,
          now(),
        );
      }
      db.prepare(
        `INSERT INTO driver_profiles (user_id, approved, can_drive_manual, can_drive_automatic, notes) VALUES (?, ?, ?, ?, ?)`,
      ).run(id, body.approved ? 1 : 0, body.canDriveManual === false ? 0 : 1, body.canDriveAutomatic === false ? 0 : 1, body.notes ?? null);
      return id;
    });
    return toDriverProfile(db.prepare(`${DRIVER_PROFILE_SELECT} WHERE p.user_id = ?`).get(userId) as Row);
  });

  app.patch('/admin/drivers/:id', adminOnly, async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(z.object(driverFlags), request.body);
    const bit = (v: boolean | undefined) => (v === undefined ? null : v ? 1 : 0);
    const result = db
      .prepare(
        `UPDATE driver_profiles SET
           approved = COALESCE(?, approved),
           can_drive_manual = COALESCE(?, can_drive_manual),
           can_drive_automatic = COALESCE(?, can_drive_automatic),
           notes = COALESCE(?, notes),
           online = CASE WHEN ? = 0 THEN 0 ELSE online END
         WHERE user_id = ?`,
      )
      .run(bit(body.approved), bit(body.canDriveManual), bit(body.canDriveAutomatic), body.notes ?? null, bit(body.approved), id);
    if (result.changes === 0) throw new HttpError(404, 'Driver not found');
    return toDriverProfile(db.prepare(`${DRIVER_PROFILE_SELECT} WHERE p.user_id = ?`).get(id) as Row);
  });

  // ---- Payouts ----

  /** What each driver has earned, been paid, and is still owed. */
  app.get('/admin/payouts', adminOnly, async () => {
    return db
      .prepare(
        `SELECT u.id AS driverId, u.name,
           COALESCE((SELECT SUM(driver_earning_paise) FROM bookings WHERE driver_id = u.id AND status = 'completed'), 0) AS earnedPaise,
           COALESCE((SELECT SUM(amount_paise) FROM payouts WHERE driver_id = u.id), 0) AS paidOutPaise
         FROM users u WHERE u.role = 'driver' ORDER BY u.name`,
      )
      .all()
      .map((r) => ({ ...r, owedPaise: Number(r.earnedPaise) - Number(r.paidOutPaise) }));
  });

  app.post('/admin/payouts', adminOnly, async (request) => {
    const body = parse(
      z.object({ driverId: z.string(), amountPaise: z.number().int().positive(), reference: z.string().max(100).optional() }),
      request.body,
    );
    const driver = db.prepare(`SELECT 1 FROM users WHERE id = ? AND role = 'driver'`).get(body.driverId);
    if (!driver) throw new HttpError(404, 'Driver not found');
    db.prepare(
      'INSERT INTO payouts (id, driver_id, amount_paise, reference, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(randomUUID(), body.driverId, body.amountPaise, body.reference ?? null, currentUser(request).id, now());
    return { ok: true };
  });

  // ---- Pricing ----

  app.get('/admin/pricing', adminOnly, async () => getPricingRules(db));

  app.put('/admin/pricing', adminOnly, async (request) => {
    const paise = z.number().int().min(0).max(10_000_000);
    const hour = z.number().int().min(0).max(23);
    const r = parse(
      z.object({
        baseFarePaise: paise,
        baseMinutes: z.number().int().min(15).max(720),
        extraBlockMinutes: z.number().int().min(5).max(120),
        extraBlockPaise: paise,
        nightSurchargePaise: paise,
        nightStartHour: hour,
        nightEndHour: hour,
        commissionBps: z.number().int().min(0).max(10_000),
      }),
      request.body,
    );
    // Applies to new bookings only: open bookings keep their pricing_snapshot.
    db.prepare(
      `UPDATE pricing_rules SET base_fare_paise = ?, base_minutes = ?, extra_block_minutes = ?, extra_block_paise = ?,
         night_surcharge_paise = ?, night_start_hour = ?, night_end_hour = ?, commission_bps = ?, updated_at = ?
       WHERE id = 1`,
    ).run(
      r.baseFarePaise,
      r.baseMinutes,
      r.extraBlockMinutes,
      r.extraBlockPaise,
      r.nightSurchargePaise,
      r.nightStartHour,
      r.nightEndHour,
      r.commissionBps,
      now(),
    );
    return getPricingRules(db);
  });
}
