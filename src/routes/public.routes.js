// What a visitor can see before they have an account.
//
// Everything else in this API needs a signed-in user. The landing page needs the plans and
// their prices, so this is the one place that answers without a token — and so it returns only
// what belongs on a price list: no module internals, no record of who is on which plan.

import { Router } from 'express';
import { Plan } from '../models/Plan.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok } from '../utils/apiResponse.js';
import {
  signupConfig, startSignup, verifySignup, razorpayWebhook, signupStatus, completeDemoSignup,
} from '../controllers/signup.controller.js';

const router = Router();

// GET /api/public/plans — the price list behind the landing page.
router.get('/plans', asyncHandler(async (req, res) => {
  const plans = await Plan.find({ isActive: { $ne: false } }).sort('price').lean();
  return ok(res, plans.map((p) => ({
    _id: p._id,
    name: p.name,
    price: p.price || 0,
    durationMonths: p.durationMonths || 1,
    description: p.description || '',
    // How many of the CRM's areas the plan opens. The names of the modules a company does not
    // get are nobody's business until they are a customer.
    moduleCount: Array.isArray(p.modules) ? p.modules.length : null,
  })));
}));

// ---- self-serve signup ----
// A visitor creating their own company. Nothing is written to the tenant tables until
// Razorpay confirms the payment; see controllers/signup.controller.js for the order of events.
router.get('/signup/config', signupConfig);
router.post('/signup/order', startSignup);
router.post('/signup/verify', verifySignup);
// Demo mode only — guarded inside the handler, not here, so the flag alone closes it.
router.post('/signup/complete-demo', completeDemoSignup);
router.get('/signup/status/:orderId', signupStatus);
// Razorpay's own callback, verified by its webhook signature rather than by a session.
router.post('/signup/razorpay-webhook', razorpayWebhook);

export default router;
