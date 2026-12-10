import { Query } from '../models/Query.js';
import { QuerySource } from '../models/QuerySource.js';
import { Destination } from '../models/Destination.js';
import { LeadSettings } from '../models/LeadSettings.js';
import { Integration } from '../models/Integration.js';
import { LEAD_CHANNEL_KEYS, channelMeta } from '../config/leadChannels.js';
import { assignLead } from '../controllers/leadAssignment.controller.js';
import { logActivity } from '../controllers/activity.controller.js';
import { withLeadLock } from './leadLock.js';

// Turns one lead from a platform integration (Google Ads, Meta, custom API) into a Query.
// MUST run inside runWithTenant(integration.organization) — every model call below relies on
// the tenant plugin to scope itself.
//
// Shared by all three receivers so a lead looks the same in the CRM whichever door it came
// through: same duplicate rule as the website form, same source mapping, same assignment.

const DAY = 86400000;
const MAX_TEXT = 2000;

const clip = (v, n = MAX_TEXT) => String(v ?? '').slice(0, n).trim();
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CHANNEL_FOR_TYPE = { google_ads: 'google_ads', meta: 'meta_ads', google_sheet: 'import' };
const LABEL_FOR_TYPE = { google_ads: 'Google Ads lead form', meta: 'Meta lead form', api: 'API integration', google_sheet: 'Google Sheet' };

/** Splits a submitted phone into the country code and number the guest schema expects. */
export function splitPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 6) return null;
  if (digits.length > 10 && digits.length <= 15) {
    for (const cc of ['91', '971', '44', '1', '65', '60', '94', '977']) {
      if (digits.startsWith(cc) && digits.length - cc.length >= 7) {
        return { countryCode: cc, number: digits.slice(cc.length), isPrimary: true };
      }
    }
  }
  return { countryCode: '91', number: digits.slice(-12), isPrimary: true };
}

/**
 * @param {object} integration  Integration document (needs _id, type, name, defaults)
 * @param {object} lead         Normalised fields:
 *   name, phone, email, city, destination, startDate, nights, adults, children (count),
 *   message, channel (api only), source (api only, existing QuerySource name),
 *   campaign, campaignId, adId, adName, formId, formName, externalId, extra (object of
 *   any other answers), raw (the payload as received)
 * @returns {Promise<{ kind: 'lead'|'duplicate', query }>}
 */
export async function createIntegrationLead(integration, lead) {
  // One copy of a person at a time: a second copy waits, then finds the first and merges.
  const phone = splitPhone(lead.phone);
  const keys = [
    lead.externalId && `x:${integration._id}:${clip(lead.externalId, 120)}`,
    phone && `p:${phone.number}`,
    lead.email && `e:${clip(lead.email, 160).toLowerCase()}`,
  ];
  return withLeadLock(String(integration.organization), keys, () => createIntegrationLeadNow(integration, lead));
}

