import { env } from '../src/config/env.js';
import { transport } from '../src/lib/mailer.js';

/** npm run mail:check -- you@example.com: sends a test email with the SMTP settings in .env. */

const HINTS = {
  EAUTH: 'The mail server refused SMTP_USER or SMTP_PASS. Gmail needs an app password, not your usual one.',
  EDNS: 'SMTP_HOST was not found. Check its spelling.',
  ECONNECTION: 'Nothing answered at SMTP_HOST and SMTP_PORT.',
  ESOCKET: 'Nothing answered at SMTP_HOST and SMTP_PORT.',
  ETIMEDOUT: 'Nothing answered at SMTP_HOST and SMTP_PORT. A firewall may be blocking it.',
};

const to = process.argv[2];
if (!to) {
  console.error('Say where to send it: npm run mail:check -- you@example.com');
  process.exitCode = 1;
} else if (!transport) {
  console.error('SMTP_HOST is not set in .env, so no email is sent.');
  process.exitCode = 1;
} else {
  try {
    await transport.sendMail({
      from: env.mail.from,
      to,
      subject: 'HMS Evolve test email',
      text: 'Email works. Password reset links will reach people.',
    });
    console.log(`Sent to ${to}. If it doesn't arrive, look in the spam folder.`);
  } catch (error) {
    console.error(`Not sent: ${error.message}`);
    if (HINTS[error.code]) console.error(HINTS[error.code]);
    process.exitCode = 1;
  }
  transport.close();
}
