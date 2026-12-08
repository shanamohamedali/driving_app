import { randomUUID } from 'node:crypto';
import { now, tx, type DB, type Row } from '../db.ts';
import { HttpError } from './http.ts';

export interface NewDriver {
  email: string;
  name: string;
  /** Already normalised to +91XXXXXXXXXX. */
  phone: string;
  approved?: boolean;
  canDriveManual?: boolean;
  canDriveAutomatic?: boolean;
  notes?: string;
}

/**
 * Creates a driver account by email, or turns an existing customer account into one.
 * They become a driver the first time they sign in with that email. Returns the user id.
 */
export function createDriver(db: DB, d: NewDriver): string {
  const email = d.email.toLowerCase();
  return tx(db, () => {
    const existing = db.prepare('SELECT id, role FROM users WHERE email = ?').get(email) as Row | undefined;
    let id: string;
    if (existing) {
      if (existing.role !== 'customer') throw new HttpError(409, `${email} is already a ${String(existing.role)}`);
      const open = db
        .prepare(`SELECT 1 FROM bookings WHERE customer_id = ? AND status IN ('searching', 'assigned', 'in_progress')`)
        .get(String(existing.id));
      if (open) throw new HttpError(409, `${email} has open bookings as a customer`);
      id = String(existing.id);
      // A password nobody has proven owns this email must not become a way into a driver account.
      // (A verified one, set with an emailed code, stays.)
      const unverified = db.prepare('SELECT 1 FROM users WHERE id = ? AND password_hash IS NOT NULL AND password_verified = 0').get(id);
      db.prepare(`UPDATE users SET role = 'driver', name = ?, phone = ? WHERE id = ?`).run(d.name, d.phone, id);
      if (unverified) {
        db.prepare('UPDATE users SET password_hash = NULL WHERE id = ?').run(id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      }
    } else {
      id = randomUUID();
      db.prepare(`INSERT INTO users (id, role, email, name, phone, created_at) VALUES (?, 'driver', ?, ?, ?, ?)`).run(
        id,
        email,
        d.name,
        d.phone,
        now(),
      );
    }
    db.prepare(
      `INSERT INTO driver_profiles (user_id, approved, can_drive_manual, can_drive_automatic, notes) VALUES (?, ?, ?, ?, ?)`,
    ).run(id, d.approved ? 1 : 0, d.canDriveManual === false ? 0 : 1, d.canDriveAutomatic === false ? 0 : 1, d.notes ?? null);
    return id;
  });
}
