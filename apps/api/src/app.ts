import cookie from '@fastify/cookie';
import Fastify, { type FastifyError } from 'fastify';
import { appFromRequest, sessionCookie, userForSession } from './auth.ts';
import type { Config } from './config.ts';
import type { DB } from './db.ts';
import { registerFrontends } from './frontends.ts';
import { HttpError } from './lib/http.ts';
import type { Mailer } from './lib/mailer.ts';
import { accountRoutes } from './routes/account.ts';
import { adminRoutes } from './routes/admin.ts';
import { bookingRoutes } from './routes/bookings.ts';
import { driverRoutes } from './routes/driver.ts';
import { publicRoutes } from './routes/public.ts';

export interface Ctx {
  db: DB;
  config: Config;
  /** Tests pass one to read the emails; otherwise it comes from config.mailTransport. */
  mailer?: Mailer | null;
}

export async function buildApp(ctx: Ctx, opts: { logger?: boolean; frontends?: boolean } = {}) {
  const app = Fastify({
    logger: opts.logger ?? true,
    trustProxy: true, // HTTPS ends at the reverse proxy in front of us
    bodyLimit: 64 * 1024,
  });

  await app.register(cookie);

  app.decorateRequest('user', null);
  app.addHook('onRequest', async (request) => {
    const appName = appFromRequest(request);
    const token = appName ? request.cookies[sessionCookie(appName)] : undefined;
    request.user = token ? userForSession(ctx.db, token) : null;
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof HttpError) return reply.code(error.statusCode).send({ error: error.message });
    // Fastify's own client errors (bad JSON, body too large, …) are safe to echo.
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ error: error.message });
    request.log.error(error);
    return reply.code(500).send({ error: 'Something went wrong. Please try again.' });
  });

  await app.register(
    async (api) => {
      api.get('/health', async () => ({ ok: true }));
      publicRoutes(api, ctx);
      accountRoutes(api, ctx);
      bookingRoutes(api, ctx);
      driverRoutes(api, ctx);
      adminRoutes(api, ctx);
    },
    { prefix: '/api' },
  );

  if (opts.frontends) await registerFrontends(app);

  return app;
}
