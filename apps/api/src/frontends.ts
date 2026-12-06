import { existsSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/**
 * Serves the built frontends from this one server, so everything shares one address:
 *   /         public website (plain pages, real 404s)
 *   /app/     customer app
 *   /driver/  driver app
 *   /admin/   admin dashboard
 *   /api/     the API (registered in app.ts)
 * Each folder is skipped if it hasn't been built.
 */
const dist = (app: string) => fileURLToPath(new URL(`../../${app}/dist/`, import.meta.url));

const SPAS = [
  { prefix: '/app/', root: dist('customer') },
  { prefix: '/driver/', root: dist('driver') },
  { prefix: '/admin/', root: dist('admin') },
];
const WEBSITE = dist('web');

// Files under assets/ have a content hash in their name, so they can be cached forever. Everything else
// (HTML, the service worker, the manifest, icons) keeps its name across releases: browsers must re-check
// it each time, or users get stuck on old versions.
function setHeaders(res: { setHeader(name: string, value: string): void }, path: string) {
  const hashed = path.replaceAll('\\', '/').includes('/assets/');
  res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
}

export async function registerFrontends(app: FastifyInstance) {
  const spas = SPAS.filter((s) => existsSync(s.root));
  const sites = [...spas.map((s) => ({ ...s, website: false })), ...(existsSync(WEBSITE) ? [{ prefix: '/', root: WEBSITE, website: true }] : [])];
  if (sites.length === 0) return;

  sites.forEach((site, i) => {
    app.register(fastifyStatic, {
      root: site.root,
      prefix: site.prefix,
      decorateReply: i === 0, // only one registration may add reply.sendFile
      extensions: site.website ? ['html'] : undefined, // /drivers → drivers.html
      cacheControl: false, // setHeaders decides instead
      setHeaders,
    });
  });

  // /app → /app/
  for (const s of spas) app.get(s.prefix.slice(0, -1), (_req, reply) => reply.redirect(s.prefix, 301));

  app.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    if (path.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });

    // Single-page apps: any page-like path inside the app loads its index.html. Missing files (with an extension) stay 404.
    const spa = spas.find((s) => path.startsWith(s.prefix));
    if (spa && request.method === 'GET' && !extname(path)) {
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html', spa.root);
    }
    return reply.code(404).type('text/html').send(
      '<!doctype html><meta charset="utf-8"><title>Page not found</title><p style="font-family:sans-serif;padding:2rem">Page not found. <a href="/">Go to the home page</a>.</p>',
    );
  });
}
