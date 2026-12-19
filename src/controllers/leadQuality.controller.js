import mongoose from 'mongoose';
import { Query } from '../models/Query.js';
import { Integration } from '../models/Integration.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok } from '../utils/apiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { ownScope, applyScope, canChangeLead } from '../utils/ownScope.js';
import { logActivity } from './activity.controller.js';
import { sendLeadStage, metaLeadIdOf } from '../utils/metaGraph.js';

// Lead quality: after calling a lead, the team marks it Qualified, Not Qualified or Not
// Answered. For a Meta lead-form lead the mark is also sent to Meta (Conversions API for CRM)
// when the integration has a Dataset ID and token, so Meta's ads optimise toward good leads.

export const LEAD_QUALITY = {
  qualified: 'Qualified',
  not_qualified: 'Not Qualified',
  not_answered: 'Not Answered',
};

const CAPI_SELECT = 'type isActive meta.datasetId +meta.capiToken';
const capiReady = (i) => i && i.type === 'meta' && i.meta?.datasetId && i.meta?.capiToken;

/**
 * Sends the mark to Meta when the lead came from a Meta lead form: straight from the Meta
 * webhook, or through a Google Sheet filled by Meta's lead export (its id looks like
 * "l:1234567890123456"). Uses the lead's own Meta integration, else this company's Meta
 * integration that has a Dataset ID and token.
 */
async function pushToMeta(query, quality) {
  const raw = query.attribution?.raw || {};
  const leadId = metaLeadIdOf(raw._externalId) || metaLeadIdOf(raw.leadgen_id) || metaLeadIdOf(raw.id);
  if (!leadId) return { skipped: true };
  let integ = null;
  if (raw._integrationType === 'meta' && raw._integration) {
    integ = await Integration.findById(raw._integration).select(CAPI_SELECT).lean();
  }
  if (!capiReady(integ)) {
    integ = await Integration.findOne({ type: 'meta', 'meta.datasetId': { $nin: [null, ''] } }).select(CAPI_SELECT).sort('-updatedAt').lean();
  }
  if (!capiReady(integ)) return { skipped: true };
  await sendLeadStage({ datasetId: integ.meta.datasetId, token: integ.meta.capiToken, leadId, stage: LEAD_QUALITY[quality] });
  return { sent: true };
}

/**
 * Sends marks made in the last days that never reached Meta — e.g. marked before the Dataset
 * ID and token were saved. Runs inside the company's tenant context. Returns counts.
 */
export async function sendPendingMarks({ days = 7, limit = 500 } = {}) {
  const since = new Date(Date.now() - days * 86400000);
  const rows = await Query.find({
    'leadQuality.status': { $in: Object.keys(LEAD_QUALITY) },
    'leadQuality.at': { $gte: since },
    'leadQuality.sentToMetaAt': { $exists: false },
  }).select('attribution.raw leadQuality').sort('-leadQuality.at').limit(limit);
  let sent = 0, failed = 0, skipped = 0;
  for (const q of rows) {
    try {
      const r = await pushToMeta(q, q.leadQuality.status);
      if (!r.sent) { skipped++; continue; }
      q.leadQuality.sentToMetaAt = new Date();
      q.leadQuality.metaError = undefined;
      sent++;
    } catch (e) {
      q.leadQuality.metaError = String(e.message || e).slice(0, 300);
      failed++;
    }
    q.markModified('leadQuality');
    await q.save().catch(() => {});
  }
  return { sent, failed, skipped };
}

// PATCH /api/queries/:id/quality  { quality: 'qualified' | 'not_qualified' | 'not_answered' | null }
// Anyone who can see the lead can mark it (a sales person only their own leads).
export const setLeadQuality = asyncHandler(async (req, res) => {
  const quality = req.body?.quality || null;
  if (quality && !LEAD_QUALITY[quality]) throw ApiError.badRequest('Unknown lead quality: ' + quality);
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound('Lead not found');
  const query = await Query.findOne(applyScope({ _id: req.params.id }, ownScope(req.user)));
  if (!query) throw ApiError.notFound('Lead not found');
  if (!canChangeLead(req.user, query)) throw ApiError.forbidden('You can view this lead but not change it — ask your admin for Trips › Edit.');

  const before = query.leadQuality?.status || null;
  query.leadQuality = quality ? { status: quality, at: new Date(), by: req.user._id } : undefined;

  if (quality && quality !== before) {
    try {
      const r = await pushToMeta(query, quality);
      if (r.sent) query.leadQuality.sentToMetaAt = new Date();
    } catch (e) {
      // The mark is still saved; the error is shown next to it so the admin can fix the setup.
      query.leadQuality.metaError = String(e.message || e).slice(0, 300);
    }
  }
  query.markModified('leadQuality');
  await query.save();
  if (quality !== before) {
    await logActivity(query._id, req.user._id, quality ? `marked the lead ${LEAD_QUALITY[quality]}` : 'cleared the lead quality', 'note').catch(() => {});
  }
  return ok(res, query.leadQuality || null);
});
