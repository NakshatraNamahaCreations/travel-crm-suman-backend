// Razorpay, over its REST API.
//
// No SDK: the two calls this needs are an authenticated POST and an HMAC check, and a
// dependency that wraps those is a dependency to keep patched for no gain.
//
// The secret never leaves this file. The browser is given the key id and an order id, which is
// all the checkout widget needs; the amount is read from the plan here, so a visitor editing
// the request cannot buy a year for a rupee.

import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

const API = 'https://api.razorpay.com/v1';

export const razorpayEnabled = () => !!(env.razorpay?.keyId && env.razorpay?.keySecret);

const auth = () =>
  `Basic ${Buffer.from(`${env.razorpay.keyId}:${env.razorpay.keySecret}`).toString('base64')}`;

/**
 * Create an order to pay against.
 * @param amountPaise  integer paise — Razorpay rejects decimals
 * @param receipt      our own reference, echoed back on the payment
 */
export async function createOrder({ amountPaise, currency = 'INR', receipt, notes }) {
  if (!razorpayEnabled()) throw ApiError.badRequest('Online payment is not configured');
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw ApiError.badRequest('That plan has no price to charge');
  }

  const res = await fetch(`${API}/orders`, {
    method: 'POST',
    headers: { Authorization: auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount: amountPaise, currency, receipt, notes, payment_capture: 1 }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Razorpay's own wording is the useful part — "amount must be atleast INR 1.00" tells the
    // operator what to fix, where "payment failed" does not.
    throw ApiError.badGateway(body?.error?.description || `Could not start the payment (${res.status})`);
  }
  return body;
}

/**
 * Is this callback really from Razorpay, for this order?
 *
 * The browser hands back the ids after checkout, and a browser can say anything. The signature
 * is HMAC-SHA256 of "<order_id>|<payment_id>" under the key secret, so only someone holding
 * the secret could have produced it.
 */
export function verifyPaymentSignature({ orderId, paymentId, signature }) {
  if (!razorpayEnabled() || !orderId || !paymentId || !signature) return false;
  const expected = crypto
    .createHmac('sha256', env.razorpay.keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  // Compared in constant time: a plain === leaks, through how long it takes to fail, how much
  // of a guessed signature was right.
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Is this webhook really from Razorpay?
 *
 * Signed with the webhook secret (set in the Razorpay dashboard) over the RAW body — the bytes
 * as sent, because re-serialising the parsed JSON can reorder keys and change the digest.
 */
export function verifyWebhookSignature({ rawBody, signature }) {
  const secret = env.razorpay?.webhookSecret;
  if (!secret || !rawBody || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Rupees to the paise Razorpay counts in, without the floating-point drift of `* 100`. */
export const toPaise = (rupees) => Math.round(Number(rupees || 0) * 100);
