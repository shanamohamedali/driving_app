import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { APP_HEADER, ROLES, type Me, type Role } from '@app/shared';
import { now, tx, type DB, type Row } from './db.ts';
import { HttpError } from './lib/http.ts';

/**
 * The customer, driver and admin apps share one address, so each keeps its own session cookie
 * (sid_customer, sid_driver, sid_admin). That lets one browser stay signed in to all three, with
 * different accounts. Each app says which it is in the x-povaam-app header.
 */
export type AppName = Role;
export const sessionCookie = (app: AppName) => `sid_${app}`;
/** The cookie before per-app sessions; cleared when someone signs in or out. */
export const LEGACY_SESSION_COOKIE = 'sid';

export function appFromRequest(request: FastifyRequest): AppName | null {
  const value = request.headers[APP_HEADER];
  return (ROLES as readonly string[]).includes(String(value)) ? (value as AppName) : null;
}

export function requireApp(request: FastifyRequest): AppName {
  const app = appFromRequest(request);
  if (!app) throw new HttpError(400, `Missing or unknown ${APP_HEADER} header`);
  return app;
}
const SESSION_DAYS = 30;

export interface User {
  id: string;
  role: Role;
  email: string;
  name: string;
  phone: string | null;
  photoUrl: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
  }
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function toUser(r: Row): User {
  return {
    id: String(r.id),
    role: r.role as Role,
    email: String(r.email),
    name: String(r.name),
    phone: r.phone == null ? null : String(r.phone),
    photoUrl: r.photo_url == null ? null : String(r.photo_url),
  };
}

export const toMe = (u: User): Me => ({ ...u });

export function getUser(db: DB, id: string): User {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
  if (!row) throw new HttpError(404, 'User not found');
  return toUser(row);
}

export function createSession(db: DB, userId: string): { token: string; maxAgeSeconds: number } {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    hashToken(token),
    userId,
    now(),
    expires,
  );
  return { token, maxAgeSeconds: SESSION_DAYS * 86_400 };
}

export function deleteSession(db: DB, token: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

export function userForSession(db: DB, token: string): User | null {
  const row = db
    .prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .get(hashToken(token), now()) as Row | undefined;
  return row ? toUser(row) : null;
}

interface Identity {
  email: string;
  name: string;
  googleSub: string | null;
  photoUrl: string | null;
}

/**
 * Finds or creates the user for a verified sign-in.
 * - Emails in ADMIN_EMAILS become admins.
 * - Drivers are created by an admin first (by email); their first sign-in links the account.
 * - Everyone else becomes a customer.
 * - A Google sign-in proves the email, so it removes an unverified password set on that email
 *   (whoever set it may not own the email) and ends its other sessions.
 */
export function upsertUser(db: DB, identity: Identity, adminEmails: Set<string>): User {
  const email = identity.email.toLowerCase();
  const isAdmin = adminEmails.has(email);
  return tx(db, () => {
    let row = (
      identity.googleSub ? db.prepare('SELECT * FROM users WHERE google_sub = ?').get(identity.googleSub) : undefined
    ) as Row | undefined;
    row ??= db.prepare('SELECT * FROM users WHERE email = ?').get(email) as Row | undefined;

    if (!row) {
      const id = randomUUID();
      db.prepare(
        'INSERT INTO users (id, role, email, google_sub, name, photo_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(id, isAdmin ? 'admin' : 'customer', email, identity.googleSub, identity.name, identity.photoUrl, now());
      return getUser(db, id);
    }

    if (identity.googleSub && row.google_sub && row.google_sub !== identity.googleSub) {
      throw new HttpError(403, 'This email is linked to a different Google account');
    }
    if (identity.googleSub && !row.google_sub && row.password_hash != null && !Number(row.password_verified)) {
      db.prepare('UPDATE users SET password_hash = NULL WHERE id = ?').run(String(row.id));
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(String(row.id));
    }
    db.prepare(
      `UPDATE users SET google_sub = COALESCE(google_sub, ?), photo_url = COALESCE(?, photo_url),
       role = CASE WHEN ? THEN 'admin' ELSE role END WHERE id = ?`,
    ).run(identity.googleSub, identity.photoUrl, isAdmin ? 1 : 0, String(row.id));
    return getUser(db, String(row.id));
  });
}

/** preHandler: 401 if signed out, 403 if signed in with another role. */
export function requireRole(...roles: Role[]): preHandlerAsyncHookHandler {
  return async (request: FastifyRequest, _reply: FastifyReply) => {
    if (!request.user) throw new HttpError(401, 'Please sign in');
    if (roles.length && !roles.includes(request.user.role)) throw new HttpError(403, 'Not allowed for your account');
  };
}

/** For handlers behind requireRole: the signed-in user, never null. */
export function currentUser(request: FastifyRequest): User {
  if (!request.user) throw new HttpError(401, 'Please sign in');
  return request.user;
}
