import mongoose from 'mongoose';
import { Integration, INTEGRATION_TYPES, newIntegrationToken, newIntegrationSecret } from '../models/Integration.js';
import { Query } from '../models/Query.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created, paginate } from '../utils/apiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { loginDialogUrl, subscribePageToLeads } from '../utils/metaGraph.js';
import {
  makeOAuthState, metaRedirectUri, panelOrigin, refreshMetaPages,
} from '../utils/metaConnect.js';
import { syncMetaIntegration } from '../utils/metaSync.js';

// Settings side of lead-platform integrations (Leads › Integrations). Runs inside the tenant
// wall, so every query below is scoped to the caller's organization by the tenant plugin.

const LABELS = { google_ads: 'Google Ads Lead Form', meta: 'Meta (FB/Insta) Page Leads', api: 'API Integration' };
const DAY = 86400000;

const isLocalBase = () => /\/\/(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.)/.test(env.publicBaseUrl);

/** What the settings page needs: URLs to paste, secrets the agency must copy, never the
 *  secrets the agency typed in or the tokens Facebook gave us (those come back as flags). */
function shape(doc, { withSecrets = false } = {}) {
  const d = doc.toObject ? doc.toObject() : doc;
  const base = `${env.publicBaseUrl}/api/public/integrations`;
  const out = {
    _id: d._id,
    type: d.type,
    typeLabel: LABELS[d.type],
    name: d.name,
    description: d.description || '',
    isActive: d.isActive,
    defaults: d.defaults || {},
    stats: d.stats || {},
    events: d.events || [],
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    publicBaseIsLocal: isLocalBase(),
  };
  if (d.type === 'google_ads') {
    out.webhookUrl = `${base}/google/${d.token}`;
    if (withSecrets) out.googleKey = d.googleKey;
  }
  if (d.type === 'meta') {
    const m = d.meta || {};
    out.webhookUrl = `${base}/meta/${d.token}`;
    out.meta = {
      appId: m.appId,
      hasAppSecret: !!m.appSecret,
      loginConfigId: m.loginConfigId,
      verifyToken: withSecrets ? m.verifyToken : undefined,
      redirectUri: metaRedirectUri(),
      connected: !!(m.connectedAt && (m.pages || []).length),
      connectedAs: m.connectedAs,
      connectedAt: m.connectedAt,
      pages: (m.pages || []).map((p) => ({ id: p.id, name: p.name, enabled: p.enabled !== false, subscribed: !!p.subscribed, error: p.error })),
      webhookOk: !!m.webhookOk,
      webhookError: m.webhookError,
      lastSyncAt: m.lastSyncAt,
      // Legacy manual-token connection.
      legacyPage: m.pageName ? { id: m.pageId, name: m.pageName } : undefined,
    };
  }
  if (d.type === 'api') {
    out.endpointUrl = `${base}/api/${d.token}`;
    out.headerEndpointUrl = `${base}/api`;
    if (withSecrets) out.apiKey = d.token;
  }
  return out;
}

const SECRET_SELECT = '+googleKey +meta.appSecret +meta.userToken +meta.pageAccessToken +meta.pages.accessToken';

async function load(id, select = SECRET_SELECT) {
  if (!mongoose.isValidObjectId(id)) throw ApiError.notFound('Integration not found');
  const doc = await Integration.findById(id).select(select);
  if (!doc) throw ApiError.notFound('Integration not found');
  return doc;
}

function applyCommon(doc, b) {
  if (typeof b.name === 'string' && b.name.trim()) doc.name = b.name.trim().slice(0, 120);
  if (typeof b.description === 'string') doc.description = b.description.trim().slice(0, 500);
  if (typeof b.isActive === 'boolean') doc.isActive = b.isActive;
  if (b.defaults && typeof b.defaults === 'object') {
    const d = b.defaults;
    doc.defaults = {
      destination: mongoose.isValidObjectId(d.destination) ? d.destination : undefined,
      owner: mongoose.isValidObjectId(d.owner) ? d.owner : undefined,
      nights: d.nights === '' || d.nights == null ? undefined : Math.min(60, Math.max(0, Number(d.nights) || 0)),
    };
  }
}

