import { randomUUID } from 'node:crypto';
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
import { now, type Row } from '../db.ts';
import { HttpError, parse } from '../lib/http.ts';

/** Accepts Indian mobile numbers with or without +91, spaces or dashes; stores +91XXXXXXXXXX. */
export const phoneSchema = z
  .string()
  .transform((s) => s.replace(/[\s-]/g, ''))
  .refine((s) => /^(\+91|0)?[6-9]\d{9}$/.test(s), 'Enter a valid 10-digit Indian mobile number')
  .transform((s) => `+91${s.slice(-10)}`);

export function accountRoutes(app: FastifyInstance, { db, config }: Ctx) {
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
  app.get('/auth/config', async () => ({ googleClientId: config.googleClientId, devLogin: config.devLogin }));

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
