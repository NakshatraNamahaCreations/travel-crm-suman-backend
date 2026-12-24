// The email a staff member gets when a colleague adds them under Settings → Users & Teams.
//
// The password is always included here, and that is deliberate rather than careless: an admin
// types it into the Add User form, so the person being added has no other way to learn it.
// Without this email someone has to read a password out over WhatsApp, which is worse. The
// amber block asks them to change it, because until they do, anyone with the inbox has the CRM.

import { sendMail, emailEnabled } from './mailer.js';
import { env } from '../config/env.js';
import { esc, row, shell, loginUrl } from './emailLayout.js';

// What the role is called to a human. The stored values are lowercase keys; shown raw they
// read as a database field, and 'accounts' in particular is not what anyone calls the job.
const ROLE_LABELS = {
  admin: 'Admin — full access',
  manager: 'Manager — full access',
  sales: 'Sales',
  operations: 'Operations',
  accounts: 'Accounts & Finance',
  marketing: 'Marketing',
  viewer: 'Viewer (read only)',
};
export const roleLabel = (role) => ROLE_LABELS[role] || role || 'Staff';

/**
 * Tell a newly added staff member how to get in.
 *
 * @param org       the Organization they were added to
 * @param user      the new user ({ name, email, phone, role })
 * @param password  the password the admin set for them — required, or there is no point
 * @param invitedBy the admin who added them ({ name }), named so the email is not a cold open
 * @returns {{ sent: boolean, reason?: string }} — never throws. The user exists either way;
 *          failing the whole request over a mail server would leave the admin thinking the
 *          account was not created, and they would add it again.
 */
export async function sendInviteEmail({ org, user, password, invitedBy } = {}) {
  if (!emailEnabled()) return { sent: false, reason: 'not_configured' };
  if (!user?.email) return { sent: false, reason: 'no_email' };
  if (!password) return { sent: false, reason: 'no_password' };

  const url = loginUrl(env);
  const company = org?.name || 'Travel CRM';
  const by = invitedBy?.name ? ` by ${esc(invitedBy.name)}` : '';

  const rows = [
    row('Company', company),
    row('Name', user.name || ''),
    row('Role', roleLabel(user.role)),
    user.phone ? row('Phone', user.phone) : '',
    row('Sign in at', url),
    row('Email', user.email),
    row('Password', password),
  ].join('');

  const html = shell({
    heading: `You have been added to ${company}`,
    intro: `Hello ${esc(user.name || 'there')}, an account has been created for you${by} on
      ${esc(company)}'s Travel CRM. Here are your sign-in details.`,
    rows,
    ctaUrl: url,
    ctaLabel: 'Sign in',
    warning: `<b>Please change this password after your first sign-in.</b> It was set for you,
      and anyone who sees this email can use it until you do. You can change it under
      <b>Profile &rarr; Change Password</b>.`,
    outro: `If anything here looks wrong — your name, phone number or role — tell whoever added
      you and they can correct it.`,
  });

  try {
    await sendMail({
      to: user.email,
      subject: `Your ${company} Travel CRM account`,
      html,
    });
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: 'send_failed', error: err.message };
  }
}
