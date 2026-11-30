// The email a new company's first admin gets.
//
// Without it, a company created for someone — by the platform owner, or by a colleague paying
// for a plan — exists with nobody knowing it is there or how to get in.
//
// About the password: it is included ONLY when the admin has no other way to learn it, which
// means a company the platform owner set up and chose a password for. Someone who signed
// themselves up chose their own password a minute ago; mailing it back teaches them nothing
// and leaves it sitting in an inbox forever, where a later breach of that mailbox is a breach
// of the CRM. The email says "the password you chose" instead.

import { sendMail, emailEnabled } from './mailer.js';
import { env } from '../config/env.js';
import { esc, row, shell, loginUrl } from './emailLayout.js';

/**
 * Tell a new admin their company is ready.
 *
 * @param org       the Organization
 * @param admin     the first admin user ({ name, email })
 * @param planName  what they are on, if anything
 * @param password  the password to repeat back, if any
 * @param temporary true when someone else chose that password (owner-created company), false
 *                  when the admin chose it themselves at signup. It only changes the wording:
 *                  telling someone to change a password they just picked is noise, but a
 *                  password picked FOR them has to be changed.
 * @returns {{ sent: boolean, reason?: string }} — never throws; a company that exists must not
 *          be undone because a mail server was down.
 */
export async function sendWelcomeEmail({
  org, admin, planName, password = null, temporary = true,
} = {}) {
  if (!emailEnabled()) return { sent: false, reason: 'not_configured' };
  if (!admin?.email) return { sent: false, reason: 'no_email' };

  const url = loginUrl(env);
  const company = org?.name || 'your company';

  const rows = [
    row('Company', company),
    admin.name ? row('Name', admin.name) : '',
    row('Role', 'Admin — full access'),
    planName ? row('Plan', planName) : '',
    row('Sign in at', url),
    row('Email', admin.email),
    // eslint-disable-next-line no-nested-ternary
    password
      ? row(temporary ? 'Temporary password' : 'Password', password)
      : row('Password', 'The one you chose when you signed up', { muted: true }),
  ].join('');

  const html = shell({
    heading: `${company} is ready`,
    intro: `Hello ${esc(admin.name || 'there')}, your Travel CRM account has been set up. Here is
      everything you need to sign in.`,
    rows,
    ctaUrl: url,
    ctaLabel: 'Sign in',
    // eslint-disable-next-line no-nested-ternary
    warning: !password
      ? null
      : temporary
        ? `<b>Please change this password after your first sign-in.</b> It was set for you, and
           anyone who sees this email can use it until you do.`
        : `<b>Your password is in this email.</b> Keep it somewhere safe, or change it after
           signing in under <b>Profile &rarr; Change Password</b> — anyone who reads this inbox
           can use it until you do.`,
    outro: `Next, add your logo and company details under <b>Settings &rarr; Organization
      Profile</b>, then invite your team under <b>Settings &rarr; Users &amp; Teams</b>.`,
  });

  try {
    await sendMail({ to: admin.email, subject: `${company} is ready on Travel CRM`, html });
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: 'send_failed', error: err.message };
  }
}
