import type { SQLInputValue } from 'node:sqlite';
import {
  BOOKING_TRANSITIONS,
  type Booking,
  type BookingStatus,
  type PaymentStatus,
  type Transmission,
} from '@app/shared';
import { now, tx, type DB, type Row } from '../db.ts';
import { HttpError } from './http.ts';

export const BOOKING_SELECT = `
  SELECT b.*,
    c.make AS car_make, c.model AS car_model, c.transmission AS car_transmission,
    c.registration_number AS car_registration_number,
    cu.name AS customer_name, cu.phone AS customer_phone, cu.photo_url AS customer_photo_url,
    d.name AS driver_name, d.phone AS driver_phone, d.photo_url AS driver_photo_url
  FROM bookings b
  JOIN cars c ON c.id = b.car_id
  JOIN users cu ON cu.id = b.customer_id
  LEFT JOIN users d ON d.id = b.driver_id
`;

export type Viewer = 'customer' | 'driver' | 'admin';

const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => (v == null ? null : Number(v));

/** Shapes a BOOKING_SELECT row for one kind of viewer, leaving out what they shouldn't see. */
export function toBooking(r: Row, viewer: Viewer, opts: { hideCustomerContact?: boolean } = {}): Booking {
  const booking: Booking = {
    id: String(r.id),
    status: r.status as BookingStatus,
    paymentStatus: r.payment_status as PaymentStatus,
    car: {
      id: String(r.car_id),
      make: String(r.car_make),
      model: String(r.car_model),
      transmission: r.car_transmission as Transmission,
      registrationNumber: String(r.car_registration_number),
    },
    customer: {
      id: String(r.customer_id),
      name: String(r.customer_name),
      phone: opts.hideCustomerContact ? null : str(r.customer_phone),
      photoUrl: str(r.customer_photo_url),
    },
    driver:
      r.driver_id == null
        ? null
        : {
            id: String(r.driver_id),
            name: String(r.driver_name),
            phone: str(r.driver_phone),
            photoUrl: str(r.driver_photo_url),
          },
    pickupAddress: String(r.pickup_address),
    pickupLat: Number(r.pickup_lat),
    pickupLng: Number(r.pickup_lng),
    scheduledAt: str(r.scheduled_at),
    estimatedMinutes: Number(r.estimated_minutes),
    estimatedFarePaise: Number(r.estimated_fare_paise),
    startedAt: str(r.started_at),
    endedAt: str(r.ended_at),
    farePaise: num(r.fare_paise),
    cancelReason: str(r.cancel_reason),
    createdAt: String(r.created_at),
  };
  if (viewer === 'customer') {
    booking.otp = String(r.otp);
  } else {
    booking.commissionPaise = num(r.commission_paise);
    booking.driverEarningPaise = num(r.driver_earning_paise);
  }
  return booking;
}

export function getBookingRow(db: DB, id: string): Row {
  const row = db.prepare(`${BOOKING_SELECT} WHERE b.id = ?`).get(id) as Row | undefined;
  if (!row) throw new HttpError(404, 'Booking not found');
  return row;
}

interface TransitionArgs {
  bookingId: string;
  to: BookingStatus;
  actorId: string;
  /** Narrows the state machine for this caller, e.g. customers cancel only before the trip starts. */
  allowedFrom?: readonly BookingStatus[];
  /** Extra columns to set. Keys are column names written by our code, never user input. */
  set?: Record<string, SQLInputValue>;
  /** Extra condition the row must meet, e.g. "driver_id = ?". */
  where?: { sql: string; params: SQLInputValue[] };
  note?: string;
}

/**
 * The only way a booking's status changes. Checks the move is legal, applies it
 * only if nobody changed the booking first, and records a booking_events row.
 */
export function transition(db: DB, args: TransitionArgs): void {
  tx(db, () => {
    const current = db.prepare('SELECT status FROM bookings WHERE id = ?').get(args.bookingId) as
      | { status: BookingStatus }
      | undefined;
    if (!current) throw new HttpError(404, 'Booking not found');
    const from = current.status;
    const legal = BOOKING_TRANSITIONS[from].includes(args.to) && (args.allowedFrom?.includes(from) ?? true);
    if (!legal) throw new HttpError(409, `Can't move a booking from ${from} to ${args.to}`);

    const set = { ...args.set, status: args.to, updated_at: now() };
    const columns = Object.keys(set);
    const result = db
      .prepare(
        `UPDATE bookings SET ${columns.map((c) => `${c} = ?`).join(', ')}
         WHERE id = ? AND status = ?${args.where ? ` AND (${args.where.sql})` : ''}`,
      )
      .run(...Object.values(set), args.bookingId, from, ...(args.where?.params ?? []));
    if (result.changes === 0) throw new HttpError(409, 'This booking was just changed by someone else. Refresh and try again.');

    db.prepare(
      'INSERT INTO booking_events (booking_id, from_status, to_status, actor_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(args.bookingId, from, args.to, args.actorId, args.note ?? null, now());
  });
}