async function createIntegrationLeadNow(integration, lead) {
  const phone = splitPhone(lead.phone);
  const email = clip(lead.email, 160).toLowerCase();
  const name = clip(lead.name, 120) || (email ? email.split('@')[0] : '') || 'Guest';
  if (!phone && !email) {
    const err = new Error('The lead has neither a phone number nor an email address');
    err.status = 400;
    throw err;
  }

  const externalId = clip(lead.externalId, 120);

  // Platforms retry: Google re-posts on any non-200, Meta re-delivers webhooks and a manual
  // sync re-reads the same forms. The platform's own lead id makes those idempotent.
  if (externalId) {
    const seen = await Query.findOne({
      'attribution.raw._integration': String(integration._id),
      'attribution.raw._externalId': externalId,
    }).select('_id queryNumber');
    if (seen) return { kind: 'duplicate', query: seen, alreadyImported: true };
  }

  const channel = CHANNEL_FOR_TYPE[integration.type]
    || (LEAD_CHANNEL_KEYS.includes(lead.channel) ? lead.channel : 'direct');
  const label = LABEL_FOR_TYPE[integration.type] || 'Integration';

  const extraLines = Object.entries(lead.extra || {})
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
    .slice(0, 40)
    .map(([k, v]) => `${k}: ${clip(v, 300)}`);
  const comments = [clip(lead.message), ...extraLines].filter(Boolean).join('\n').slice(0, MAX_TEXT);

  const touch = {
    at: new Date(),
    channel,
    because: `${label}: ${integration.name}`,
    source: integration.type === 'google_ads'
      ? 'google'
      : integration.type === 'meta'
        ? (lead.platform === 'ig' ? 'instagram' : 'facebook')
        : integration.type === 'google_sheet' ? 'google_sheet' : clip(lead.utmSource, 80) || 'api',
    medium: integration.type === 'api' ? clip(lead.utmMedium, 80) || 'api' : integration.type === 'google_sheet' ? 'import' : 'lead_form',
    campaign: clip(lead.campaign, 200) || undefined,
    campaignId: clip(lead.campaignId, 80) || undefined,
    content: clip(lead.adName || lead.adId, 200) || undefined,
  };
  const attribution = {
    channel,
    firstChannel: channel,
    lastChannel: channel,
    first: touch,
    last: touch,
    touches: [touch],
    tracked: channel !== 'direct',
    formName: clip(lead.formName || label, 120),
    raw: {
      ...(lead.raw && typeof lead.raw === 'object' ? lead.raw : {}),
      _integration: String(integration._id),
      _integrationType: integration.type,
      _externalId: externalId || undefined,
      _formId: clip(lead.formId, 80) || undefined,
      _formName: clip(lead.formName, 120) || undefined,
      _campaign: clip(lead.campaign, 200) || undefined,
      _adName: clip(lead.adName, 200) || undefined,
      _platform: integration.type === 'meta' ? (lead.platform === 'ig' ? 'Instagram' : 'Facebook') : undefined,
      _pageName: clip(lead.pageName, 120) || undefined,
      // Every question and answer exactly as the platform sent it, for the lead's detail view.
      _answers: Array.isArray(lead.answers)
        ? lead.answers.slice(0, 60).map((a) => ({ label: clip(a.label, 200), value: clip(a.value, 1000) })).filter((a) => a.value)
        : undefined,
    },
  };

  // Same duplicate rule as the website form: one person enquiring twice inside the window is
  // one lead, and a second query would mean a second acknowledgement to the guest.
  const settings = await LeadSettings.getFor();
  const dupDays = settings.assignment?.fairness?.mergeDuplicateDays ?? 30;
  if (dupDays > 0 && (phone || email)) {
    const or = [];
    if (phone) or.push({ 'guest.phones.number': phone.number });
    if (email) or.push({ 'guest.email': email });
    const existing = await Query.findOne({
      $or: or,
      createdAt: { $gte: new Date(Date.now() - dupDays * DAY) },
    }).sort('-createdAt').select('queryNumber owner attribution comments');
    if (existing) {
      const prev = existing.attribution?.toObject?.() || existing.attribution || {};
      existing.attribution = { ...prev, ...attribution, first: prev.first || attribution.first, firstChannel: prev.firstChannel || channel };
      if (comments) existing.comments = [existing.comments, `— ${label} (${integration.name}) —\n${comments}`].filter(Boolean).join('\n\n').slice(0, 5000);
      await existing.save();
      await logActivity(existing._id, null, `enquired again via ${label} (${integration.name})`, 'note').catch(() => {});
      return { kind: 'duplicate', query: existing };
    }
  }

  // Source: an API caller may name one of the tenant's existing sources; otherwise the
  // channel's standard source (created on first use, like the website ingest does).
  let source = null;
  const wantedSource = integration.type === 'api' ? clip(lead.source, 80) : '';
  if (wantedSource) {
    source = await QuerySource.findOne({ name: new RegExp('^' + escapeRx(wantedSource) + '$', 'i') }).select('_id');
  }
  if (!source) {
    const sourceName = channelMeta(channel).source;
    source = await QuerySource.findOneAndUpdate(
      { name: sourceName },
      { $setOnInsert: { name: sourceName, isActive: true } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
  }

  // Destinations are matched, never created: a public endpoint must not write master data.
  const destinations = [];
  const wanted = clip(lead.destination, 120);
  if (wanted) {
    const dest = await Destination.findOne({ name: new RegExp('^' + escapeRx(wanted) + '$', 'i') }).select('_id').lean();
    if (dest) destinations.push(dest._id);
  }
  if (!destinations.length && integration.defaults?.destination) destinations.push(integration.defaults.destination);

  const start = lead.startDate ? new Date(lead.startDate) : null;
  const nights = Number(lead.nights) || integration.defaults?.nights || 1;
  const childCount = Math.min(10, Math.max(0, Number(lead.children) || 0));

  const query = await Query.create({
    source: source._id,
    destinations,
    startDate: start && !Number.isNaN(start.getTime()) ? start : new Date(Date.now() + 30 * DAY),
    nights: Math.min(60, Math.max(0, nights)),
    pax: {
      adults: Math.min(50, Math.max(1, Number(lead.adults) || 1)),
      children: Array.from({ length: childCount }, () => ({})),
    },
    guest: {
      name,
      email: email || undefined,
      location: clip(lead.city, 120) || undefined,
      phones: phone ? [phone] : [],
    },
    comments: comments || undefined,
    status: 'new_query',
    attribution,
    ...(integration.defaults?.owner ? { owner: integration.defaults.owner } : {}),
  });

  await logActivity(query._id, null, `created from ${label} (${integration.name})`, 'created').catch(() => {});
  if (!integration.defaults?.owner) {
    await assignLead(query, { settings }).catch(() => {});
  }

  return { kind: 'lead', query };
}

/** Runs createIntegrationLead and writes the outcome to the integration's event log. */
export async function ingestAndRecord(integration, lead) {
  try {
    const result = await createIntegrationLead(integration, lead);
    if (!result.alreadyImported) {
      await Integration.record(integration._id, {
        kind: result.kind,
        message: result.kind === 'lead'
          ? `New lead: ${clip(lead.name, 80) || 'Guest'}`
          : `Merged into existing trip (${clip(lead.name, 80) || 'Guest'})`,
        query: result.query._id,
        queryNumber: result.query.queryNumber != null ? String(result.query.queryNumber) : undefined,
        externalId: clip(lead.externalId, 120) || undefined,
      });
    }
    return result;
  } catch (e) {
    await Integration.record(integration._id, {
      kind: 'error',
      message: clip(e.message, 300),
      externalId: clip(lead.externalId, 120) || undefined,
    }).catch(() => {});
    throw e;
  }
}
