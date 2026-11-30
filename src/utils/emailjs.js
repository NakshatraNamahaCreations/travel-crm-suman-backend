// EmailJS transport — https://www.emailjs.com/docs/rest-api/send/
//
// EmailJS was built for browsers, where the template lives in their dashboard and the page only
// supplies values. Called from a server it is the same endpoint plus the private key, which is
// what `accessToken` below is. Two things have to be true in the EmailJS dashboard or every
// send fails with a 403:
//
//   Account -> Security -> "Allow EmailJS API for non-browser applications"  must be ON
//   a template must exist whose To/Subject/Content read the params this file sends
//
// No SDK: @emailjs/nodejs is a thin wrapper over this one POST, and Node 18+ has fetch.

import { env } from '../config/env.js';

const ENDPOINT = 'https://api.emailjs.com/api/v1.0/email/send';

export function emailjsEnabled() {
  const c = env.emailjs;
  return !!(c.serviceId && c.templateId && c.publicKey && c.privateKey);
}

// EmailJS rejects more than one request per second per account. Signups arrive one at a time,
// but a webhook and a browser callback landing together would be two in the same millisecond,
// so sends are queued behind each other rather than racing into a 429.
let chain = Promise.resolve();
const MIN_GAP_MS = 1100;
let lastSentAt = 0;

function queued(fn) {
  const run = chain.then(async () => {
    const wait = lastSentAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    try {
      return await fn();
    } finally {
      lastSentAt = Date.now();
    }
  });
  // Keep the chain alive even when this send threw, or one failure stops every later send.
  chain = run.catch(() => {});
  return run;
}

/**
 * Send one email through EmailJS.
 *
 * The template params are deliberately generic, so a single dashboard template carries every
 * email the app sends instead of needing one template per message:
 *
 *   to_email      who it goes to      -> put in the template's "To Email" field
 *   subject       the subject line    -> put in the template's "Subject" field
 *   message_html  the whole body      -> put in Content as {{{message_html}}} (THREE braces;
 *                                        two braces escapes the tags and mails out the source)
 *
 * @returns the EmailJS response text ('OK')
 * @throws  on a non-2xx, with EmailJS's own message — they are specific and worth surfacing
 */
export async function sendViaEmailjs({ to, subject, html, params = {} }) {
  if (!emailjsEnabled()) {
    const err = new Error('EmailJS is not configured. Set EMAILJS_SERVICE_ID / EMAILJS_TEMPLATE_ID / EMAILJS_PUBLIC_KEY / EMAILJS_PRIVATE_KEY in server/.env');
    err.statusCode = 400;
    throw err;
  }
  if (!to) throw new Error('EmailJS: no recipient');

  const body = {
    service_id: env.emailjs.serviceId,
    template_id: env.emailjs.templateId,
    user_id: env.emailjs.publicKey,
    accessToken: env.emailjs.privateKey,
    template_params: {
      to_email: to,
      // EmailJS's starter templates ship with {{email}} in the To field. Sending both names
      // means the template works whether that was left alone or changed to {{to_email}},
      // instead of silently mailing nobody because one field said something else.
      email: to,
      subject: subject || '',
      message_html: html || '',
      ...params,
    },
  };

  return queued(async () => {
    // A hung EmailJS must not hold a signup request open forever.
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });

    const text = await res.text().catch(() => '');
    if (!res.ok) {
      // 403 here is almost always the non-browser setting being off, so say so rather than
      // leaving someone to read a bare status code.
      const hint = res.status === 403
        ? ' — turn on Account → Security → "Allow EmailJS API for non-browser applications"'
        : '';
      throw new Error(`EmailJS ${res.status}: ${text || res.statusText}${hint}`);
    }
    return text || 'OK';
  });
}
