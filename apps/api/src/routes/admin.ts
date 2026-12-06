import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { APPLICATION_STATUSES, BOOKING_STATUSES, type ApplicationStatus, type DriverApplication } from '@app/shared';
import type { Ctx } from '../app.ts';
import { currentUser, requireRole } from '../auth.ts';
import { now, tx, type Row } from '../db.ts';
import { BOOKING_SELECT, getBookingRow, toBooking, transition } from '../lib/bookings.ts';
import { createDriver } from '../lib/drivers.ts';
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
    const userId = createDriver(db, body);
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

  // ---- Driver applications (from the public website) ----

  const toApplication = (r: Row): DriverApplication => ({
    id: String(r.id),
    name: String(r.name),
    phone: String(r.phone),
    email: r.email == null ? null : String(r.email),
    district: r.district as DriverApplication['district'],
    yearsDriving: Number(r.years_driving),
    canDriveManual: r.can_drive_manual === 1,
    canDriveAutomatic: r.can_drive_automatic === 1,
    heardFrom: r.heard_from == null ? null : String(r.heard_from),
    status: r.status as ApplicationStatus,
    adminNotes: r.admin_notes == null ? null : String(r.admin_notes),
    driverUserId: r.driver_user_id == null ? null : String(r.driver_user_id),
    createdAt: String(r.created_at),
  });

  const getApplication = (id: string): Row => {
    const row = db.prepare('SELECT * FROM driver_applications WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new HttpError(404, 'Application not found');
    return row;
  };

  app.get('/admin/driver-applications', adminOnly, async (request) => {
    const { status } = parse(z.object({ status: z.enum(APPLICATION_STATUSES).optional() }), request.query);
    const rows = (
      status
        ? db.prepare('SELECT * FROM driver_applications WHERE status = ? ORDER BY created_at DESC LIMIT 200').all(status)
        : db
            .prepare(
              `SELECT * FROM driver_applications
               ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'contacted' THEN 1 ELSE 2 END, created_at DESC LIMIT 200`,
            )
            .all()
    ) as Row[];
    return rows.map(toApplication);
  });

  /** Track progress: mark contacted or rejected, and keep notes from the call. */
  app.patch('/admin/driver-applications/:id', adminOnly, async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(
      z.object({ status: z.enum(['new', 'contacted', 'rejected']).optional(), adminNotes: z.string().max(2000).optional() }),
      request.body,
    );
    const row = getApplication(id);
    if (row.status === 'approved') throw new HttpError(409, 'This application is already approved');
    db.prepare(
      'UPDATE driver_applications SET status = COALESCE(?, status), admin_notes = COALESCE(?, admin_notes), updated_at = ? WHERE id = ?',
    ).run(body.status ?? null, body.adminNotes ?? null, now(), id);
    return toApplication(getApplication(id));
  });

  /**
   * Approve after checking documents in person: creates an approved driver account.
   * The driver signs in to the driver app with this email.
   */
  app.post('/admin/driver-applications/:id/approve', adminOnly, async (request) => {
    const { id } = parse(idParam, request.params);
    const body = parse(z.object({ email: z.email('Enter the email the driver will sign in with').optional() }), request.body);
    const application = tx(db, () => {
      const row = getApplication(id);
      if (row.status === 'approved') throw new HttpError(409, 'This application is already approved');
      const email = body.email ?? (row.email == null ? null : String(row.email));
      if (!email) throw new HttpError(400, 'Enter the email the driver will sign in with');
      const userId = createDriver(db, {
        email,
        name: String(row.name),
        phone: String(row.phone),
        approved: true,
        canDriveManual: row.can_drive_manual === 1,
        canDriveAutomatic: row.can_drive_automatic === 1,
        notes: [
          `Applied online: ${String(row.district)}, ${String(row.years_driving)} years driving.`,
          row.admin_notes == null ? '' : String(row.admin_notes),
        ]
          .filter(Boolean)
          .join('\n'),
      });
      db.prepare(
        `UPDATE driver_applications SET status = 'approved', email = ?, driver_user_id = ?, updated_at = ? WHERE id = ?`,
      ).run(email.toLowerCase(), userId, now(), id);
      return toApplication(getApplication(id));
    });
    return application;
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
