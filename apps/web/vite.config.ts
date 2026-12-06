import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { site } from './site.config.ts';

const root = fileURLToPath(new URL('.', import.meta.url));
const partialsDir = resolve(root, 'partials');
const pages = readdirSync(root).filter((f) => f.endsWith('.html'));

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Tiny templating for plain HTML pages:
 *   <!-- @include header -->  inserts partials/header.html
 *   {{key}}                   inserts an escaped value from site.config.ts
 *   {{{key}}}                 inserts a raw value (only for trusted values like JSON-LD)
 */
function sitePages(isDev: boolean): Plugin {
  const { urls, ...rest } = site;
  const tokens: Record<string, string> = {
    ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, String(v)])),
    bookUrl: isDev ? urls.book.dev : urls.book.prod,
    driverAppUrl: isDev ? urls.driverApp.dev : urls.driverApp.prod,
    year: String(new Date().getFullYear()),
    jsonLd: JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'LocalBusiness',
      name: site.brand,
      description: 'Acting drivers on hire by the hour, to drive your own car anywhere in Kerala.',
      url: `https://${site.domain}`,
      telephone: site.phoneHref,
      email: site.email,
      address: { '@type': 'PostalAddress', streetAddress: site.address, addressRegion: 'Kerala', addressCountry: 'IN' },
      areaServed: { '@type': 'State', name: 'Kerala' },
    }).replace(/</g, '\\u003c'),
  };
  const fill = (html: string) =>
    html
      .replace(/<!--\s*@include (\w+)\s*-->/g, (_, name: string) => readFileSync(resolve(partialsDir, `${name}.html`), 'utf8'))
      .replace(/\{\{\{(\w+)\}\}\}|\{\{(\w+)\}\}/g, (_, raw: string | undefined, key: string | undefined) => {
        const name = (raw ?? key)!;
        if (!(name in tokens)) throw new Error(`Unknown {{${name}}} in page: add it to site.config.ts`);
        return raw ? tokens[name]! : escapeHtml(tokens[name]!);
      });

  return {
    name: 'site-pages',
    transformIndexHtml: { order: 'pre', handler: fill },
    configureServer(server) {
      server.watcher.add(partialsDir);
      server.watcher.on('change', (file) => {
        if (file.startsWith(partialsDir)) server.ws.send({ type: 'full-reload' });
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  appType: 'mpa',
  plugins: [sitePages(command === 'serve')],
  build: {
    rollupOptions: { input: Object.fromEntries(pages.map((p) => [p.replace('.html', ''), resolve(root, p)])) },
  },
  server: {
    port: 5176,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:3000' },
  },
}));
