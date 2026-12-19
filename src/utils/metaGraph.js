// Minimal Meta Graph API client for lead ads. No SDK: a handful of calls is all we need.
//
// Flow: the agency gives us its Meta App ID + App Secret, then signs in with Facebook once.
// We exchange the login code for a long-lived user token, read the Pages it manages (each with
// its own Page token), subscribe each Page to `leadgen`, and register our callback URL on the
// app. Meta's leadgen webhook carries only ids, so each lead's answers are then fetched with
// the Page token.

export const GRAPH_VERSION = 'v21.0';
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

export const META_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_metadata',
  'pages_manage_ads',
  'leads_retrieval',
  'business_management',
];

function metaError(body, status) {
  const msg = body?.error?.error_user_msg || body?.error?.message || `Meta returned HTTP ${status}`;
  const err = new Error(`Meta: ${msg}`);
  err.status = 502;
  return err;
}

async function graph(method, path, params) {
  const url = new URL(path.startsWith('http') ? path : GRAPH + path);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const res = await fetch(url, { method, signal: AbortSignal.timeout(20000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw metaError(body, res.status);
  return body;
}
const graphGet = (path, params) => graph('GET', path, params);
const graphPost = (path, params) => graph('POST', path, params);

/** The Facebook login dialog URL the agency's browser is sent to. */
export function loginDialogUrl({ appId, redirectUri, state, configId }) {
  const url = new URL(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);
  url.searchParams.set('client_id', appId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('response_type', 'code');
  if (configId) url.searchParams.set('config_id', configId);
  else url.searchParams.set('scope', META_SCOPES.join(','));
  return url.toString();
}

/** Login code → long-lived (~60 day) user token. */
export async function exchangeCode({ appId, appSecret, redirectUri, code }) {
  const short = await graphGet('/oauth/access_token', {
    client_id: appId, client_secret: appSecret, redirect_uri: redirectUri, code,
  });
  const long = await graphGet('/oauth/access_token', {
    grant_type: 'fb_exchange_token', client_id: appId, client_secret: appSecret, fb_exchange_token: short.access_token,
  }).catch(() => short);
  return long.access_token;
}

export const fetchMe = (token) => graphGet('/me', { fields: 'id,name', access_token: token });

/** Pages the user manages, each with a Page token (non-expiring when the user token is long-lived). */
export async function listUserPages(userToken) {
  const pages = [];
  let page = await graphGet('/me/accounts', { fields: 'id,name,access_token,tasks', limit: 100, access_token: userToken });
  while (page) {
    pages.push(...(page.data || []));
    if (!page.paging?.next || pages.length >= 300) break;
    page = await graphGet(page.paging.next);
  }
  return pages;
}

/** Subscribes the app to one Page's `leadgen` events. */
export async function subscribePageToLeads(pageId, pageToken) {
  const body = await graphPost(`/${encodeURIComponent(pageId)}/subscribed_apps`, { subscribed_fields: 'leadgen', access_token: pageToken });
  return !!body.success;
}

/** Registers our callback URL on the app for Page `leadgen` events. Meta immediately calls the
 *  URL with a GET handshake, so the server must be publicly reachable when this runs. */
export async function subscribeAppWebhook({ appId, appSecret, callbackUrl, verifyToken }) {
  const body = await graphPost(`/${encodeURIComponent(appId)}/subscriptions`, {
    object: 'page',
    callback_url: callbackUrl,
    fields: 'leadgen',
    verify_token: verifyToken,
    include_values: 'true',
    access_token: `${appId}|${appSecret}`,
  });
  return !!body.success;
}

/** The page the token belongs to (a Page token answers /me as the page). */
export const fetchTokenPage = (token) => graphGet('/me', { fields: 'id,name', access_token: token });

const LEAD_FIELDS = 'id,created_time,field_data,ad_id,ad_name,adset_name,campaign_id,campaign_name,form_id,platform,is_organic';

export const fetchLead = (leadgenId, token) => graphGet(`/${encodeURIComponent(leadgenId)}`, { fields: LEAD_FIELDS, access_token: token });

export const fetchFormName = (formId, token) =>
  graphGet(`/${encodeURIComponent(formId)}`, { fields: 'name', access_token: token }).then((r) => r.name).catch(() => null);

export async function listForms(pageId, token) {
  const out = await graphGet(`/${encodeURIComponent(pageId)}/leadgen_forms`, { fields: 'id,name,status', limit: 50, access_token: token });
  return out.data || [];
}

/** Leads on one form created after `since` (Date). Follows paging up to `max` leads. */
export async function listFormLeads(formId, token, since, max = 200) {
  const params = { fields: LEAD_FIELDS, limit: 100, access_token: token };
  if (since) {
    params.filtering = JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(since.getTime() / 1000) }]);
  }
  const leads = [];
  let page = await graphGet(`/${encodeURIComponent(formId)}/leads`, params);
  while (page) {
    leads.push(...(page.data || []));
    if (leads.length >= max || !page.paging?.next) break;
    page = await graphGet(page.paging.next).catch(() => null);
  }
  return leads.slice(0, max);
}

/**
 * Conversions API for CRM: tells Meta what became of a lead-form lead ("Qualified",
 * "Not Qualified", "Not Answered"), so the ads learn which people are worth reaching.
 * datasetId: the Dataset (Pixel) id from Events Manager; token: the Conversions API access
 * token generated there. The lead id is sent as a bare number, as Meta expects (it can be
 * longer than a JavaScript number holds, so the JSON is written by hand).
 */
/**
 * The Meta lead id behind a lead, as digits. Meta's own lead exports (and the Google Sheets fed
 * from them) write it as "l:1234567890123456"; the webhook gives the bare number.
 */
export function metaLeadIdOf(value) {
  const id = String(value || '').trim().replace(/^l:/i, '');
  return /^\d{10,25}$/.test(id) ? id : null;
}

/**
 * Checks a Dataset ID and Conversions API token with Meta before they are saved, so a wrong
 * paste is reported at Save instead of every later mark failing quietly. Only answers Meta
 * gives for certain block the save: a token Meta rejects, or a dataset this token cannot see.
 */
export async function verifyCapi({ datasetId, token }) {
  const url = new URL(`${GRAPH}/${encodeURIComponent(datasetId)}`);
  url.searchParams.set('fields', 'id,name');
  url.searchParams.set('access_token', token);
  let body = {};
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    body = await res.json().catch(() => ({}));
  } catch {
    return { checked: false };
  }
  const e = body?.error;
  if (!e) return { checked: true, name: body?.name || null };
  if (e.code === 190) return { checked: true, problem: 'Meta did not accept this access token. Generate a new one in Events Manager › your dataset › Settings › Conversions API, and paste the whole token.' };
  if (e.code === 100 && /does not exist|cannot be loaded|missing permissions/i.test(e.message || '')) {
    return { checked: true, problem: 'Meta cannot find this Dataset ID for this token. Copy the Dataset ID shown at the top of the same dataset where you generated the token.' };
  }
  return { checked: false };
}

export async function sendLeadStage({ datasetId, token, leadId: rawLeadId, stage, at = new Date() }) {
  if (!/^\d{5,25}$/.test(String(datasetId || ''))) throw new Error('Meta: the Dataset ID is not set');
  const leadId = metaLeadIdOf(rawLeadId);
  if (!leadId) throw new Error('Meta: this lead has no Meta lead id');
  if (!token) throw new Error('Meta: the Conversions API token is not set');
  const body = `{"access_token":${JSON.stringify(token)},"data":[{"event_name":${JSON.stringify(stage)},`
    + `"event_time":${Math.floor(at.getTime() / 1000)},"action_source":"system_generated",`
    + `"user_data":{"lead_id":${leadId}},"custom_data":{"event_source":"crm","lead_event_source":"Travel CRM"}}]}`;
  const res = await fetch(`${GRAPH}/${encodeURIComponent(datasetId)}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal: AbortSignal.timeout(20000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.error) throw metaError(out, res.status);
  return out;
}