function applyMeta(doc, b) {
  const m = b.meta;
  if (!m || typeof m !== 'object') return;
  if (typeof m.appId === 'string' && m.appId.trim()) {
    const appId = m.appId.trim();
    if (!/^\d{5,25}$/.test(appId)) throw ApiError.badRequest('The App ID is a number, e.g. 1311141115111151');
    doc.meta.appId = appId;
  }
  // Blank means "keep what is saved" — the page never receives the stored value to echo back.
  if (typeof m.appSecret === 'string' && m.appSecret.trim()) {
    const secret = m.appSecret.trim();
    if (!/^[a-f0-9]{32}$/i.test(secret)) throw ApiError.badRequest('The App Secret is 32 letters and numbers — copy it from App settings › Basic');
    doc.meta.appSecret = secret;
  }
  if (typeof m.loginConfigId === 'string') doc.meta.loginConfigId = m.loginConfigId.trim() || undefined;
}

// GET /api/integrations
export const listIntegrations = asyncHandler(async (req, res) => {
  const rows = await Integration.find({}).select('-events').sort('-createdAt');
  return ok(res, {
    items: rows.map((r) => shape(r)),
    publicBaseUrl: env.publicBaseUrl,
    publicBaseIsLocal: isLocalBase(),
  });
});

// GET /api/integrations/:id
export const getIntegration = asyncHandler(async (req, res) => {
  const doc = await load(req.params.id);
  return ok(res, shape(doc, { withSecrets: true }));
});

// POST /api/integrations  { type, name, description?, defaults?, meta?: { appId, appSecret } }
export const createIntegration = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const type = String(b.type || '');
  if (!INTEGRATION_TYPES.includes(type)) throw ApiError.badRequest('Unknown integration type');

  const doc = new Integration({ type, name: LABELS[type], createdBy: req.user._id, token: newIntegrationToken() });
  if (type === 'google_ads') doc.googleKey = newIntegrationSecret();
  if (type === 'meta') {
    doc.meta = { verifyToken: newIntegrationSecret() };
    applyMeta(doc, b);
    if (!doc.meta.appId || !doc.meta.appSecret) throw ApiError.badRequest('App ID and App Secret are required');
  }
  applyCommon(doc, b);
  await doc.save();
  return created(res, shape(doc, { withSecrets: true }));
});

// PATCH /api/integrations/:id  { name?, description?, isActive?, defaults?, meta? }
export const updateIntegration = asyncHandler(async (req, res) => {
  const doc = await load(req.params.id);
  const b = req.body || {};
  applyCommon(doc, b);
  if (doc.type === 'meta') applyMeta(doc, b);
  await doc.save();
  return ok(res, shape(doc, { withSecrets: true }));
});

// DELETE /api/integrations/:id
export const removeIntegration = asyncHandler(async (req, res) => {
  const doc = await load(req.params.id, '_id');
  await Integration.deleteOne({ _id: doc._id });
  return ok(res, { deleted: true });
});

// POST /api/integrations/:id/rotate — new URL token (and key), revoking the old ones.
export const rotateIntegration = asyncHandler(async (req, res) => {
  const doc = await load(req.params.id);
  doc.token = newIntegrationToken();
  if (doc.type === 'google_ads') doc.googleKey = newIntegrationSecret();
  if (doc.type === 'meta') {
    doc.meta.verifyToken = newIntegrationSecret();
    await doc.save();
    // The app must learn the new callback URL, or leads keep going to the revoked one.
    if (doc.meta.userToken) await refreshMetaPages(doc).catch(() => {});
  }
  await doc.save();
  return ok(res, shape(doc, { withSecrets: true }));
});

