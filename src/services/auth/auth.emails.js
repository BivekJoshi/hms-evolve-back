import { env } from '../../config/env.js';
import { sendMail } from '../../lib/mailer.js';

/** Account emails. Plain text, so they read the same everywhere. sendMail never throws. */

export function sendPasswordResetEmail(user, token, minutes) {
  // After the #, the token is never sent to a server, so it stays out of access logs.
  const link = `${env.clientUrl}/reset-password#${token}`;
  return sendMail({
    to: user.email,
    subject: 'Reset your HMS Evolve password',
    text: [
      `Hello ${user.name},`,
      `Open this link to set a new password. It works once, for ${minutes} minutes:`,
      link,
      "If you didn't ask for this, ignore this email. Your password has not changed.",
    ].join('\n\n'),
  });
}

export function sendPasswordChangedEmail(user) {
  return sendMail({
    to: user.email,
    subject: 'Your HMS Evolve password was changed',
    text: [
      `Hello ${user.name},`,
      'Your password was just changed, and your other devices were signed out.',
      `If this wasn't you, reset it now: ${env.clientUrl}/forgot-password`,
    ].join('\n\n'),
  });
}

export function sendTwoStepEmail(user, isOn) {
  return sendMail({
    to: user.email,
    subject: `Two-step sign-in is ${isOn ? 'on' : 'off'} for your HMS Evolve account`,
    text: [
      `Hello ${user.name},`,
      isOn ? 'From now on, signing in also needs a code from your phone. Keep your recovery codes somewhere safe.' : 'Signing in now needs only your password. You can turn the second step on again on your account page.',
      `If you didn't expect this, tell your admin and change your password: ${env.clientUrl}/forgot-password`,
    ].join('\n\n'),
  });
}
