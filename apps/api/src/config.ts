import { fileURLToPath } from 'node:url';
import { mailSettingsFromEnv, type MailSettings } from './lib/mailer.ts';

export interface Config {
  isProduction: boolean;
  port: number;
  host: string;
  databasePath: string;
  googleClientId: string | null;
  adminEmails: Set<string>;
  /** Email-only login for local development. Never allowed in production. */
  devLogin: boolean;
  driverRadiusKm: number;
  /** How emails (password reset codes) go out. null: password reset is switched off. */
  mail: MailSettings | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const isProduction = env.NODE_ENV === 'production';
  const devLogin = env.DEV_LOGIN === '1';
  if (isProduction && devLogin) throw new Error('DEV_LOGIN must not be enabled when NODE_ENV=production');
  // Development logs emails by default; production sends none until MAIL_TRANSPORT is set.
  const mail = mailSettingsFromEnv(env, isProduction);

  return {
    isProduction,
    port: Number(env.PORT ?? 3000),
    host: env.HOST || '127.0.0.1',
    databasePath:
      env.DB_PATH || env.DATABASE_PATH || fileURLToPath(new URL('../data/app.db', import.meta.url)),
    // Optional: without it the site and API run, but nobody can sign in to the apps.
    googleClientId: env.GOOGLE_CLIENT_ID || null,
    adminEmails: new Set(
      (env.ADMIN_EMAILS ?? '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
    devLogin,
    driverRadiusKm: Number(env.DRIVER_RADIUS_KM ?? 10),
    mail,
  };
}
