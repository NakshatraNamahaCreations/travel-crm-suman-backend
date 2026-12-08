import crypto from 'node:crypto';
import { Router } from 'express';
import { EditApproval } from '../models/EditApproval.js';
import { User } from '../models/User.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok } from '../utils/apiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { createNotification } from '../controllers/notification.controller.js';
import { sendMail, emailEnabled } from '../utils/mailer.js';
import { labelFor } from '../middleware/approvalGate.js';

/**
 * Admin approval codes for edits and deletes (the gate is middleware/approvalGate.js).
 *
 *   POST /approvals/request  { action, resource }  → code to every active admin (bell + email)
 *   POST /approvals/verify   { id, code }          → 15-minute grant for that record
 *   GET  /approvals                                 → admin: recent requests
 */
const router = Router();

const CODE_MS = 10 * 60 * 1000; // to type the code
const GRANT_MS = 15 * 60 * 1000; // to finish the edit once approved
const MAX_ATTEMPTS = 5;
const MAX_REQUESTS_PER_10_MIN = 6;
const DAY = 86400000;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

router.post('/request', asyncHandler(async (req, res) => {
  const action = req.body?.action === 'delete' ? 'delete' : 'edit';
  const resource = String(req.body?.resource || '').trim().slice(0, 200);
  if (!/^[a-z-]+(\/[a-f0-9]{24})?$/i.test(resource)) throw ApiError.badRequest('Unknown item');
  if (['admin', 'owner'].includes(req.user.role)) throw ApiError.badRequest('Admins do not need approval');

  const recent = await EditApproval.countDocuments({ requester: req.user._id, createdAt: { $gt: new Date(Date.now() - CODE_MS) } });
  if (recent >= MAX_REQUESTS_PER_10_MIN) throw new ApiError(429, 'Too many requests. Please wait a few minutes before asking again.');

  const admins = await User.find({ role: 'admin', organization: req.user.organization }).select('+isActive name email').lean();
  const active = admins.filter((a) => a.isActive !== false);
  if (!active.length) throw ApiError.badRequest('Your company has no admin to approve this. Please contact support.');

  // A new request replaces any earlier one still waiting for the same thing.
  await EditApproval.updateMany({ requester: req.user._id, resource, action, status: 'pending' }, { $set: { status: 'expired' } });

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const label = await labelFor(resource);
  const row = await EditApproval.create({
    requester: req.user._id,
    action,
    resource,
    label,
    codeHash: sha(code),
    codeExpiresAt: new Date(Date.now() + CODE_MS),
    purgeAt: new Date(Date.now() + DAY),
  });

  const who = req.user.name || req.user.email;
  const verb = action === 'delete' ? 'delete' : 'edit';
  for (const a of active) {
    await createNotification({
      recipient: a._id,
      type: 'approval_request',
      title: `Code ${code}: ${who} wants to ${verb} ${label}`,
      body: `Tell ${who} this code only if you approve. It works for 10 minutes; once used, they can ${verb} ${label} for 15 minutes.`,
      createdBy: req.user._id,
    });
  }
  let emailed = 0;
  if (emailEnabled()) {
    for (const a of active) {
      if (!a.email) continue;
      try {
        await sendMail({
          to: a.email,
          subject: `Approval code ${code}: ${who} wants to ${verb} ${label}`,
          html: `
            <div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:520px;margin:0 auto;color:#0f172a">
              <h2 style="margin:0 0 6px;font-size:20px">Approval needed</h2>
              <p style="margin:0 0 16px;color:#475569;font-size:14px;line-height:22px">
                <b>${esc(who)}</b> (${esc(req.user.role)}) wants to <b>${verb}</b> <b>${esc(label)}</b> in your CRM.
              </p>
              <p style="margin:0 0 16px;padding:16px 0;border-radius:12px;background:#eff6ff;border:1px solid #bfdbfe;text-align:center;font-size:32px;font-weight:800;letter-spacing:10px;color:#1d4ed8">${code}</p>
              <p style="margin:0;color:#475569;font-size:13px;line-height:20px">
                Approve: tell ${esc(who)} this code. It works for 10 minutes; after that they can ${verb} this one item for 15 minutes.<br/>
                Don't approve: simply don't share the code.
              </p>
            </div>`,
        });
        emailed += 1;
      } catch { /* the bell still has it */ }
    }
  }

  return ok(res, {
    id: row._id,
    label,
    action,
    admins: active.map((a) => a.name).filter(Boolean),
    emailed: emailed > 0,
    expiresInSec: CODE_MS / 1000,
  });
}));

router.post('/verify', asyncHandler(async (req, res) => {
  const code = String(req.body?.code || '').replace(/\D/g, '');
  const row = await EditApproval.findOne({ _id: req.body?.id, requester: req.user._id }).select('+codeHash');
  if (!row || row.status !== 'pending' || row.codeExpiresAt < new Date()) {
    throw ApiError.badRequest('This request has expired. Ask your admin again.');
  }
  if (code.length !== 6 || sha(code) !== row.codeHash) {
    row.attempts += 1;
    if (row.attempts >= MAX_ATTEMPTS) row.status = 'expired';
    await row.save();
    const left = MAX_ATTEMPTS - row.attempts;
    throw ApiError.badRequest(left > 0 ? `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Ask your admin again.');
  }
  row.status = 'granted';
  row.grantedAt = new Date();
  row.grantUntil = new Date(Date.now() + GRANT_MS);
  row.purgeAt = new Date(Date.now() + DAY);
  row.codeHash = undefined;
  await row.save();
  return ok(res, { granted: true, resource: row.resource, action: row.action, grantUntil: row.grantUntil });
}));

// Admin: who asked for what, newest first (last 24 hours).
router.get('/', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw ApiError.forbidden('Admins only');
  const rows = await EditApproval.find({}).sort('-createdAt').limit(50).populate('requester', 'name email role').lean();
  return ok(res, rows);
}));

export default router;
