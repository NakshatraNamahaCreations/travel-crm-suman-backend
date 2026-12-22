// Emails to Supplier Marketplace suppliers: application received, approved, rejected.
// Each one returns { sent, reason? } and never throws — a mail failure must not undo a
// sign-up or an owner's approve / reject.

import { sendMail, emailEnabled } from './mailer.js';
import { env } from '../config/env.js';
import { esc, row, shell } from './emailLayout.js';

const base = () => String(env.clientUrl || '').replace(/\/+$/, '');
export const supplierLoginUrl = () => `${base()}/supplier/login`;
const typeLabel = (t) => (t === 'transport' ? 'Transport' : 'Hotel');

async function send(to, subject, html) {
  if (!emailEnabled()) return { sent: false, reason: 'not_configured' };
  if (!to) return { sent: false, reason: 'no_email' };
  try {
    await sendMail({ to, subject, html });
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: 'send_failed', error: err.message };
  }
}

export function sendSupplierReceivedEmail(supplier) {
  const html = shell({
    heading: 'We have received your application',
    intro: `Hello ${esc(supplier.contactName || 'there')}, thank you for registering
      ${esc(supplier.businessName)} as a supplier. Our team will check your details and documents.`,
    rows: [
      row('Business', supplier.businessName),
      row('Type', typeLabel(supplier.type)),
      row('Email', supplier.email),
      row('Status', 'Waiting for approval', { muted: true }),
    ].join(''),
    outro: 'We will email you as soon as your account is approved. You can sign in after that.',
  });
  return send(supplier.email, 'Your supplier application has been received', html);
}

export function sendSupplierApprovedEmail(supplier) {
  const url = supplierLoginUrl();
  const html = shell({
    heading: 'Your supplier account is approved',
    intro: `Hello ${esc(supplier.contactName || 'there')}, ${esc(supplier.businessName)} is now approved.
      Sign in and add your ${supplier.type === 'transport' ? 'vehicles, prices and available dates' : 'hotels, rooms, prices and availability'}
      so travel agents can book you.`,
    rows: [
      row('Business', supplier.businessName),
      row('Sign in at', url),
      row('Email', supplier.email),
    ].join(''),
    ctaUrl: url,
    ctaLabel: 'Sign in',
  });
  return send(supplier.email, 'Your supplier account is approved', html);
}

export function sendSupplierRejectedEmail(supplier, reason) {
  const html = shell({
    heading: 'Your supplier application was not approved',
    intro: `Hello ${esc(supplier.contactName || 'there')}, we could not approve ${esc(supplier.businessName)} at this time.`,
    rows: [
      row('Business', supplier.businessName),
      row('Reason', reason || 'Not given', { muted: !reason }),
    ].join(''),
    outro: 'You can sign up again with the same email after fixing the details above.',
  });
  return send(supplier.email, 'Your supplier application was not approved', html);
}
