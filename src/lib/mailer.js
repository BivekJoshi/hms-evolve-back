import nodemailer from 'nodemailer';
import { env } from '../config/env.js';

const { host, port, user, pass, from } = env.mail;

/** The mail server's connection; null without SMTP settings. */
export const transport = host
  ? nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: user ? { user, pass } : undefined,
      // One connection, reused. A mail server that doesn't answer is given up on quickly.
      pool: true,
      maxConnections: 1,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    })
  : null;

// Mail hosts block an address after a few refused logins, so one refusal stops
// sending for an hour instead of trying the same wrong password for every email.
const PAUSE_MS = 60 * 60 * 1000;
let pausedUntil = 0;

/**
 * Send a plain-text email. Never throws: whatever the email announces has
 * already happened, so a mail problem is logged and the request still succeeds.
 * In development without SMTP settings the email is printed instead.
 */
export async function sendMail({ to, subject, text }) {
  if (!transport) {
    if (env.isProd) console.error(`Email not sent ("${subject}"): SMTP_HOST is not set.`);
    else console.log(`\n--- Email to ${to}: ${subject}\n${text}\n---\n`);
    return;
  }
  if (Date.now() < pausedUntil) {
    console.error(`Email not sent ("${subject}"): paused because the mail server refused the login.`);
    return;
  }
  try {
    await transport.sendMail({ from, to, subject, text });
  } catch (error) {
    if (error.code === 'EAUTH') pausedUntil = Date.now() + PAUSE_MS;
    console.error(`Email not sent ("${subject}"): ${error.message}`);
  }
}