// GET /api/integrations/:id/leads?page&limit&search — the trips this integration created.
export const listIntegrationLeads = asyncHandler(async (req, res) => {
  const doc = await load(req.params.id, '_id type');
  const filter = { 'attribution.raw._integration': String(doc._id) };
  const s = String(req.query.search || '').trim();
  if (s) {
    const rx = new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ 'guest.name': rx }, { 'guest.email': rx }, { 'guest.phones.number': rx }];
  }
  const total = await Query.countDocuments(filter);
  const meta = paginate(req.query, total);
  const rows = await Query.find(filter)
    .sort('-createdAt')
    .skip(meta.skip)
    .limit(meta.limit)
    .select('queryNumber guest status owner source destinations startDate nights pax comments attribution createdAt')
    .populate('owner', 'name')
    .populate('source', 'name')
    .populate('destinations', 'name')
    .lean();
  const items = rows.map((q) => {
    const a = q.attribution || {};
    const raw = a.raw || {};
    const touch = a.last || a.first || {};
    return {
      _id: q._id,
      queryNumber: q.queryNumber,
      createdAt: q.createdAt,
      status: q.status,
      guest: q.guest,
      owner: q.owner,
      source: q.source?.name,
      destinations: (q.destinations || []).map((d) => d.name),
      startDate: q.startDate,
      nights: q.nights,
      adults: q.pax?.adults,
      children: q.pax?.children?.length || 0,
      channel: a.channel,
      platform: raw._platform || (touch.source && touch.source !== 'api' ? touch.source : undefined),
      pageName: raw._pageName,
      formName: raw._formName || a.formName,
      campaign: raw._campaign || touch.campaign,
      campaignId: touch.campaignId,
      adName: raw._adName || touch.content,
      answers: raw._answers || [],
      externalId: raw._externalId,
    };
  });
  return ok(res, items, { page: meta.page, limit: meta.limit, total, totalPages: meta.totalPages });
});

/* ── Meta ─────────────────────────────────────────────────────────────────── */

async function loadMeta(id) {
  const doc = await load(id);
  if (doc.type !== 'meta') throw ApiError.badRequest('Not a Meta integration');
  return doc;
}

// GET /api/integrations/:id/meta/connect-url — where "Connect with Facebook" sends the browser.
export const metaConnectUrl = asyncHandler(async (req, res) => {
  const doc = await loadMeta(req.params.id);
  if (!doc.meta.appId || !doc.meta.appSecret) throw ApiError.badRequest('Save the App ID and App Secret first');
  const state = makeOAuthState({ integrationId: doc._id, orgId: doc.organization, returnTo: panelOrigin(req) });
  return ok(res, {
    url: loginDialogUrl({ appId: doc.meta.appId, redirectUri: metaRedirectUri(), state, configId: doc.meta.loginConfigId }),
    redirectUri: metaRedirectUri(),
  });
});

// POST /api/integrations/:id/meta/refresh — re-read pages, re-subscribe, re-register webhook.
export const metaRefresh = asyncHandler(async (req, res) => {
  const doc = await loadMeta(req.params.id);
  try {
    const r = await refreshMetaPages(doc);
    return ok(res, { ...r, integration: shape(doc, { withSecrets: true }) });
  } catch (e) {
    throw ApiError.badRequest(e.message);
  }
});

// PATCH /api/integrations/:id/meta/pages/:pageId  { enabled }
export const metaTogglePage = asyncHandler(async (req, res) => {
  const doc = await loadMeta(req.params.id);
  const page = (doc.meta.pages || []).find((p) => String(p.id) === String(req.params.pageId));
  if (!page) throw ApiError.notFound('Page not connected');
  page.enabled = !!req.body?.enabled;
  if (page.enabled && !page.subscribed && page.accessToken) {
    try {
      page.subscribed = await subscribePageToLeads(page.id, page.accessToken);
      page.error = undefined;
    } catch (e) {
      page.error = e.message;
    }
  }
  await doc.save();
  return ok(res, shape(doc, { withSecrets: true }));
});

// POST /api/integrations/:id/meta/sync — pulls leads Meta already holds for every enabled page
// (default: since the last import, at most 30 days back). Backfills after downtime.
export const metaSync = asyncHandler(async (req, res) => {
  const doc = await loadMeta(req.params.id);
  const days = Math.min(90, Math.max(1, Number(req.body?.days) || 0));
  try {
    const counts = await syncMetaIntegration(doc, { since: req.body?.days ? new Date(Date.now() - days * DAY) : undefined });
    return ok(res, counts);
  } catch (e) {
    if (e.status === 400) throw ApiError.badRequest(e.message);
    throw e;
  }
});
