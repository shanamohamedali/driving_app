import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { KERALA_DISTRICTS, type PublicPricing } from '@app/shared';
import type { Ctx } from '../app.ts';
import { now } from '../db.ts';
import { HttpError, parse } from '../lib/http.ts';
import { getPricingRules } from '../lib/pricing.ts';
import { createRateLimiter } from '../lib/rateLimit.ts';
import { phoneSchema } from './account.ts';

/** Routes the public website calls without signing in. */
export function publicRoutes(app: FastifyInstance, { db }: Ctx) {
  app.get('/public/pricing', async (): Promise<PublicPricing> => {
    const { commissionBps: _internal, ...prices } = getPricingRules(db);
    return prices;
  });

  const allowApplication = createRateLimiter(5, 60 * 60_000); // 5 per IP per hour

  app.post('/public/driver-applications', async (request) => {
    if (!allowApplication(request.ip)) {
      throw new HttpError(429, 'Too many applications from this connection. Please try again in an hour, or call us.');
    }
    const body = parse(
      z.object({
        name: z.string().trim().min(2, 'Enter your full name').max(80),
        phone: phoneSchema,
        email: z.union([z.email('Enter a valid email or leave it empty'), z.literal('')]).optional(),
        district: z.enum(KERALA_DISTRICTS, 'Choose your district'),
        yearsDriving: z.number().int().min(0).max(60),
        canDriveManual: z.boolean(),
        canDriveAutomatic: z.boolean(),
        heardFrom: z.string().trim().max(100).optional(),
        consent: z.literal(true, 'Please agree so we can contact you'),
        /** Hidden field: people never fill it, bots usually do. */
        website: z.string().optional(),
      }),
      request.body,
    );
    if (!body.canDriveManual && !body.canDriveAutomatic) {
      throw new HttpError(400, 'Tick manual, automatic or both');
    }
    // Bots get the same answer as people, so they can't tell they were filtered out.
    if (body.website) return { ok: true };

    const open = db
      .prepare(`SELECT 1 FROM driver_applications WHERE phone = ? AND status IN ('new', 'contacted')`)
      .get(body.phone);
    if (!open) {
      const ts = now();
      db.prepare(
        `INSERT INTO driver_applications (id, name, phone, email, district, years_driving, can_drive_manual,
           can_drive_automatic, heard_from, consent_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        randomUUID(),
        body.name,
        body.phone,
        body.email ? body.email.toLowerCase() : null,
        body.district,
        body.yearsDriving,
        body.canDriveManual ? 1 : 0,
        body.canDriveAutomatic ? 1 : 0,
        body.heardFrom || null,
        ts,
        ts,
        ts,
      );
    }
    return { ok: true };
  });
}
