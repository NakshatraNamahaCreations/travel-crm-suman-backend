import crypto from 'crypto';
import { env } from '../config/env.js';
import { Integration } from '../models/Integration.js';
import {
  exchangeCode, fetchMe, listUserPages, subscribePageToLeads, subscribeAppWebhook,
} from './metaGraph.js';

// "Connect with Facebook" for a Meta integration: the signed OAuth state, the redirect URI
// the agency registers in its Meta app, and what happens once Facebook sends the code back.

const STATE_TTL_MS = 15 * 60 * 1000;

export const metaRedirectUri = () => `${env.publicBaseUrl}/api/public/integrations/meta-oauth/callback`;
export const metaWebhookUrl = (integration) => `${env.publicBaseUrl}/api/public/integrations/meta/${integration.token}`;

const sign = (payload) => crypto.createHmac('sha256', env.jwtSecret).update(payload).digest('base64url');

/** State carries the integration, its organization and the panel origin to come back to,
 *  signed so a forged callback cannot attach someone else's pages to this integration. */
export function makeOAuthState({ integrationId, orgId, returnTo }) {
  const payload = Buffer.from(JSON.stringify({
    i: String(integrationId), o: String(orgId), r: returnTo, e: Date.now() + STATE_TTL_MS, n: crypto.randomBytes(6).toString('hex'),
  })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function readOAuthState(state) {
  const [payload, mac] = String(state || '').split('.');
  if (!payload || !mac) return null;
  const expected = sign(payload);
  if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!s.e || s.e < Date.now()) return null;
    // Only ever send the browser back to one of our own panel origins.
    const returnTo = env.clientUrls.includes(s.r) ? s.r : env.clientUrl;
    return { integrationId: s.i, orgId: s.o, returnTo };
  } catch {
    return null;
  }
}

/** The panel origin a request came from, if it is one of ours. */
export function panelOrigin(req) {
  const origin = String(req.headers.origin || '');
  if (env.clientUrls.includes(origin)) return origin;
  try {
    const ref = new URL(String(req.headers.referer || '')).origin;
    if (env.clientUrls.includes(ref)) return ref;
  } catch { /* no referer */ }
  return env.clientUrl;
}

/** Reads the user's pages, keeps the enabled/disabled choice for pages already known,
 *  subscribes each enabled page to leadgen, and (re)registers the app webhook. */
export async function refreshMetaPages(integration) {
  const userToken = integration.meta.userToken;
  if (!userToken) throw new Error('Not connected to Facebook yet — click “Connect with Facebook”');
  const pages = await listUserPages(userToken);
  const previous = new Map((integration.meta.pages || []).map((p) => [String(p.id), p]));

  const next = [];
  for (const p of pages) {
    const before = previous.get(String(p.id));
    const enabled = before ? before.enabled !== false : true;
    const row = { id: String(p.id), name: p.name, accessToken: p.access_token, enabled, subscribed: false, error: undefined };
    if (enabled) {
      try {
        row.subscribed = await subscribePageToLeads(p.id, p.access_token);
      } catch (e) {
        row.error = e.message;
      }
    }
    next.push(row);
  }
  integration.meta.pages = next;

  try {
    integration.meta.webhookOk = await subscribeAppWebhook({
      appId: integration.meta.appId,
      appSecret: integration.meta.appSecret,
      callbackUrl: metaWebhookUrl(integration),
      verifyToken: integration.meta.verifyToken,
    });
    integration.meta.webhookError = undefined;
  } catch (e) {
    integration.meta.webhookOk = false;
    integration.meta.webhookError = e.message;
  }
  await integration.save();
  return { pages: next.length, subscribed: next.filter((p) => p.subscribed).length, webhookOk: integration.meta.webhookOk };
}

/** Facebook sent the code back: exchange it, remember who connected, then refresh pages. */
export async function completeMetaConnect(integration, code) {
  if (!integration.meta?.appId || !integration.meta?.appSecret) throw new Error('Save the App ID and App Secret first');
  const userToken = await exchangeCode({
    appId: integration.meta.appId,
    appSecret: integration.meta.appSecret,
    redirectUri: metaRedirectUri(),
    code,
  });
  const me = await fetchMe(userToken).catch(() => ({}));
  integration.meta.userToken = userToken;
  integration.meta.connectedAs = me.name;
  integration.meta.connectedAt = new Date();
  const result = await refreshMetaPages(integration);
  await Integration.record(integration._id, {
    kind: 'test',
    message: `Connected with Facebook as ${me.name || 'unknown user'} — ${result.pages} page(s), ${result.subscribed} subscribed${result.webhookOk ? ', webhook registered' : ''}`,
  });
  return result;
}
