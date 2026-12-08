import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { TRANSMISSIONS, type Car } from '@app/shared';
import type { Ctx } from '../app.ts';
import {
  createSession,
  currentUser,
  deleteSession,
  getUser,
  LEGACY_SESSION_COOKIE,
  requireApp,
  requireRole,
  sessionCookie,
  toMe,
  upsertUser,
} from '../auth.ts';
import { now, tx, type Row } from '../db.ts';
import { HttpError, parse } from '../lib/http.ts';
import { hashPassword, PASSWORD_MAX, PASSWORD_MIN, verifyPassword } from '../lib/passwords.ts';
import { createMailer } from '../lib/mailer.ts';
import { createRateLimiter } from '../lib/rateLimit.ts';

/** Accepts Indian mobile numbers with or without +91, spaces or dashes; stores +91XXXXXXXXXX. */
export const phoneSchema = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .refine((s) => /^(\+91|0)?[6-9]\d{9}$/.test(s), 'Enter a valid 10-digit Indian mobile number')
  .transform((s) => `+91${s.slice(-10)}`);

export function accountRoutes(app: FastifyInstance, { db, config, mailer: givenMailer }: Ctx) {
  const mailer = givenMailer !== undefined ? givenMailer : createMailer(config.mail, app.log);
  const google = new OAuth2Client();

  const startSession = (request: FastifyRequest, reply: FastifyReply, userId: string) => {
    const { token, maxAgeSeconds } = createSession(db, userId);
    reply.clearCookie(LEGACY_SESSION_COOKIE, { path: '/' });
    reply.setCookie(sessionCookie(requireApp(request)), token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProduction,
      maxAge: maxAgeSeconds,
    });
  };

  // Read by the apps at runtime, so one build works with or without Google sign-in set up.
  app.get('/auth/config', async () => ({
    googleClientId: config.googleClientId,
    devLogin: config.devLogin,
    passwordReset: mailer !== null,
  }));

  // ---- Email and password ----
  // Customers can sign up with a password. Typing an email doesn't prove you own it, so such a password
  // is "unverified": it only opens a customer account, and upsertUser / createDriver drop it if the
  // email's owner turns up with Google or is approved as a driver. Entering a code we email
  // (/auth/password/forgot, then /reset) verifies it. That's how drivers set a password too.
  // Admins always use Google.
  const emailSchema = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address').max(254));
  const allowSignUp = createRateLimiter(5, 60 * 60_000); // new accounts per connection per hour
  const allowSignInIp = createRateLimiter(50, 15 * 60_000); // attempts per connection
  const allowSignInEmail = createRateLimiter(10, 15 * 60_000); // attempts per connection and email

  app.post('/auth/password/signup', async (request, reply) => {
    if (requireApp(request) !== 'customer') throw new HttpError(403, 'Create your account in the Povaam customer app');
    if (!allowSignUp(request.ip)) throw new HttpError(429, 'Too many new accounts from this connection. Please try again later.');
    const body = parse(
      z.object({
        name: z.string().trim().min(1, 'Enter your name').max(80),
        email: emailSchema,
        password: z
          .string()
          .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters for your password`)
          .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters for your password`),
      }),
      request.body,
    );
    if (config.adminEmails.has(body.email)) throw new HttpError(403, 'This email signs in with Google. Use the Google button.');
    const passwordHash = await hashPassword(body.password);
    const user = tx(db, () => {
      const existing = db.prepare('SELECT password_hash FROM users WHERE email = ?').get(body.email) as Row | undefined;
      if (existing) {
        throw new HttpError(
          409,
          existing.password_hash != null
            ? 'An account with this email already exists. Sign in instead.'
            : 'This email signs in with Google. Use the Google button.',
        );
      }
      const id = randomUUID();
      db.prepare(
        `INSERT INTO users (id, role, email, name, password_hash, created_at) VALUES (?, 'customer', ?, ?, ?, ?)`,
      ).run(id, body.email, body.name, passwordHash, now());
      return getUser(db, id);
    });
    startSession(request, reply, user.id);
    return toMe(user);
  });

  app.post('/auth/password/signin', async (request, reply) => {
    requireApp(request);
    const body = parse(z.object({ email: emailSchema, password: z.string().min(1, 'Enter your password').max(PASSWORD_MAX) }), request.body);
    if (!allowSignInIp(request.ip) || !allowSignInEmail(`${request.ip} ${body.email}`)) {
      throw new HttpError(429, 'Too many sign-in attempts. Please wait 15 minutes and try again.');
    }
    const row = db.prepare('SELECT id, role, password_hash, password_verified FROM users WHERE email = ?').get(body.email) as
      | Row
      | undefined;
    const usable = row && (row.role === 'customer' || (row.role === 'driver' && Number(row.password_verified) === 1));
    const stored = usable && row.password_hash != null ? String(row.password_hash) : null;
    // Always runs the hash, so an unknown email answers as slowly as a wrong password.
    const matches = await verifyPassword(body.password, stored);
    if (!row || !matches) throw new HttpError(401, 'Wrong email or password');
    startSession(request, reply, String(row.id));
    return toMe(getUser(db, String(row.id)));
  });

  // Forgot password, and a driver's first password: we email a 6-digit code to prove they own the email.
  const CODE_MINUTES = 15;
  const CODE_TRIES = 5;
  const hashCode = (email: string, code: string) => createHash('sha256').update(`${email}:${code}`).digest();
  const allowCodeIp = createRateLimiter(10, 60 * 60_000); // code emails per connection per hour
  const allowCodeEmail = createRateLimiter(3, 15 * 60_000); // code emails per address per 15 minutes
  const resetUnavailable = () =>
    new HttpError(503, "Password reset isn't available yet. Sign in with Google using the same email, or contact us.");

  app.post('/auth/password/forgot', async (request) => {
    requireApp(request);
    if (!mailer) throw resetUnavailable();
    const { email } = parse(z.object({ email: emailSchema }), request.body);
    if (!allowCodeIp(request.ip) || !allowCodeEmail(email)) {
      throw new HttpError(429, 'Too many codes requested. Please wait 15 minutes and try again.');
    }
    // Same answer whether or not the account exists, so this can't be used to find out who has one.
    const user = db.prepare('SELECT role FROM users WHERE email = ?').get(email) as Row | undefined;
    if (user && user.role !== 'admin') {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      db.prepare(
        `INSERT INTO password_codes (email, code_hash, expires_at, attempts, created_at) VALUES (?, ?, ?, 0, ?)
         ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at,
           attempts = 0, created_at = excluded.created_at`,
      ).run(email, hashCode(email, code).toString('hex'), new Date(Date.now() + CODE_MINUTES * 60_000).toISOString(), now());
      // Sent without waiting: answering only after the mail server has would take longer for real
      // accounts, which would give away who has one. A failure goes to the log.
      mailer({
        to: email,
        subject: `Your Povaam code: ${code}`,
        text: [
          `Your Povaam code is ${code}`,
          '',
          `Enter it to set a new password. It works for ${CODE_MINUTES} minutes.`,
          "If you didn't ask for this, ignore this email: your password hasn't changed.",
        ].join('\n'),
      }).catch((err: Error) => request.log.error({ to: email, err: err.message }, 'Could not send the code email'));
    }
    return { ok: true };
  });

  app.post('/auth/password/reset', async (request, reply) => {
    requireApp(request);
    if (!mailer) throw resetUnavailable();
    const body = parse(
      z.object({
        email: emailSchema,
        code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from the email'),
        password: z
          .string()
          .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters for your password`)
          .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters for your password`),
      }),
      request.body,
    );
    const passwordHash = await hashPassword(body.password);
    // The transaction returns the outcome rather than throwing, so a wrong try is counted
    // (throwing inside tx would roll that count back and allow unlimited guesses).
    const outcome = tx(db, (): { userId: string } | 'expired' | 'wrong' => {
      const row = db.prepare('SELECT code_hash, expires_at, attempts FROM password_codes WHERE email = ?').get(body.email) as
        | Row
        | undefined;
      if (!row || String(row.expires_at) < now() || Number(row.attempts) >= CODE_TRIES) return 'expired';
      if (!timingSafeEqual(Buffer.from(String(row.code_hash), 'hex'), hashCode(body.email, body.code))) {
        db.prepare('UPDATE password_codes SET attempts = attempts + 1 WHERE email = ?').run(body.email);
        return 'wrong';
      }
      db.prepare('DELETE FROM password_codes WHERE email = ?').run(body.email);
      const user = db.prepare('SELECT id, role FROM users WHERE email = ?').get(body.email) as Row | undefined;
      if (!user || user.role === 'admin') return 'expired';
      // A new password signs out everywhere else.
      db.prepare('UPDATE users SET password_hash = ?, password_verified = 1 WHERE id = ?').run(passwordHash, String(user.id));
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(String(user.id));
      return { userId: String(user.id) };
    });
    if (outcome === 'expired') throw new HttpError(400, 'That code has expired. Ask for a new one.');
    if (outcome === 'wrong') throw new HttpError(400, 'That code is wrong. Check the email and try again.');
    const { userId } = outcome;
    startSession(request, reply, userId);
    return toMe(getUser(db, userId));
  });

  app.post('/auth/google', async (request, reply) => {
    if (!config.googleClientId) throw new HttpError(503, 'Google sign-in is not configured');
    const { credential } = parse(z.object({ credential: z.string().min(1) }), request.body);
    const ticket = await google
      .verifyIdToken({ idToken: credential, audience: config.googleClientId })
      .catch(() => {
        throw new HttpError(401, 'Google sign-in failed. Please try again.');
      });
    const p = ticket.getPayload();
    if (!p?.email || !p.email_verified) throw new HttpError(401, 'Your Google account email is not verified');
    const user = upsertUser(
      db,
      { email: p.email, name: p.name ?? p.email, googleSub: p.sub, photoUrl: p.picture ?? null },
      config.adminEmails,
    );
    startSession(request, reply, user.id);
    return toMe(user);
  });

  if (config.devLogin) {
    app.post('/auth/dev-login', async (request, reply) => {
      const body = parse(z.object({ email: z.email(), name: z.string().min(1).max(80) }), request.body);
      const user = upsertUser(db, { email: body.email, name: body.name, googleSub: null, photoUrl: null }, config.adminEmails);
      startSession(request, reply, user.id);
      return toMe(user);
    });
  }

  app.post('/auth/logout', async (request, reply) => {
    const cookieName = sessionCookie(requireApp(request));
    const token = request.cookies[cookieName];
    if (token) deleteSession(db, token);
    reply.clearCookie(cookieName, { path: '/' });
    reply.clearCookie(LEGACY_SESSION_COOKIE, { path: '/' });
    return reply.code(204).send();
  });

  app.get('/me', { preHandler: requireRole() }, async (request) => toMe(currentUser(request)));

  app.patch('/me', { preHandler: requireRole() }, async (request) => {
    const user = currentUser(request);
    const body = parse(
      z.object({ name: z.string().trim().min(1).max(80).optional(), phone: phoneSchema.optional() }),
      request.body,
    );
    db.prepare('UPDATE users SET name = COALESCE(?, name), phone = COALESCE(?, phone) WHERE id = ?').run(
      body.name ?? null,
      body.phone ?? null,
      user.id,
    );
    return toMe(getUser(db, user.id));
  });

  // ---- Cars (customers) ----

  const toCar = (r: Row): Car => ({
    id: String(r.id),
    make: String(r.make),
    model: String(r.model),
    transmission: r.transmission as Car['transmission'],
    registrationNumber: String(r.registration_number),
  });

  app.get('/cars', { preHandler: requireRole('customer') }, async (request) => {
    const rows = db
      .prepare('SELECT * FROM cars WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at')
      .all(currentUser(request).id) as Row[];
    return rows.map(toCar);
  });

  app.post('/cars', { preHandler: requireRole('customer') }, async (request) => {
    const body = parse(
      z.object({
        make: z.string().trim().min(1).max(40),
        model: z.string().trim().min(1).max(40),
        transmission: z.enum(TRANSMISSIONS),
        registrationNumber: z
          .string()
          .transform((s) => s.replace(/[\s-]/g, '').toUpperCase())
          .pipe(z.string().regex(/^[A-Z0-9]{6,11}$/, 'Enter a valid registration number')),
      }),
      request.body,
    );
    const id = randomUUID();
    db.prepare(
      'INSERT INTO cars (id, owner_id, make, model, transmission, registration_number, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, currentUser(request).id, body.make, body.model, body.transmission, body.registrationNumber, now());
    return toCar(db.prepare('SELECT * FROM cars WHERE id = ?').get(id) as Row);
  });

  app.delete('/cars/:id', { preHandler: requireRole('customer') }, async (request, reply) => {
    const { id } = parse(z.object({ id: z.string() }), request.params);
    // Soft delete: past bookings still point at the car.
    const result = db
      .prepare('UPDATE cars SET deleted_at = ? WHERE id = ? AND owner_id = ? AND deleted_at IS NULL')
      .run(now(), id, currentUser(request).id);
    if (result.changes === 0) throw new HttpError(404, 'Car not found');
    return reply.code(204).send();
  });
}
