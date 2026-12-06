import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';

const config = loadConfig();
const db = openDb(config.databasePath);
const app = await buildApp({ db, config }, { frontends: true });

// Expired sessions pile up otherwise.
const cleanup = setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
}, 3_600_000);

const shutdown = async () => {
  clearInterval(cleanup);
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (!config.googleClientId) app.log.warn('GOOGLE_CLIENT_ID is not set: nobody can sign in to the apps until it is.');
if (config.devLogin) app.log.warn('DEV_LOGIN is on: anyone can sign in by email. Never enable this in production.');
await app.listen({ port: config.port, host: config.host });
