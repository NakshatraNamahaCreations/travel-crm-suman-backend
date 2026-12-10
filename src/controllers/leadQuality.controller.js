import mongoose from 'mongoose';
import { Query } from '../models/Query.js';
import { Integration } from '../models/Integration.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok } from '../utils/apiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { ownScope, applyScope } from '../utils/ownScope.js';
import { logActivity } from './activity.controller.js';
import { sendLeadStage } from '../utils/metaGraph.js';

// Lead quality: after calling a lead, the team marks it Qualified, Not Qualified or Not
// Answered. For a Meta lead-form lead the mark is also sent to Meta (Conversions API for CRM)
// when the integration has a Dataset ID and token, so Meta's ads optimise toward good leads.

export const LEAD_QUALITY = {
  qualified: 'Qualified',
  not_qualified: 'Not Qualified',
  not_answered: 'Not Answered',
};

/** Sends the mark to Meta if this lead came from a Meta form and the integration is set up. */
async function pushToMeta(query, quality) {
  const raw = query.attribution?.raw || {};
  if (raw._integrationType !== 'meta' || !raw._externalId || !raw._integration) return { skipped: true };
  const integ = await Integration.findById(raw._integration).select('type meta.datasetId +meta.capiToken').lean();
  if (!integ || integ.type !== 'meta' || !integ.meta?.datasetId || !integ.meta?.capiToken) return { skipped: true };
  await sendLeadStage({ datasetId: integ.meta.datasetId, token: integ.meta.capiToken, leadId: raw._externalId, stage: LEAD_QUALITY[quality] });
  return { sent: true };
}

// PATCH /api/queries/:id/quality  { quality: 'qualified' | 'not_qualified' | 'not_answered' | null }
// Anyone who can see the lead can mark it (a sales person only their own leads).
export const setLeadQuality = asyncHandler(async (req, res) => {
  const quality = req.body?.quality || null;
  if (quality && !LEAD_QUALITY[quality]) throw ApiError.badRequest('Unknown lead quality: ' + quality);
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound('Lead not found');
  const query = await Query.findOne(applyScope({ _id: req.params.id }, ownScope(req.user)));
  if (!query) throw ApiError.notFound('Lead not found');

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
