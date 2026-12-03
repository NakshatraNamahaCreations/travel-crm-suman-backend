import { Integration } from '../models/Integration.js';
import { runWithTenant } from '../tenant/context.js';
import { listForms, listFormLeads } from './metaGraph.js';
import { processMetaLead } from '../controllers/integrationIngest.controller.js';

// Pulls leads Meta already holds for every enabled Page of one integration, and the scheduler
// that does it automatically.
//
// The webhook is the real-time path: Meta calls us seconds after a guest submits a lead form on
// any campaign or ad on a connected Page. This poller is the safety net for when it cannot —
// the app's webhook is not approved yet, the server was down, or Meta dropped a delivery. Both
// paths dedupe on Meta's lead id, so a lead seen by both becomes one trip.

const DAY = 86400000;
const AUTO_SYNC_EVERY_MS = 10 * 60 * 1000;
// Overlap with the previous run so a lead created while a run was in flight is not skipped.
const OVERLAP_MS = 5 * 60 * 1000;

/** @param doc Integration loaded with +meta.pages.accessToken +meta.pageAccessToken. Must run
 *  inside the integration's tenant context. */
export async function syncMetaIntegration(doc, { since } = {}) {
  const pages = (doc.meta.pages || []).filter((p) => p.enabled !== false && p.accessToken);
  if (!pages.length && doc.meta.pageAccessToken && doc.meta.pageId) {
    pages.push({ id: doc.meta.pageId, name: doc.meta.pageName, accessToken: doc.meta.pageAccessToken });
  }
  if (!pages.length) {
    const err = new Error('Connect with Facebook and switch on at least one page first');
    err.status = 400;
    throw err;
  }

  const from = since || doc.meta.lastSyncAt || new Date(Date.now() - 30 * DAY);
  const startedAt = new Date();
  const counts = { pages: pages.length, forms: 0, fetched: 0, created: 0, merged: 0, skipped: 0, failed: 0, errors: [] };

  for (const page of pages) {
    let forms = [];
    try {
      forms = await listForms(page.id, page.accessToken);
    } catch (e) {
      counts.errors.push(`${page.name}: ${e.message}`);
      continue;
    }
    counts.forms += forms.length;
    for (const form of forms) {
      const leads = await listFormLeads(form.id, page.accessToken, from).catch((e) => {
        counts.errors.push(`${form.name}: ${e.message}`);
        return [];
      });
      for (const lead of leads) {
        counts.fetched += 1;
        try {
          const r = await processMetaLead(doc, String(lead.id), { ...lead, page_id: page.id, formName: form.name });
          if (!r) counts.failed += 1;
          else if (r.alreadyImported) counts.skipped += 1;
          else if (r.kind === 'lead') counts.created += 1;
          else counts.merged += 1;
        } catch {
          counts.failed += 1;
        }
      }
    }
  }

  await Integration.updateOne(
    { _id: doc._id },
    { $set: { 'meta.lastSyncAt': new Date(startedAt.getTime() - OVERLAP_MS) } }
  ).setOptions({ skipTenant: true });
  counts.errors = counts.errors.slice(0, 5);
  return counts;
}

let running = false;

async function runAutoSync() {
  if (running) return;
  running = true;
  try {
    // No tenant context: a deliberate cross-tenant sweep, each integration then handled inside
    // its own organization.
    const rows = await Integration.find({
      type: 'meta',
      isActive: true,
      'meta.connectedAt': { $ne: null },
      'meta.pages.0': { $exists: true },
    }).select('+meta.pages.accessToken +meta.pageAccessToken +meta.appSecret');

    for (const doc of rows) {
      try {
        const r = await runWithTenant(doc.organization, () => syncMetaIntegration(doc));
        if (r.created || r.merged) {
          console.log(`[meta-sync] ${doc.name}: ${r.created} new, ${r.merged} merged`);
        }
        if (r.errors.length) {
          await Integration.record(doc._id, { kind: 'error', message: `Automatic import: ${r.errors[0]}` }).catch(() => {});
        }
      } catch (e) {
        await Integration.record(doc._id, { kind: 'error', message: `Automatic import failed: ${e.message}` }).catch(() => {});
      }
    }
  } catch (e) {
    console.error('[meta-sync]', e.message);
  } finally {
    running = false;
  }
}

/** Starts the background import. Set META_AUTO_SYNC=false to turn it off. */
export function startMetaAutoSync() {
  if (process.env.META_AUTO_SYNC === 'false') return;
  setTimeout(runAutoSync, 60 * 1000).unref();
  setInterval(runAutoSync, AUTO_SYNC_EVERY_MS).unref();
}
