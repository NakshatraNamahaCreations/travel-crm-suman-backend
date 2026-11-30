import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { emailjsEnabled, sendViaEmailjs } from './emailjs.js';

let transporter = null;

export function smtpEnabled() {
  return !!(env.email.host && env.email.user);
}

/** Is there any way at all to send mail right now? */
export function emailEnabled() {
  return smtpEnabled() || emailjsEnabled();
}

/**
 * Which transport a given message goes over.
 *
 * EMAIL_PROVIDER decides when it is set; otherwise EmailJS is preferred when configured and
 * SMTP is the fallback. Attachments are the one override: the EmailJS REST API has no way to
 * carry a file, so a quotation PDF goes over SMTP no matter what the setting says. Without
 * that, switching the provider would have quietly started mailing quotes with the PDF missing.
 */
export function transportFor({ attachments } = {}) {
  const hasFiles = Array.isArray(attachments) && attachments.length > 0;
  if (hasFiles) return smtpEnabled() ? 'smtp' : null;

  const want = env.email.provider;
  if (want === 'emailjs') return emailjsEnabled() ? 'emailjs' : (smtpEnabled() ? 'smtp' : null);
  if (want === 'smtp') return smtpEnabled() ? 'smtp' : (emailjsEnabled() ? 'emailjs' : null);

  if (emailjsEnabled()) return 'emailjs';
  return smtpEnabled() ? 'smtp' : null;
}

function getTransport() {
  if (!smtpEnabled()) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.email.host,
      port: env.email.port,
      secure: env.email.secure,
      auth: { user: env.email.user, pass: env.email.pass },
    });
  }
  return transporter;
}

export async function sendMail({ to, subject, html, attachments }) {
  const via = transportFor({ attachments });

  if (via === 'emailjs') {
    return sendViaEmailjs({ to, subject, html });
  }

  if (via === 'smtp') {
    return getTransport().sendMail({ from: env.email.from, to, subject, html, attachments });
  }

  const needsSmtp = Array.isArray(attachments) && attachments.length > 0;
  const err = new Error(needsSmtp
    // Specific on purpose: "email is not configured" is misleading when EmailJS is working
    // fine and the only problem is that this particular message has a file on it.
    ? 'This email has an attachment, which needs SMTP. Set EMAIL_HOST / EMAIL_USER / EMAIL_PASS in server/.env (EmailJS cannot send attachments).'
    : 'Email is not configured. Set either the EMAILJS_* keys or EMAIL_HOST / EMAIL_USER / EMAIL_PASS in server/.env');
  err.statusCode = 400;
  throw err;
}
