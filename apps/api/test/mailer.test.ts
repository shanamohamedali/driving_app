import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { createMailer, mailSettingsFromEnv } from '../src/lib/mailer.ts';

const quietLog = { info() {}, warn() {}, error() {} } as never;

test('mail settings: log in development, off in production, Gmail by default for smtp', () => {
  assert.deepEqual(mailSettingsFromEnv({}, false), { transport: 'log' });
  assert.equal(mailSettingsFromEnv({}, true), null);

  const gmail = mailSettingsFromEnv({ MAIL_TRANSPORT: 'smtp', SMTP_USER: 'povaam@gmail.com', SMTP_PASS: 'abcd efgh ijkl mnop' }, true);
  assert.deepEqual(gmail, {
    transport: 'smtp',
    host: 'smtp.gmail.com',
    port: 465,
    user: 'povaam@gmail.com',
    pass: 'abcdefghijklmnop', // the spaces Google shows are dropped
    from: '"Povaam" <povaam@gmail.com>',
  });

  assert.throws(() => mailSettingsFromEnv({ MAIL_TRANSPORT: 'smtp', SMTP_USER: 'povaam@gmail.com' }, true), /SMTP_PASS/);
  assert.throws(() => mailSettingsFromEnv({ MAIL_TRANSPORT: 'pigeon' }, true), /Unknown MAIL_TRANSPORT/);
});

test('the smtp sender signs in and delivers the email', async () => {
  // A minimal SMTP server that accepts any login and records what it is sent.
  const received: { auth?: string; from?: string; to?: string; data: string } = { data: '' };
  const server = createServer((socket) => {
    let inData = false;
    let buffer = '';
    socket.write('220 test ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let end;
      while ((end = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            socket.write('250 queued\r\n');
          } else received.data += line + '\n';
        } else if (/^EHLO/i.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^AUTH PLAIN/i.test(line)) {
          received.auth = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString();
          socket.write('235 ok\r\n');
        } else if (/^MAIL FROM/i.test(line)) {
          received.from = line;
          socket.write('250 ok\r\n');
        } else if (/^RCPT TO/i.test(line)) {
          received.to = line;
          socket.write('250 ok\r\n');
        } else if (/^DATA/i.test(line)) {
          inData = true;
          socket.write('354 go\r\n');
        } else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const settings = mailSettingsFromEnv(
      { MAIL_TRANSPORT: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_USER: 'povaam@example.com', SMTP_PASS: 'secret' },
      true,
    );
    const send = createMailer(settings, quietLog)!;
    await send({ to: 'ravi@example.com', subject: 'Your Povaam code: 123456', text: 'Your Povaam code is 123456' });

    assert.equal(received.auth, '\0povaam@example.com\0secret');
    assert.match(received.from!, /<povaam@example\.com>/);
    assert.match(received.to!, /<ravi@example\.com>/);
    assert.match(received.data, /Subject: Your Povaam code: 123456/);
    assert.match(received.data, /Your Povaam code is 123456/);
  } finally {
    server.close();
  }
});
