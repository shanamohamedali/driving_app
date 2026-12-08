import type { FastifyBaseLogger } from 'fastify';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export type Mailer = (mail: Mail) => Promise<void>;

/** How emails go out, from MAIL_TRANSPORT. Only "log" exists so far; Gmail or Brevo comes next. */
export type MailTransport = 'log';

/**
 * Returns null when no transport is set: features that need email (password reset) then switch
 * themselves off and say so, instead of claiming to send an email that never goes anywhere.
 */
export function createMailer(transport: MailTransport | null, log: FastifyBaseLogger): Mailer | null {
  switch (transport) {
    case 'log':
      // Development and testing: the email, code included, goes to the server log instead.
      return async (mail) => log.warn({ mail }, 'Email not sent (MAIL_TRANSPORT=log); its contents are logged instead');
    case null:
      return null;
  }
}
