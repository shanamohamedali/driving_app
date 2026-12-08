import type { FastifyBaseLogger } from 'fastify';
import nodemailer from 'nodemailer';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export type Mailer = (mail: Mail) => Promise<void>;

/**
 * How emails go out, from MAIL_TRANSPORT:
 * - "log": written to the server log, code included. The default in development.
 * - "smtp": sent through an SMTP server. Set up for Gmail with an app password:
 *   SMTP_USER is the Gmail address, SMTP_PASS the 16-letter app password.
 */
export type MailSettings =
  | { transport: 'log' }
  | { transport: 'smtp'; host: string; port: number; user: string; pass: string; from: string };

const GMAIL = 'smtp.gmail.com';

/** Reads MAIL_TRANSPORT and the SMTP_* settings. null: nothing set, so features that email switch off. */
export function mailSettingsFromEnv(env: NodeJS.ProcessEnv, isProduction: boolean): MailSettings | null {
  const transport = env.MAIL_TRANSPORT || (isProduction ? '' : 'log');
  if (!transport) return null;
  if (transport === 'log') return { transport };
  if (transport !== 'smtp') throw new Error(`Unknown MAIL_TRANSPORT "${transport}" (use smtp or log)`);

  const host = env.SMTP_HOST || GMAIL;
  const user = (env.SMTP_USER ?? '').trim();
  // Google shows app passwords in groups of four ("abcd efgh ijkl mnop"); the spaces aren't part of it.
  const pass = host === GMAIL ? (env.SMTP_PASS ?? '').replace(/\s+/g, '') : (env.SMTP_PASS ?? '');
  if (!user || !pass) throw new Error('MAIL_TRANSPORT=smtp needs SMTP_USER and SMTP_PASS');
  return {
    transport,
    host,
    port: Number(env.SMTP_PORT || 465),
    user,
    pass,
    // Gmail sends only from the signed-in address (or an alias set up in Gmail), so that's the default.
    from: env.MAIL_FROM || `"Povaam" <${user}>`,
  };
}

/**
 * Returns null when there are no settings: features that need email (password reset) then switch
 * themselves off and say so, instead of claiming to send an email that never goes anywhere.
 */
export function createMailer(settings: MailSettings | null, log: FastifyBaseLogger): Mailer | null {
  if (!settings) return null;
  if (settings.transport === 'log') {
    return async (mail) => log.warn({ mail }, 'Email not sent (MAIL_TRANSPORT=log); its contents are logged instead');
  }

  const smtp = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.port === 465, // 465 is TLS from the start; other ports upgrade with STARTTLS
    auth: { user: settings.user, pass: settings.pass },
  });
  // Say at startup whether the login works, so a wrong app password shows in the log straight away.
  smtp.verify().then(
    () => log.info({ host: settings.host, user: settings.user }, 'Email sender ready'),
    (err: Error) => log.error({ host: settings.host, user: settings.user, err: err.message }, 'Email sender cannot sign in'),
  );
  return async (mail) => {
    await smtp.sendMail({ from: settings.from, to: mail.to, subject: mail.subject, text: mail.text });
  };
}
