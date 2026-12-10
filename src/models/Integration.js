import crypto from 'crypto';
import mongoose from 'mongoose';
import { tenantPlugin } from '../tenant/tenantPlugin.js';

// A lead-platform connection: Google Ads lead forms, Meta (Facebook / Instagram) page leads,
// or a custom API a landing page or chatbot posts to.
//
// Each row carries its own random `token`, which appears in the webhook URL the agency pastes
// into Google Ads / Meta / their website. The token IS the credential for the public receiver,
// so it is looked up globally (no tenant context) and everything after the lookup runs inside
// the organization the row belongs to.

export const INTEGRATION_TYPES = ['google_ads', 'meta', 'google_sheet'];
// 'api' (Custom API) was removed; kept here only so rows created before then stay readable.
const STORED_TYPES = [...INTEGRATION_TYPES, 'api'];

export const newIntegrationToken = () => crypto.randomBytes(24).toString('hex'); // 48 hex chars
export const newIntegrationSecret = () => crypto.randomBytes(16).toString('hex'); // 32 hex chars

const eventSchema = new mongoose.Schema(
  {
    at: { type: Date, default: Date.now },
    // lead: a query was created · duplicate: merged into an existing query · test: platform
    // test ping (no query) · error: something was received but could not be used.
    kind: { type: String, enum: ['lead', 'duplicate', 'test', 'error'], required: true },
    message: { type: String, trim: true },
    query: { type: mongoose.Schema.Types.ObjectId, ref: 'Query' },
    queryNumber: { type: String, trim: true },
    externalId: { type: String, trim: true },
  },
  { _id: false }
);

const integrationSchema = new mongoose.Schema(
  {
    type: { type: String, enum: STORED_TYPES, required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 500 },
    isActive: { type: Boolean, default: true },

    // Path credential for the public receiver. Unique across the platform (indexed below).
    token: { type: String, required: true, default: newIntegrationToken },

    // Google Ads: the "Key" the agency pastes next to the webhook URL in the lead form.
    // Google echoes it back as `google_key` on every lead, which is how a forged post is told
    // apart from a real one.
    googleKey: { type: String, trim: true, select: false },

    // Meta: the agency's own Meta app (App ID + App Secret). The agency then signs in with
    // Facebook once; we keep a long-lived user token and one token per Page, subscribe each
    // Page to `leadgen`, and register our callback URL on the app ourselves.
    // verifyToken answers Meta's subscription handshake, appSecret verifies
    // X-Hub-Signature-256, and the page tokens fetch the lead's answers (Meta's webhook only
    // carries the lead id).
    meta: {
      appId: { type: String, trim: true },
      appSecret: { type: String, trim: true, select: false },
      // Optional "Facebook Login for Business" configuration id. When set, the login dialog
      // uses it instead of a scope list.
      loginConfigId: { type: String, trim: true },
      verifyToken: { type: String, trim: true },
      userToken: { type: String, trim: true, select: false },
      connectedAs: { type: String, trim: true },
      connectedAt: { type: Date },
      pages: {
        type: [new mongoose.Schema({
          id: { type: String, required: true },
          name: { type: String, trim: true },
          accessToken: { type: String, select: false },
          enabled: { type: Boolean, default: true },
          subscribed: { type: Boolean, default: false },
          error: { type: String, trim: true },
        }, { _id: false })],
        default: [],
      },
      webhookOk: { type: Boolean, default: false },
      webhookError: { type: String, trim: true },
      // Legacy single-page fields from the manual-token flow; still honoured.
      pageAccessToken: { type: String, trim: true, select: false },
      pageId: { type: String, trim: true },
      pageName: { type: String, trim: true },
      lastSyncAt: { type: Date },
      // Conversions API for CRM: where lead quality marks are sent back to Meta.
      datasetId: { type: String, trim: true },
      capiToken: { type: String, trim: true, select: false },
    },

    // Google Sheet / Drive file: a link the company shares ("Anyone with the link can view").
    // The sheet is read every few seconds and each new row becomes a lead. See utils/sheetSync.js.
    sheet: {
      url: { type: String, trim: true }, // as pasted
      fetchUrl: { type: String, trim: true }, // the CSV / download address derived from it
      kind: { type: String, enum: ['sheets', 'published', 'drive'] },
      lastSyncAt: { type: Date },
      lastRowCount: { type: Number },
      lastError: { type: String, trim: true },
      headers: { type: [String], default: undefined },
      // The last read that found new rows: how many became leads, were added to an existing lead
      // (same phone / email), or were skipped (no phone or email).
      lastChange: {
        at: { type: Date },
        created: { type: Number },
        merged: { type: Number },
        failed: { type: Number },
        error: { type: String },
      },
      // Short hashes of rows already handled (imported, merged, or skipped on purpose), so a row
      // is only ever turned into a lead once however often the sheet is read.
      seen: { type: [String], select: false, default: undefined },
    },

    // Applied to every lead this integration creates.
    defaults: {
      destination: { type: mongoose.Schema.Types.ObjectId, ref: 'Destination' },
      // Set: every lead goes straight to this person and auto-assignment is skipped.
      owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      nights: { type: Number, min: 0, max: 60 },
    },

    stats: {
      leads: { type: Number, default: 0 },
      duplicates: { type: Number, default: 0 },
      errors: { type: Number, default: 0 },
      lastLeadAt: { type: Date },
      lastEventAt: { type: Date },
    },
    // Newest first, capped at 25 — enough for "is it working?" without a separate log table.
    events: { type: [eventSchema], default: [] },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

integrationSchema.index({ token: 1 }, { unique: true });
integrationSchema.index({ organization: 1, type: 1 });
integrationSchema.plugin(tenantPlugin);

/** Records one receiver outcome: bumps the counters and prepends to the capped event list. */
integrationSchema.statics.record = function record(id, event, inc = {}) {
  const now = new Date();
  const $inc = {};
  if (event.kind === 'lead') $inc['stats.leads'] = 1;
  if (event.kind === 'duplicate') $inc['stats.duplicates'] = 1;
  if (event.kind === 'error') $inc['stats.errors'] = 1;
  Object.assign($inc, inc);
  const $set = { 'stats.lastEventAt': now };
  if (event.kind === 'lead') $set['stats.lastLeadAt'] = now;
  return this.updateOne(
    { _id: id },
    {
      ...(Object.keys($inc).length ? { $inc } : {}),
      $set,
      $push: { events: { $each: [{ ...event, at: now }], $position: 0, $slice: 25 } },
    }
  ).setOptions({ skipTenant: true });
};

export const Integration = mongoose.model('Integration', integrationSchema);
