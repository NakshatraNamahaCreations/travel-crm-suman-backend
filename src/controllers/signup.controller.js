// Self-serve signup: a travel agency creates its own company by paying for a plan.
//
// Until now only the platform owner could create a company. The order of events matters here —
// nothing is written to the tenant tables until Razorpay confirms the money, so an abandoned
// checkout leaves no half-built company sitting on a name, and no one gets a working login
// they did not pay for.
//
//   1. order    — validate, hash the password, create a Razorpay order, remember the attempt
//   2. checkout — the browser pays, in Razorpay's widget
//   3. verify   — the browser returns the ids; the signature proves it was really paid
//   4. webhook  — Razorpay says the same thing independently, for the browser that was closed
//
// Steps 3 and 4 both end at the same function, which creates the company exactly once.

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PendingSignup } from '../models/PendingSignup.js';
import { Organization } from '../models/Organization.js';
import { OrgProfile } from '../models/OrgProfile.js';
import { User } from '../models/User.js';
import { Plan } from '../models/Plan.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created } from '../utils/apiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { signToken, setAuthCookie } from '../utils/token.js';
import { planModules } from '../config/modules.js';
import { sendWelcomeEmail } from '../utils/welcomeEmail.js';
import { seedMasterData } from '../seed/masterData.js';
import {
  razorpayEnabled, createOrder, verifyPaymentSignature, verifyWebhookSignature, toPaise,
} from '../utils/razorpay.js';

/** Which way a signup can be completed right now. */
export const signupMode = () => (razorpayEnabled() ? 'razorpay' : 'off');
export const signupEnabled = () => signupMode() !== 'off';

// GET /api/public/signup/config — does the front end have a checkout to open?
export const signupConfig = asyncHandler(async (req, res) =>
  ok(res, {
    enabled: signupEnabled(),
    mode: signupMode(),
    // Only of use to the checkout widget, and only in razorpay mode.
    keyId: signupMode() === 'razorpay' ? env.razorpay.keyId : null,
  }));

// POST /api/public/signup/order
export const startSignup = asyncHandler(async (req, res) => {
  if (!signupEnabled()) throw ApiError.badRequest('Online signup is not available yet');

  const companyName = String(req.body?.companyName || '').trim();
  const adminName = String(req.body?.adminName || '').trim();
  const adminEmail = String(req.body?.adminEmail || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const planId = req.body?.planId;

  if (!companyName) throw ApiError.badRequest('Company name is required');
  if (!adminName) throw ApiError.badRequest('Your name is required');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail)) throw ApiError.badRequest('A valid email is required');
  if (password.length < 8) throw ApiError.badRequest('Password must be at least 8 characters');

  // Checked before taking money, so nobody pays for a company that cannot be created.
  if (await User.findOne({ email: adminEmail })) throw ApiError.conflict('That email is already registered');
  if (await Organization.findOne({ name: companyName })) {
    throw ApiError.conflict('A company with this name already exists');
  }

  const plan = await Plan.findById(planId);
  if (!plan || plan.isActive === false) throw ApiError.badRequest('Pick a plan to continue');
  // The price comes from the plan, never from the request body.
  const amount = toPaise(plan.price);
  if (amount <= 0) throw ApiError.badRequest('That plan has no price set — please contact support');

  const order = await createOrder({
    amountPaise: amount,
    receipt: `signup_${Date.now()}`,
    notes: { companyName, adminEmail, plan: plan.name },
  });

  await PendingSignup.create({
    companyName,
    adminName,
    adminEmail,
    // Hashed now: this row outlives an abandoned checkout.
    passwordHash: await bcrypt.hash(password, 10),
    // Repeated back in the welcome email, then wiped. See the model for the trade-off.
    passwordPlain: password,
    plan: plan._id,
    planName: plan.name,
    amount,
    currency: order.currency || 'INR',
    orderId: order.id,
  });

  return created(res, {
    mode: 'razorpay',
    orderId: order.id,
    amount,
    currency: order.currency || 'INR',
    keyId: env.razorpay.keyId,
    planName: plan.name,
    companyName,
    adminName,
    adminEmail,
  });
});

// How long one caller may hold the right to build a company before another may take over
// (a server restart mid-build would otherwise leave the signup stuck forever).
const CLAIM_TTL_MS = 2 * 60 * 1000;
// How long the second caller waits for the first to finish before giving up.
const WAIT_FOR_BUILD_MS = 45 * 1000;

/**
 * Turn a paid attempt into a real company. Called from both the browser callback and the
 * webhook, which usually arrive within a second of each other. Only one of them builds the
 * company: each first tries to claim the row, the winner builds, and the other waits for the
 * winner to finish and returns that same company. Without the claim both tried to create it,
 * the second hit the unique company name, and the browser showed an error even though the
 * company had been created.
 */
async function completeSignup(pending, paymentId) {
  if (pending.organization) return Organization.findById(pending.organization);

  const claimed = await PendingSignup.findOneAndUpdate(
    {
      _id: pending._id,
      organization: null,
      $or: [{ completingAt: null }, { completingAt: { $lt: new Date(Date.now() - CLAIM_TTL_MS) } }],
    },
    { $set: { completingAt: new Date() } },
    { new: true }
  );
  if (!claimed) return waitForCompany(pending._id);

  try {
    return await buildCompany(pending, paymentId);
  } finally {
    // Done or failed, the claim is released: on success `organization` now blocks any rebuild,
    // on failure a retry (Razorpay re-sends the webhook) may try again.
    await PendingSignup.updateOne({ _id: pending._id }, { $unset: { completingAt: 1 } }).catch(() => {});
  }
}

