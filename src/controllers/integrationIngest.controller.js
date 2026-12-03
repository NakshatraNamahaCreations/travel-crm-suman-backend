import crypto from 'crypto';
import mongoose from 'mongoose';
import { Integration } from '../models/Integration.js';
import { runWithTenant } from '../tenant/context.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { mapAnswers } from '../utils/leadAnswers.js';
import { ingestAndRecord } from '../utils/integrationLead.js';
import { fetchLead, fetchFormName } from '../utils/metaGraph.js';
import { readOAuthState, completeMetaConnect } from '../utils/metaConnect.js';

/* PUBLIC receivers for lead-platform integrations. Mounted outside the auth and tenant wall:
 * Google's and Meta's servers, and an agency's landing page or chatbot, call these with no
 * account. The integration token in the URL (or X-Api-Key header) is the credential. Each
 * handler resolves the integration globally, then does everything else inside its tenant. */

const TOKEN_RX = /^[a-f0-9]{48}$/i;
const clip = (v, n = 500) => String(v ?? '').slice(0, n).trim();
const pretty = (k) => {
  const s = String(k || '').replace(/[_]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const SECRETS = '+googleKey +meta.appSecret +meta.pageAccessToken +meta.pages.accessToken';

async function integrationFor(token, type) {
  const t = String(token || '');
  if (!TOKEN_RX.test(t)) throw ApiError.notFound('Unknown integration');
  // No tenant context here, so the tenant plugin is a no-op and the lookup is global.
  const row = await Integration.findOne({ token: t, type }).select(SECRETS);
  if (!row) throw ApiError.notFound('Unknown integration');
  return row;
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

/* ── Google Ads lead form webhook ────────────────────────────────────────────
 * Google posts JSON: { lead_id, user_column_data: [{ column_id, column_name, string_value }],
 * form_id, campaign_id, adgroup_id, creative_id, gcl_id, google_key, is_test, api_version }.
 * It expects HTTP 200; anything else is shown as a failure in the Google Ads UI and retried. */
export const googleLead = asyncHandler(async (req, res) => {
  const integration = await integrationFor(req.params.token, 'google_ads');
  const b = req.body || {};

  if (!safeEqual(b.google_key, integration.googleKey)) {
    await Integration.record(integration._id, { kind: 'error', message: 'Rejected a post with the wrong key — check the Key in Google Ads matches the one shown here' }).catch(() => {});
    throw ApiError.unauthorized('Invalid google_key');
  }
  if (!integration.isActive) return res.status(200).json({ ok: true, ignored: 'paused' });

  const cols = Array.isArray(b.user_column_data) ? b.user_column_data : [];
  const pairs = cols.map((c) => ({ key: c.column_id, label: c.column_name || pretty(c.column_id), value: c.string_value }));
  const answers = mapAnswers(pairs);

  return runWithTenant(integration.organization, async () => {
    if (b.is_test) {
      await Integration.record(integration._id, {
        kind: 'test',
        message: `Google Ads test lead received${answers.name ? ` (${clip(answers.name, 60)})` : ''} — the connection works`,
        externalId: clip(b.lead_id, 120) || undefined,
      });
      return res.status(200).json({ ok: true, test: true });
    }
    const { google_key: _omit, user_column_data: _cols, ...raw } = b; // never store the shared secret
    await ingestAndRecord(integration, {
      ...answers,
      answers: pairs.map((p) => ({ label: p.label, value: p.value })),
      campaignId: clip(b.campaign_id, 80),
      adId: clip(b.creative_id, 80),
      formId: clip(b.form_id, 80),
      formName: 'Google Ads lead form',
      externalId: clip(b.lead_id, 120),
      raw: { ...raw, gclid: clip(b.gcl_id, 200) || undefined },
    }).catch((e) => {
      // Missing contact details: acknowledge anyway, or Google keeps retrying a lead that
      // can never succeed. The error is already in the integration's event log.
      if (e.status !== 400) throw e;
    });
    return res.status(200).json({ ok: true });
  });
});

/* ── Meta (Facebook / Instagram) lead ads ────────────────────────────────────
 * GET: the subscription handshake — echo hub.challenge when hub.verify_token matches.
 * POST: { object: 'page', entry: [{ id: pageId, changes: [{ field: 'leadgen', value: {
 *   leadgen_id, page_id, form_id, ad_id, adgroup_id, created_time } }] }] }.
 * Meta wants a fast 200, so leads are fetched after the response is sent. */
export const metaVerify = asyncHandler(async (req, res) => {
  const integration = await integrationFor(req.params.token, 'meta');
  const mode = req.query['hub.mode'];
  const verify = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && safeEqual(verify, integration.meta?.verifyToken)) {
    await Integration.record(integration._id, { kind: 'test', message: 'Meta verified the webhook URL' }).catch(() => {});
    return res.status(200).type('text/plain').send(String(challenge ?? ''));
  }
  return res.status(403).type('text/plain').send('Verify token mismatch');
});

/** The Page token for a page this integration is connected to, or null. */
function pageTokenFor(integration, pageId) {
  const pages = integration.meta?.pages || [];
  const page = pageId ? pages.find((p) => String(p.id) === String(pageId)) : pages.find((p) => p.enabled !== false && p.accessToken);
  if (page) return page.enabled === false ? { disabled: true, page } : { token: page.accessToken, page };
  if (integration.meta?.pageAccessToken && (!pageId || !integration.meta.pageId || String(integration.meta.pageId) === String(pageId))) {
    return { token: integration.meta.pageAccessToken, page: { id: integration.meta.pageId, name: integration.meta.pageName } };
  }
  return null;
}

export async function processMetaLead(integration, leadgenId, hint = {}) {
  const found = pageTokenFor(integration, hint.page_id);
  if (!found?.token) {
    await Integration.record(integration._id, {
      kind: 'error',
      message: found?.disabled
        ? `Ignored a lead from page “${found.page.name || found.page.id}”, which is switched off`
        : hint.page_id
          ? `A lead arrived for page ${clip(hint.page_id, 40)}, which is not connected — click “Connect with Facebook” again and include it`
          : 'A lead arrived but no Facebook page is connected yet',
      externalId: leadgenId,
    });
    return null;
  }
  const lead = hint.field_data ? hint : await fetchLead(leadgenId, found.token);
  const pairs = (lead.field_data || []).map((f) => ({
    key: f.name,
    label: pretty(f.name),
    value: Array.isArray(f.values) ? f.values.join(', ') : f.values,
  }));
  const formId = clip(lead.form_id || hint.form_id, 80);
  const formName = hint.formName || (formId ? await fetchFormName(formId, found.token) : null);
  return ingestAndRecord(integration, {
    ...mapAnswers(pairs),
    answers: pairs.map((p) => ({ label: p.label, value: p.value })),
    platform: lead.platform,
    pageName: found.page?.name,
    campaign: clip(lead.campaign_name, 200),
    campaignId: clip(lead.campaign_id || hint.campaign_id, 80),
    adId: clip(lead.ad_id || hint.ad_id, 80),
    adName: clip(lead.ad_name, 200),
    formId,
    formName: formName || (lead.platform === 'ig' ? 'Instagram lead form' : 'Facebook lead form'),
    externalId: String(lead.id || leadgenId),
    raw: {
      leadgen_id: String(lead.id || leadgenId),
      page_id: found.page?.id,
      adset_name: lead.adset_name,
      is_organic: lead.is_organic,
      created_time: lead.created_time,
    },
  });
}

export const metaLead = asyncHandler(async (req, res) => {
  const integration = await integrationFor(req.params.token, 'meta');

  // When the app secret is saved, every delivery must carry Meta's signature over the raw body.
  if (integration.meta?.appSecret) {
    const sig = String(req.headers['x-hub-signature-256'] || '');
    const expected = 'sha256=' + crypto.createHmac('sha256', integration.meta.appSecret).update(req.rawBody || Buffer.from('')).digest('hex');
    if (!safeEqual(sig, expected)) {
      await Integration.record(integration._id, { kind: 'error', message: 'Rejected a delivery with a bad signature — check the App Secret' }).catch(() => {});
      throw ApiError.unauthorized('Bad signature');
    }
  }

  const changes = [];
  for (const entry of req.body?.entry || []) {
    for (const ch of entry.changes || []) {
      if (ch.field === 'leadgen' && ch.value?.leadgen_id) changes.push({ ...ch.value, page_id: ch.value.page_id || entry.id });
    }
  }
  res.status(200).json({ ok: true, received: changes.length });
  if (!integration.isActive || !changes.length) return;

  // After the response: fetch each lead's answers and create the trip.
  runWithTenant(integration.organization, async () => {
    for (const v of changes.slice(0, 50)) {
      await processMetaLead(integration, String(v.leadgen_id), v).catch((e) =>
        Integration.record(integration._id, { kind: 'error', message: clip(e.message, 300), externalId: String(v.leadgen_id) }).catch(() => {})
      );
    }
  }).catch(() => {});
});

/* GET /public/integrations/meta-oauth/callback?code&state — Facebook sends the agency's browser
 * here after "Connect with Facebook". The signed state names the integration and where to send
 * the browser back to. */
export const metaOAuthCallback = asyncHandler(async (req, res) => {
  const state = readOAuthState(req.query.state);
  const back = (params) => {
    const base = state?.returnTo || env.clientUrl;
    const id = state?.integrationId || '';
    return res.redirect(302, `${base}/leads/integrations/${id}?${new URLSearchParams(params)}`);
  };
  if (!state) return back({ meta: 'error', message: 'The sign-in link expired. Please click “Connect with Facebook” again.' });
  if (req.query.error) return back({ meta: 'error', message: clip(req.query.error_description || req.query.error, 300) });
  if (!req.query.code || !mongoose.isValidObjectId(state.integrationId)) return back({ meta: 'error', message: 'Facebook did not return a sign-in code' });

  const integration = await Integration.findOne({ _id: state.integrationId, organization: state.orgId, type: 'meta' })
    .select('+meta.appSecret +meta.userToken +meta.pages.accessToken');
  if (!integration) return back({ meta: 'error', message: 'This integration no longer exists' });

  try {
    const result = await runWithTenant(integration.organization, () => completeMetaConnect(integration, String(req.query.code)));
    return back({ meta: 'connected', pages: String(result.pages), webhook: result.webhookOk ? '1' : '0' });
  } catch (e) {
    await Integration.record(integration._id, { kind: 'error', message: clip(e.message, 300) }).catch(() => {});
    return back({ meta: 'error', message: clip(e.message, 300) });
  }
});

/* ── Custom API ──────────────────────────────────────────────────────────────
 * POST /public/integrations/api/:token   or   POST /public/integrations/api  + X-Api-Key.
 * JSON or form-encoded. Documented on the integration's page in the CRM. */
const API_KNOWN = new Set([
  'name', 'fullName', 'guestName', 'phone', 'mobile', 'email', 'city', 'location', 'destination',
  'startDate', 'travelDate', 'nights', 'adults', 'pax', 'children', 'message', 'comments', 'notes',
  'source', 'channel', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'leadId', 'externalId', 'formName',
]);

export const apiLead = asyncHandler(async (req, res) => {
  const token = req.params.token || req.headers['x-api-key'];
  const integration = await integrationFor(token, 'api');
  if (!integration.isActive) throw ApiError.forbidden('This integration is paused');
  const b = req.body || {};

  const extra = {};
  for (const [k, v] of Object.entries(b).slice(0, 60)) {
    if (!API_KNOWN.has(k) && v !== null && typeof v !== 'object') extra[k] = clip(v, 300);
  }
  const answers = Object.entries(b).slice(0, 60)
    .filter(([k, v]) => !['leadId', 'externalId'].includes(k) && v !== null && v !== '' && typeof v !== 'object')
    .map(([k, v]) => ({ label: pretty(k), value: clip(v, 1000) }));

  return runWithTenant(integration.organization, async () => {
    const result = await ingestAndRecord(integration, {
      name: b.name || b.fullName || b.guestName,
      phone: b.phone || b.mobile,
      email: b.email,
      city: b.city || b.location,
      destination: b.destination,
      startDate: b.startDate || b.travelDate,
      nights: b.nights,
      adults: b.adults || b.pax,
      children: b.children,
      message: b.message || b.comments || b.notes,
      source: b.source,
      channel: b.channel,
      utmSource: b.utm_source,
      utmMedium: b.utm_medium,
      campaign: b.utm_campaign,
      adName: b.utm_content,
      formName: clip(b.formName, 120) || integration.name,
      externalId: b.leadId || b.externalId,
      extra,
      answers,
      raw: Object.fromEntries(Object.entries(b).slice(0, 60).map(([k, v]) => [k, typeof v === 'object' ? v : clip(v, 500)])),
    }).catch((e) => {
      if (e.status === 400) throw ApiError.badRequest(e.message);
      throw e;
    });
    return res.status(result.kind === 'lead' ? 201 : 200).json({
      success: true,
      data: {
        status: result.alreadyImported ? 'already_imported' : result.kind === 'lead' ? 'created' : 'merged',
        queryNumber: result.query.queryNumber,
      },
    });
  });
});