/** The other caller is building this company right now: wait for it and return the result. */
async function waitForCompany(pendingId) {
  const until = Date.now() + WAIT_FOR_BUILD_MS;
  while (Date.now() < until) {
    const row = await PendingSignup.findById(pendingId).select('organization status failureReason').lean();
    if (row?.organization) return Organization.findById(row.organization);
    if (row?.status === 'failed') {
      throw ApiError.badRequest(`Your payment was received but the company could not be set up: ${row.failureReason || 'unknown error'}. Please contact support.`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new ApiError(503, 'Your payment was received and your company is still being set up. Please sign in in a minute.');
}

async function buildCompany(pending, paymentId) {
  const plan = await Plan.findById(pending.plan);
  const months = plan?.durationMonths || 1;
  const expiresAt = new Date();
  expiresAt.setMonth(expiresAt.getMonth() + months);

  const org = await Organization.create({
    name: pending.companyName,
    subscription: {
      plan: plan?._id,
      planName: plan?.name || pending.planName,
      modules: plan ? planModules(plan) : undefined,
      // Paid for, so it runs from today for as long as the plan lasts.
      expiresAt,
    },
  });

  try {
    const admin = await User.create({
      name: pending.adminName,
      email: pending.adminEmail,
      // A throwaway, replaced below. The password the visitor chose was hashed when they
      // started checkout and must not be hashed a second time, which is what passing it here
      // would do — User.pre('save') hashes any modified password.
      password: crypto.randomUUID(),
      role: 'admin',
      organization: org._id,
    });
    // Set straight on the document, past the save hook, so the stored hash is the one made
    // from what they actually typed.
    await User.updateOne({ _id: admin._id }, { $set: { password: pending.passwordHash } });
    await OrgProfile.getFor(org._id);
    await seedMasterData(org._id);
  } catch (err) {
    // A company nobody can log into is worse than none: undo it so the name and the email are
    // free and the payment can be sorted out by hand.
    await Organization.deleteOne({ _id: org._id }).catch(() => {});
    await OrgProfile.deleteOne({ organization: org._id }).catch(() => {});
    pending.status = 'failed';
    pending.failureReason = err.message;
    await pending.save().catch(() => {});
    throw err;
  }

  const typedPassword = pending.passwordPlain || null;

  pending.organization = org._id;
  pending.paymentId = paymentId || pending.paymentId;
  pending.status = 'completed';
  // Read above, gone now: the row keeps the hash and the payment record, not the password.
  pending.set('passwordPlain', undefined);
  await pending.save();

  // Their company exists whether or not this lands, so it is awaited for the log but never
  // allowed to throw. The password is repeated back because the signup is meant to hand over
  // every detail; `temporary: false` because they chose it themselves, so the email asks them
  // to keep it safe rather than telling them someone else picked it.
  const mail = await sendWelcomeEmail({
    org,
    admin: { name: pending.adminName, email: pending.adminEmail },
    planName: plan?.name || pending.planName,
    password: typedPassword,
    temporary: false,
  });
  if (!mail.sent && mail.reason !== 'not_configured') {
    // eslint-disable-next-line no-console
    console.warn(`[signup] welcome email to ${pending.adminEmail} not sent: ${mail.reason}`);
  }
  return org;
}

// POST /api/public/signup/verify — the browser came back from checkout.
export const verifySignup = asyncHandler(async (req, res) => {
  const orderId = String(req.body?.razorpay_order_id || '');
  const paymentId = String(req.body?.razorpay_payment_id || '');
  const signature = String(req.body?.razorpay_signature || '');

  if (!verifyPaymentSignature({ orderId, paymentId, signature })) {
    // Either a mangled callback or someone inventing one. Both get the same answer.
    throw ApiError.badRequest('That payment could not be verified');
  }

  const pending = await PendingSignup.findOne({ orderId }).select('+passwordPlain');
  if (!pending) throw ApiError.notFound('We could not find that signup');

  const org = await completeSignup(pending, paymentId);
  const admin = await User.findOne({ email: pending.adminEmail });

  // Signed straight in — having just paid and set a password, being shown a login form reads
  // as "did that work?".
  const token = signToken(admin);
  setAuthCookie(res, token);
  return created(res, {
    organization: { _id: org._id, name: org.name },
    user: admin.toJSON(),
    token,
  });
});

// POST /api/public/signup/razorpay-webhook — Razorpay telling us independently.
export const razorpayWebhook = asyncHandler(async (req, res) => {
  const signature = req.get('x-razorpay-signature');
  // req.rawBody is captured by the JSON parser's verify hook — the digest is over the bytes
  // as sent, not over a re-serialised copy.
  if (!verifyWebhookSignature({ rawBody: req.rawBody, signature })) {
    throw ApiError.badRequest('Invalid webhook signature');
  }

  const event = req.body?.event;
  const payment = req.body?.payload?.payment?.entity;
  // Always 200 for anything else: a webhook we do not act on is not an error, and Razorpay
  // retries what it thinks failed.
  if (event !== 'payment.captured' || !payment?.order_id) return ok(res, { ignored: true });

  const pending = await PendingSignup.findOne({ orderId: payment.order_id }).select('+passwordPlain');
  if (!pending) return ok(res, { ignored: true });

  if (pending.status === 'created') { pending.status = 'paid'; await pending.save(); }
  await completeSignup(pending, payment.id);
  return ok(res, { completed: true });
});

// GET /api/public/signup/status/:orderId — what the browser polls if it lost the callback.
export const signupStatus = asyncHandler(async (req, res) => {
  const pending = await PendingSignup.findOne({ orderId: req.params.orderId })
    .select('status companyName adminEmail organization')
    .lean();
  if (!pending) throw ApiError.notFound('We could not find that signup');
  return ok(res, {
    status: pending.status,
    companyName: pending.companyName,
    ready: !!pending.organization,
  });
});
