import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Quote, pruneStaleAutoLines } from '../models/Quote.js';
import { Query } from '../models/Query.js';
import { InclusionExclusion } from '../models/InclusionExclusion.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created } from '../utils/apiResponse.js';
import { renderQuotation } from '../pdf/renderQuotation.js';
import { voucherHtml } from '../pdf/voucherHtml.js';
import { OrgProfile } from '../models/OrgProfile.js';
import { htmlToPdf } from '../pdf/renderPdf.js';
import { sendMail, emailEnabled, transportFor } from '../utils/mailer.js';
import {
  sendWhatsAppText, sendWhatsAppDocument, whatsappEnabled, CAPTION_LIMIT,
} from '../utils/whatsapp.js';
import { ensureShareToken, shareUrlFor } from '../utils/shareToken.js';
import { env } from '../config/env.js';
import { resolveSessionId } from './whatsappConnection.controller.js';
import { Booking } from '../models/Booking.js';
import { voucherExtrasFor } from '../pdf/voucherData.js';
import { quoteProfit } from '../utils/bookingSync.js';
import { autoSendTemplate } from '../utils/autoWhatsapp.js';
import { orgIdentity } from '../pdf/orgIdentity.js';
import { logActivity } from './activity.controller.js';
import { assertLeadQuality, requireComment, noteOnLead } from '../utils/leadRules.js';
import { syncBookingFromQuote } from '../utils/bookingSync.js';
import { resyncServiceBookings } from './serviceBooking.controller.js';
import { docFileName } from '../utils/docFileName.js';

// A converted quote is the contract behind its booking. After an in-place
// edit, push the change onto the booking, its unpaid instalments and the
// service booking lines, and note it in the trip's activity feed (in-place
// edits are otherwise invisible there).
async function afterConvertedEdit(quote, userId) {
  const sync = await syncBookingFromQuote(quote, userId);
  const inr = (n) => `${quote.currency || 'INR'} ${Math.round(n || 0).toLocaleString('en-IN')}`;
  let msg = `updated converted quote #${quote.quoteNumber} in place`;
  if (sync && sync.before.total !== sync.after.total) {
    msg += `: package price ${inr(sync.before.total)} → ${inr(sync.after.total)}; booking total and unpaid instalments adjusted`;
  } else if (sync) {
    msg += ` (package price unchanged at ${inr(sync.after.total)})`;
  }
  if (sync?.tripChanged && sync.basics?.startDate) {
    const when = new Date(sync.basics.startDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    msg += `; trip dates set to ${when}${sync.basics.nights != null ? `, ${sync.basics.nights}N` : ''}`;
  }
  if (sync) {
    // Service lines are derived from the quote too; keep them in step. A
    // failure here must not roll back the quote edit itself.
    const s = await resyncServiceBookings(quote.query, quote._id, userId).catch((err) => {
      // eslint-disable-next-line no-console
      console.error(`[quote] service booking re-sync failed for quote ${quote._id}:`, err);
      return null;
    });
    if (s && (s.added || s.updated || s.removed || s.flagged)) {
      const parts = [];
      if (s.updated) parts.push(`${s.updated} updated`);
      if (s.added) parts.push(`${s.added} added`);
      if (s.removed) parts.push(`${s.removed} removed`);
      if (s.flagged) parts.push(`${s.flagged} flagged for review`);
      msg += `; service bookings: ${parts.join(', ')}`;
    }
  }
  await logActivity(quote.query, userId, msg, 'quote');
}

const POPULATE = [
  { path: 'days.destination', select: 'name' },
  // The quotation prints whoever built it as the guest's holiday consultant, so their phone
  // is needed too — a consultant block with a name and no number is a dead end for the guest.
  { path: 'createdBy', select: 'name phone email' },
];

// Reflect a quote's value onto its parent query for the pipeline/reports.
async function syncQuery(queryId) {
  const latest = await Quote.findOne({ query: queryId }).sort('-createdAt');
  const accepted = await Quote.findOne({ query: queryId, status: 'accepted' }).sort('-updatedAt');
  await Query.findByIdAndUpdate(queryId, {
    quotedAmount: latest?.pricing?.total || 0,
    ...(accepted
      ? { bookedAmount: accepted.pricing.total, profit: quoteProfit(accepted) }
      : { bookedAmount: 0, profit: 0 }),
  });
}

// GET /api/quotes?query=<id>
export const listQuotes = asyncHandler(async (req, res) => {
  if (!req.query.query) throw ApiError.badRequest('query id is required');
  const quotes = await Quote.find({ query: req.query.query }).sort('-createdAt');
  return ok(res, quotes);
});

// GET /api/quotes/suggestions?search=&exclude=<queryId>&limit=
// Recent quotes across all trips, used as starting points for a new quote.
// search matches trip number or guest name.
export const quoteSuggestions = asyncHandler(async (req, res) => {
  const { search, exclude } = req.query;
  const limit = Math.min(Number(req.query.limit) || 6, 20);

  const filter = {};
  if (exclude) filter.query = { $ne: exclude };
  // Suggest only quotes of the same trip duration; an explicit search overrides this.
  if (req.query.nights && !search?.trim()) filter.nights = Number(req.query.nights);
  if (search?.trim()) {
    const term = search.trim();
    const or = [{ 'guest.name': new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }];
    const num = Number(term.replace(/\D/g, ''));
    if (num) or.push({ queryNumber: num });
    const matches = await Query.find({ $or: or }).select('_id').limit(100);
    filter.query = { ...(filter.query || {}), $in: matches.map((q) => q._id) };
  }

  const quotes = await Quote.find(filter)
    .sort('-createdAt')
    .limit(limit)
    .populate({ path: 'query', select: 'queryNumber guest destinations nights', populate: { path: 'destinations', select: 'name' } });
  return ok(res, quotes);
});

// POST /api/quotes/:id/clone  { query: <target trip id> }
// Copies an existing quote onto another trip as a fresh draft.
export const cloneQuote = asyncHandler(async (req, res) => {
  const source = await Quote.findById(req.params.id);
  if (!source) throw ApiError.notFound('Source quote not found');
  const target = await Query.findById(req.body.query);
  if (!target) throw ApiError.badRequest('Target trip not found');
  // A new quote moves a New Query / In Conversation lead to In Progress: lead quality first.
  if (['new_query', 'in_conversation'].includes(target.status)) assertLeadQuality(target);

  const src = source.toObject();
  // Drop subdocument _ids so Mongoose assigns fresh ones on the copy.
  const stripIds = (v) => JSON.parse(JSON.stringify(v, (k, val) => (k === '_id' ? undefined : val)));

  const quote = await Quote.create({
    query: target._id,
    title: src.title,
    currency: src.currency || target.currency || 'INR',
    startDate: target.startDate || src.startDate,
    nights: target.nights ?? src.nights,
    pax: target.pax || src.pax,
    packages: stripIds(src.packages || []),
    pricingStrategy: src.pricingStrategy,
    totalFoc: src.totalFoc,
    selectedPackageIndex: src.selectedPackageIndex,
    inclusions: src.inclusions,
    exclusions: src.exclusions,
    terms: src.terms,
    createdBy: req.user._id,
  });
  await syncQuery(target._id);
  await logActivity(target._id, req.user._id, `created quote from suggestion #${src.quoteNumber}`, 'quote');
  if (['new_query', 'in_conversation'].includes(target.status)) {
    await Query.findByIdAndUpdate(target._id, { status: 'in_progress' });
    await logActivity(target._id, req.user._id, `updated stage from ${target.status === 'new_query' ? 'New Query' : 'In Conversation'} to In Progress`, 'stage');
  }
  return created(res, quote);
});

// GET /api/quotes/:id
export const getQuote = asyncHandler(async (req, res) => {
  const quote = await Quote.findById(req.params.id)
    .populate(POPULATE)
    // owner: the trip's sales person, named in the sales-team copy of the Share Package message.
    .populate({
      path: 'query',
      select: 'queryNumber referenceId guest destinations nights startDate pax owner',
      populate: [{ path: 'destinations', select: 'name' }, { path: 'owner', select: 'name phone email' }],
    });
  if (!quote) throw ApiError.notFound('Quote not found');
  return ok(res, quote);
});

// POST /api/quotes
export const createQuote = asyncHandler(async (req, res) => {
  const query = await Query.findById(req.body.query);
  if (!query) throw ApiError.badRequest('Parent query not found');
  // A new quote moves a New Query / In Conversation lead to In Progress: lead quality first.
  if (['new_query', 'in_conversation'].includes(query.status)) assertLeadQuality(query);

  const quote = await Quote.create({
    ...req.body,
    createdBy: req.user._id,
    // Snapshot trip basics from the query if not supplied
    startDate: req.body.startDate || query.startDate,
    nights: req.body.nights ?? query.nights,
    pax: req.body.pax || query.pax,
    currency: req.body.currency || query.currency || 'INR',
  });
  await syncQuery(query._id);
  await logActivity(query._id, req.user._id, `gave quote with ${quote.currency} ${(quote.pricing?.total || 0).toLocaleString('en-IN')}`, 'quote');
  // Building the first quotation moves a brand-new lead into the In Progress stage.
  if (['new_query', 'in_conversation'].includes(query.status)) {
    await Query.findByIdAndUpdate(query._id, { status: 'in_progress' });
    await logActivity(query._id, req.user._id, `updated stage from ${query.status === 'new_query' ? 'New Query' : 'In Conversation'} to In Progress`, 'stage');
  }
  warmQuotePdfCache(quote._id, req.organizationId);

  // Send the guest the quotation as soon as it exists. This is where it belongs rather than on
  // a status change: nothing in the app ever calls PATCH /quotes/:id/status — an agent either
  // shares the quote (which sends its own message) or converts it — so a trigger hung off that
  // endpoint would never fire.
  await notifyGuestOfQuoteStatus(quote, 'sent', req.user?._id);
  return created(res, quote);
});

// PUT /api/quotes/:id
// Package the itinerary is built from (the selected option).
const selPkg = (q) => (q?.packages || [])[q?.selectedPackageIndex || 0] || (q?.packages || [])[0] || null;
const plain = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : v);

// Assign edited fields; when services change on a hand-customised itinerary,
// drop the day lines auto-written from services that are no longer there.
function applyQuoteEdits(quote, body, fields) {
  const prevPkg = quote.daysCustomized ? plain(selPkg(quote)) : null;
  for (const f of fields) if (body[f] !== undefined) quote[f] = body[f];
  if (prevPkg && body.days === undefined && (body.packages !== undefined || body.selectedPackageIndex !== undefined)) {
    const days = (quote.days || []).map((d) => ({ ...plain(d) }));
    quote.days = pruneStaleAutoLines(days, prevPkg, plain(selPkg(quote)));
  }
}

export const updateQuote = asyncHandler(async (req, res) => {
  const quote = await Quote.findById(req.params.id);
  if (!quote) throw ApiError.notFound('Quote not found');

  // Assign fields then save() so pre-validate pricing hook runs.
  const fields = [
    'title', 'currency', 'startDate', 'nights', 'pax', 'days', 'costItems',
    'markupType', 'markupValue', 'taxPercent', 'inclusions', 'exclusions', 'terms', 'status',
    'packages', 'pricingStrategy', 'totalFoc', 'selectedPackageIndex', 'daysCustomized',
  ];
  applyQuoteEdits(quote, req.body, fields);
  await quote.save();
  await syncQuery(quote.query);
  if (quote.status === 'accepted') await afterConvertedEdit(quote, req.user._id);
  warmQuotePdfCache(quote._id, req.organizationId);
  return ok(res, quote);
});

// POST /api/quotes/:id/revise — editing a quotation saves it as a NEW
// quotation (Sembark behaviour): the original stays in All Quotes as
// history and the revision becomes the trip's latest quote.
export const reviseQuote = asyncHandler(async (req, res) => {
  const source = await Quote.findById(req.params.id);
  if (!source) throw ApiError.notFound('Quote not found');

  // A converted (accepted) quote is bound to the live booking — it updates
  // in place no matter which endpoint the client called, so a stale bundle
  // can never spawn a duplicate of a sold quote.
  if (source.status === 'accepted') {
    const fields = [
      'title', 'currency', 'startDate', 'nights', 'pax', 'days', 'costItems',
      'markupType', 'markupValue', 'taxPercent', 'inclusions', 'exclusions', 'terms',
      'packages', 'pricingStrategy', 'totalFoc', 'selectedPackageIndex', 'daysCustomized',
    ];
    applyQuoteEdits(source, req.body, fields);
    await source.save();
    await syncQuery(source.query);
    await afterConvertedEdit(source, req.user._id);
    warmQuotePdfCache(source._id, req.organizationId);
    return ok(res, source);
  }

  const src = source.toObject();
  // Drop subdocument _ids so Mongoose assigns fresh ones on the copy.
  const stripIds = (v) => JSON.parse(JSON.stringify(v, (k, val) => (k === '_id' ? undefined : val)));
  // The builder sends freshly-picked refs as FULL master documents (a hotel/
  // activity object, not an id). stripIds would delete their _id too, leaving
  // an uncastable object — collapse every ref to its id first.
  const refId = (v) => (v && typeof v === 'object' ? v._id || v.id || undefined : v);
  const normalizePackages = (pkgs) => (pkgs || []).map((p) => ({
    ...p,
    hotels: (p.hotels || []).map((h) => ({ ...h, hotel: refId(h.hotel) })),
    transports: (p.transports || []).map((t) => ({ ...t, service: refId(t.service) })),
    activities: (p.activities || []).map((a) => ({ ...a, activity: refId(a.activity) })),
  }));

  const quote = await Quote.create({
    query: src.query,
    title: req.body.title ?? src.title,
    currency: req.body.currency || src.currency || 'INR',
    startDate: req.body.startDate ?? src.startDate,
    nights: req.body.nights ?? src.nights,
    pax: req.body.pax || src.pax,
    packages: stripIds(normalizePackages(req.body.packages ?? src.packages ?? [])),
    pricingStrategy: req.body.pricingStrategy ?? src.pricingStrategy,
    totalFoc: req.body.totalFoc ?? src.totalFoc,
    selectedPackageIndex: req.body.selectedPackageIndex ?? src.selectedPackageIndex,
    inclusions: req.body.inclusions ?? src.inclusions,
    exclusions: req.body.exclusions ?? src.exclusions,
    terms: req.body.terms ?? src.terms,
    // A hand-customized itinerary survives the revision.
    ...(src.daysCustomized ? { days: pruneStaleAutoLines(stripIds(src.days || []), selPkg(src), selPkg({ packages: req.body.packages ?? src.packages, selectedPackageIndex: req.body.selectedPackageIndex ?? src.selectedPackageIndex })), daysCustomized: true } : {}),
    createdBy: req.user._id,
  });
  await syncQuery(src.query);
  await logActivity(src.query, req.user._id, `revised quote #${src.quoteNumber} into new quote #${quote.quoteNumber} with ${quote.currency} ${(quote.pricing?.total || 0).toLocaleString('en-IN')}`, 'quote');
  warmQuotePdfCache(quote._id, req.organizationId);
  return created(res, quote);
});

// PATCH /api/quotes/:id/status
export const updateQuoteStatus = asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!['draft', 'sent', 'accepted', 'rejected'].includes(status)) {
    throw ApiError.badRequest('Invalid status');
  }
  const quote = await Quote.findById(req.params.id);
  if (!quote) throw ApiError.notFound('Quote not found');
  // Accepting converts the trip: lead quality marked and a comment, like any stage move.
  let acceptNote = '';
  if (status === 'accepted' && quote.status !== 'accepted') {
    const trip = await Query.findById(quote.query).select('status leadQuality');
    if (trip) assertLeadQuality(trip);
    acceptNote = requireComment(req.body.comment, 'accept this quote');
  }
  quote.status = status;
  await quote.save();

  // Accepting a quote converts the query. Only one quote per trip can be
  // accepted — demote any previously accepted quote back to 'sent'.
  if (status === 'accepted') {
    await Quote.updateMany({ query: quote.query, _id: { $ne: quote._id }, status: 'accepted' }, { status: 'sent' });
    await Query.findByIdAndUpdate(quote.query, { status: 'converted' });
    if (acceptNote) await noteOnLead(quote.query, req.user._id, `Quote #${quote.quoteNumber} accepted: ${acceptNote}`);
  }
  await syncQuery(quote.query);
  warmQuotePdfCache(quote._id, req.organizationId);

  // Tell the guest, at the two points in a quote's life that are about them: the quotation is
  // ready to read, and the package they accepted is confirmed. Both templates were written and
  // sitting in the catalogue unused.
  if (status === 'sent' || status === 'accepted') {
    await notifyGuestOfQuoteStatus(quote, status, req.user?._id);
  }
  return ok(res, quote);
});

/**
 * Message the guest when a quote reaches a state they care about.
 *
 * `sent` → the quotation, with a link they can open without logging in.
 * `accepted` → the confirmation, naming the hotels and transfers they just agreed to.
 *
 * The quote is reloaded fully populated because the message quotes its contents: hotel names
 * live on `packages.hotels`, and the lean document from the status update has only ids.
 *
 * Total by design — a WhatsApp problem must not undo an accepted quote.
 */
async function notifyGuestOfQuoteStatus(quote, status, userId) {
  try {
    const full = await loadFullQuote(quote._id);
    if (!full) return;
    // A quote with nothing in the selling price is still being built — the agent has entered
    // costs but not the price the guest pays. Sending it would message them "Package value:
    // ₹0", so it waits until the quote is priced.
    if (status === 'sent' && !(full.pricing?.total > 0)) {
      await logActivity(quote.query, userId,
        'WhatsApp quotation not sent — the package price is still 0', 'note');
      return;
    }
    const query = await Query.findById(quote.query).populate('destinations', 'name').lean();
    if (!query) return;
    const booking = await Booking.findOne({ query: quote.query }).lean();

    await autoSendTemplate(status === 'accepted' ? 'package_confirmed' : 'quotation_sent', {
      query,
      // `full` is the mongoose document the share token is written to, so it is passed as-is
      // rather than lean: minting the link must persist.
      context: { quote: full, booking },
      onLog: (text) => logActivity(quote.query, userId, text, 'note'),
    });
  } catch {
    // Nothing here may disturb the status the agent just set.
  }
}

// Everything the quotation document prints besides the quote's own fields. Shared by the
// saved-quote PDF and the live preview while a quote is being built, so the two match.
const DOCUMENT_POPULATE = [
  ...POPULATE,
  { path: 'query', select: 'queryNumber referenceId guest destinations nights startDate pax', populate: { path: 'destinations', select: 'name policies itinerary' } },
  { path: 'packages.hotels.hotel', select: 'name imageUrl imageUrl2 detailsLink address notes stars' },
  { path: 'packages.transports.service', select: 'startCity endCity imageUrl items.name items.description items.imageUrl' },
  // ticketTypes.imageUrl matters: each ferry operator/class carries its own
  // boat photo, which the itinerary prefers over the activity-level image.
  { path: 'packages.activities.activity', select: 'name imageUrl details ticketTypes.name ticketTypes.details ticketTypes.imageUrl ticketTypes.forService' },
];

// Load a quote fully populated for the PDF / email.
const VOUCHER_KIND = { trip: 'Voucher', hotels: 'Hotel-Vouchers', activity: 'Activity-Vouchers' };

export async function loadFullQuote(id) {
  const quote = await Quote.findById(id).populate(DOCUMENT_POPULATE);
  if (!quote) throw ApiError.notFound('Quote not found');
  return withDefaultInclusions(quote);
}

// POST /api/quotes/preview — the quotation document for a quote that is still being built,
// as HTML, for the live preview beside the quote form. Nothing is saved: the draft is built in
// memory from the form, priced by the same hook as a saved quote, and rendered by the same
// template as the PDF.
// A made-up quote for the template page's preview when the company has no quote yet.
const SAMPLE_QUOTE = {
  title: 'Sample Holiday Package',
  nights: 3,
  pax: { adults: 2, children: [] },
  currency: 'INR',
  pricingStrategy: 'overall',
  selectedPackageIndex: 0,
  inclusions: ['Daily breakfast', 'Airport transfers', 'Sightseeing as per itinerary'],
  exclusions: ['Flights', 'Personal expenses'],
  packages: [{
    name: 'Deluxe Package',
    hotels: [{ nights: [1, 2, 3], hotelName: 'Sample Beach Resort', mealPlan: 'CP', roomType: 'Deluxe Room', rooms: 1, ratePerNight: 12000 }],
    transports: [], extras: [], flights: [], inclusions: [],
    markupType: 'percent', markupValue: 10, taxName: 'GST', taxApplied: true, taxPercent: 5, taxOn: 'cost_markup', rounding: 1,
  }],
  guestName: 'Sample Guest',
};

// Template settings not saved yet (from the Quotation Template page) laid over the saved ones.
function withTemplateDraft(org, draft) {
  if (!draft || typeof draft !== 'object') return org;
  return { ...(org || {}), quotation: { ...(org?.quotation || {}), ...draft } };
}

// POST /api/quotes/preview  { sample: true, template: {…} } — the Quotation Template page's
// preview: the company's latest quote (or a sample one) rendered with the template settings
// on screen, saved or not.
async function previewTemplate(req, res, body) {
  const latest = await Quote.findOne({}).sort({ createdAt: -1 }).select('_id').lean();
  let quote;
  if (latest) {
    quote = await loadFullQuote(latest._id);
  } else {
    const start = new Date(); start.setDate(start.getDate() + 30);
    quote = new Quote({ ...SAMPLE_QUOTE, startDate: start, createdBy: req.user._id });
    await quote.validate().catch(() => {});
    await withDefaultInclusions(quote);
  }
  const org = await OrgProfile.getFor(req.organizationId).catch(() => null);
  return sendPreview(req, res, renderQuotation(quote.toObject(), withTemplateDraft(org?.toObject(), body.template)));
}

// The preview as HTML (default) or, with ?format=pdf, as the real PDF: the same pages, page
// breaks and all, that the guest receives.
async function sendPreview(req, res, html) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.query.format === 'pdf') {
    const pdf = await htmlToPdf(html);
    res.setHeader('Content-Type', 'application/pdf');
    return res.send(pdf);
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.send(html);
}

export const previewQuote = asyncHandler(async (req, res) => {
  const body = req.body || {};
  if (body.sample) return previewTemplate(req, res, body);
  const query = body.query ? await Query.findById(body.query).select('startDate nights pax currency').lean() : null;
  const draft = new Quote({
    ...body,
    createdBy: req.user._id,
    startDate: body.startDate || query?.startDate,
    nights: body.nights ?? query?.nights,
    pax: body.pax || query?.pax,
    currency: body.currency || query?.currency || 'INR',
  });
  // Runs the pricing hook. A half-built quote fails validation (no hotel picked yet, …) but is
  // still worth previewing, so the error is ignored.
  await draft.validate().catch(() => {});
  await Quote.populate(draft, DOCUMENT_POPULATE);
  await withDefaultInclusions(draft);
  const org = await OrgProfile.getFor(req.organizationId).catch(() => null);
  return sendPreview(req, res, renderQuotation(draft.toObject(), org?.toObject()));
});

async function withDefaultInclusions(quote) {
  // Fill dynamic defaults from the Inclusions/Exclusions master when the quote
  // has no lists of its own (config defaults remain the last-resort fallback).
  if (!quote.inclusions?.length || !quote.exclusions?.length) {
    const items = await InclusionExclusion.find({ isActive: { $ne: false } }).sort('order createdAt').lean();
    if (items.length) {
      if (!quote.inclusions?.length) quote.inclusions = items.filter((i) => i.type === 'inclusion').map((i) => i.text);
      if (!quote.exclusions?.length) quote.exclusions = items.filter((i) => i.type === 'exclusion').map((i) => i.text);
    }
  }
  return quote;
}

// GET /api/quotes/:id/voucher?type=trip|hotels|activity&format=html|pdf
// Booking vouchers for the Docs tab. `format=html` returns the document HTML
// for the on-screen preview; default renders the PDF.
export const quoteVoucher = asyncHandler(async (req, res) => {
  const quote = await loadFullQuote(req.params.id);
  const org = await OrgProfile.getFor(req.organizationId).catch(() => null);
  const on = (v) => v === '1' || v === 'true';
  // Driver, balance due, hotel confirmation nos. / addresses and arrival / departure.
  const extras = await voucherExtrasFor(quote);
  const html = voucherHtml(quote.toObject(), {
    org: org?.toObject(),
    type: ['trip', 'hotels', 'activity'].includes(req.query.type) ? req.query.type : 'trip',
    options: {
      ...extras,
      prices: on(req.query.prices),
      removeBranding: on(req.query.removeBranding),
      removeItinerary: on(req.query.removeItinerary),
      bankAccount: on(req.query.bankAccount),
      tnc: req.query.tnc == null ? true : on(req.query.tnc),
    },
  });
  if (req.query.format === 'html') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${docFileName(quote.query, VOUCHER_KIND[req.query.type] || 'Voucher')}"`);
    return res.send(html);
  }
  const pdf = await htmlToPdf(html);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${docFileName(quote.query, VOUCHER_KIND[req.query.type] || 'Voucher')}"`);
  return res.send(pdf);
});

/* ---- rendered-PDF cache ----
   The quotation only changes when the quote (or the org branding) changes, so
   the finished PDF is cached on disk keyed by both timestamps. A repeat
   download skips image fetching AND Chrome entirely and streams the file —
   the difference between ~5s and instant. Same directory as the image cache,
   so PDF_CACHE_DIR governs persistence for both. */
const pdfCacheDir = process.env.PDF_CACHE_DIR || path.join(os.tmpdir(), 'tcrm-img-cache');

/* What the cache key calls "the current look".
 *
 * This was a hand-written 'v20' with a comment asking whoever changed a template to bump it.
 * The first time a template actually changed, it was not bumped — so every download kept
 * serving the previous design off disk while the on-screen preview, which is never cached,
 * showed the new one. Two documents, same quote, different layouts, and nothing to suggest
 * why.
 *
 * It is derived from the renderers themselves now. Edit any of them and every cached PDF is
 * invalidated on the next start, with nobody having to remember. Read once at module load:
 * the files cannot change under a running process.
 */
const RENDER_VERSION = (() => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'pdf');
  const h = crypto.createHash('sha1');
  for (const f of ['renderQuotation.js', 'quotationHtml.js', 'quotationModernHtml.js', 'quotationPremiumHtml.js']) {
    try {
      h.update(fs.readFileSync(path.join(dir, f)));
    } catch {
      // A renderer that cannot be read still has to contribute something stable, or two
      // different sets of templates would share a cache key.
      h.update(f);
    }
  }
  return h.digest('hex').slice(0, 12);
})();

function quotePdfCacheFile(quote, org) {
  const stamp = crypto.createHash('sha1')
    .update(RENDER_VERSION)
    .update(String(quote._id))
    .update(String(new Date(quote.updatedAt || 0).getTime()))
    .update(String(new Date(org?.updatedAt || 0).getTime()))
    .digest('hex').slice(0, 16);
  return path.join(pdfCacheDir, `quote-${quote._id}-${stamp}.pdf`);
}

function writeQuotePdfCache(cacheFile, quoteId, pdf) {
  try {
    fs.mkdirSync(pdfCacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, pdf);
    // Drop renders of older versions of this quote.
    const prefix = `quote-${quoteId}-`;
    for (const f of fs.readdirSync(pdfCacheDir)) {
      if (f.startsWith(prefix) && path.join(pdfCacheDir, f) !== cacheFile) {
        fs.unlinkSync(path.join(pdfCacheDir, f));
      }
    }
  } catch { /* cache is best-effort */ }
}

/* Pre-warm: build the quotation PDF in the background right after a quote is
   saved, so the first download after an edit is served from cache like a
   static file instead of waiting ~5s for Chrome. Debounced per quote so a
   burst of consecutive saves renders once. Failures only cost the warm-up —
   the download endpoint still renders on demand. */
const warmTimers = new Map();
export function warmQuotePdfCache(quoteId, organizationId) {
  const key = String(quoteId);
  clearTimeout(warmTimers.get(key));
  warmTimers.set(key, setTimeout(async () => {
    warmTimers.delete(key);
    try {
      const quote = await loadFullQuote(key);
      const org = await OrgProfile.getFor(organizationId).catch(() => null);
      const cacheFile = quotePdfCacheFile(quote, org);
      if (fs.existsSync(cacheFile)) return;
      const t0 = Date.now();
      const pdf = await htmlToPdf(renderQuotation(quote.toObject(), org?.toObject()));
      writeQuotePdfCache(cacheFile, quote._id, pdf);
      console.log(`[pdf] pre-warmed quote #${quote.quoteNumber} in ${Date.now() - t0}ms`);
    } catch (e) {
      console.warn(`[pdf] pre-warm failed for quote ${key}:`, e.message);
    }
  }, 2000));
}

// GET /api/quotes/:id/pdf — server-rendered PDF (inline download).
// `?format=html` returns the document HTML instead, so the on-screen
// quotation preview shows EXACTLY what the PDF will look like.
export const quotePdf = asyncHandler(async (req, res) => {
  const quote = await loadFullQuote(req.params.id);
  const org = await OrgProfile.getFor(req.organizationId).catch(() => null);
  if (req.query.format === 'html') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${docFileName(quote.query, 'Quotation')}"`);
    return res.send(renderQuotation(quote.toObject(), org?.toObject()));
  }

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${docFileName(quote.query, 'Quotation')}"`);

  const cacheFile = quotePdfCacheFile(quote, org);
  try {
    if (fs.existsSync(cacheFile)) return res.send(fs.readFileSync(cacheFile));
  } catch { /* fall through to a fresh render */ }

  const pdf = await htmlToPdf(renderQuotation(quote.toObject(), org?.toObject()));
  writeQuotePdfCache(cacheFile, quote._id, pdf);
  return res.send(pdf);
});

// GET /api/quotes/email-status — whether a quotation can actually be emailed.
//
// Not just "is email configured": every quotation carries a PDF, and only SMTP can send an
// attachment, so an EmailJS-only setup can send the welcome mail and still not this.
export const emailStatus = asyncHandler(async (req, res) => ok(res, {
  enabled: !!transportFor({ attachments: [{}] }),
  anyEmail: emailEnabled(),
}));

// POST /api/quotes/:id/email — email the quotation PDF to the guest
export const emailQuote = asyncHandler(async (req, res) => {
  const quote = await loadFullQuote(req.params.id);
  const obj = quote.toObject();
  const to = req.body.email || obj.query?.guest?.email;
  if (!to) throw ApiError.badRequest('No recipient — guest has no email on file and none was provided');

  const org = await OrgProfile.getFor(req.organizationId).catch(() => null);
  const pdf = await htmlToPdf(renderQuotation(obj, org?.toObject()));
  const guestName = [obj.query?.guest?.salutation, obj.query?.guest?.name].filter(Boolean).join(' ') || 'Guest';
  const sender = orgIdentity(org?.toObject?.() || org);
  await sendMail({
    to,
    // Named after this tenant and this trip. It used to say "Maldives" and sign off with the
    // static config's agency, so a Kashmir quotation went out as a Maldives one from a
    // company the sender had never heard of.
    subject: `Your Tour Quotation #${quote.quoteNumber}${sender.name ? ` — ${sender.name}` : ''}`,
    html: `<p>Dear ${guestName},</p>
      <p>Thank you for your interest! Please find attached your tour quotation <b>#${quote.quoteNumber}</b>${obj.title ? ` (${obj.title})` : ''} totalling <b>₹${(obj.pricing?.total || 0).toLocaleString('en-IN')}</b>.</p>
      <p>Please go through it and let us know if you would like any changes.</p>
      <p>Warm regards,${sender.name ? `<br/>${sender.name}` : ''}${[sender.phone, sender.email].filter(Boolean).length ? `<br/>${[sender.phone, sender.email].filter(Boolean).join(' · ')}` : ''}</p>`,
    attachments: [{ filename: docFileName(quote.query, 'Quotation'), content: pdf }],
  });

  quote.status = 'sent';
  await quote.save();
  return ok(res, { sent: true, to, quoteNumber: quote.quoteNumber });
});

// POST /api/quotes/:id/share-email — email the composed Share Package summary
// (the HTML built in the share modal), optionally attaching the quotation PDF.
export const shareEmail = asyncHandler(async (req, res) => {
  const quote = await loadFullQuote(req.params.id);
  const obj = quote.toObject();
  // internal: the sales-team copy, with cost and margin. It goes only to the address typed in,
  // never falls back to the guest's, and does not mark the quote as sent to the customer.
  const internal = req.body.internal === true;
  const to = internal ? String(req.body.email || '').trim() : req.body.email || obj.query?.guest?.email;
  if (!to) {
    throw ApiError.badRequest(internal
      ? 'Enter the team member\'s email for the sales-team copy'
      : 'No recipient — guest has no email on file and none was provided');
  }
  const html = String(req.body.html || '').trim();
  if (!html) throw ApiError.badRequest('Nothing to send');

  const attachments = [];
  if (req.body.attachPdf) {
    const org = await OrgProfile.getFor(req.organizationId).catch(() => null);
    const pdf = await htmlToPdf(renderQuotation(obj, org?.toObject()));
    attachments.push({ filename: docFileName(quote.query, 'Quotation'), content: pdf });
  }

  await sendMail({
    to,
    subject: req.body.subject || (internal
      ? `Sales brief: Trip ${quote.query?.referenceId || quote.query?.queryNumber || ''} · Quote #${quote.quoteNumber} (internal)`
      : `Your Tour Package #${quote.quoteNumber}`),
    html,
    attachments,
  });

  if (!internal && quote.status === 'draft') {
    quote.status = 'sent';
    await quote.save();
  }
  return ok(res, { sent: true, to, quoteNumber: quote.quoteNumber });
});

// GET /api/quotes/whatsapp-status — whether the Gallabox WhatsApp API is configured
export const whatsappStatus = asyncHandler(async (req, res) => ok(res, { enabled: whatsappEnabled() }));

// POST /api/quotes/:id/whatsapp-share — send the composed Share Package text
// (built in the share modal) via the Gallabox WhatsApp Business API.
export const shareWhatsApp = asyncHandler(async (req, res) => {
  const quote = await Quote.findById(req.params.id)
    .populate({ path: 'query', select: 'queryNumber referenceId guest' });
  if (!quote) throw ApiError.notFound('Quote not found');

  const guest = quote.query?.guest || {};
  // internal: the sales-team copy (cost, margin). Sent only to the number given — never the
  // guest's by default — and it does not count as the quote being sent to the customer.
  const internal = req.body.internal === true;
  const phone = internal
    ? String(req.body.phone || '').trim()
    : req.body.phone || (guest.phones?.[0] && `${guest.phones[0].countryCode || '91'}${guest.phones[0].number || ''}`);
  if (internal && !phone) throw ApiError.badRequest('Enter the team member\'s WhatsApp number for the sales-team copy');
  const text = String(req.body.text || '').trim();
  if (!text) throw ApiError.badRequest('Nothing to send');

  // This organization's own linked number, so the guest hears from the company they enquired with.
  const sessionId = env.whatsapp.provider === 'openwa' ? await resolveSessionId(req.user) : undefined;
  const common = { phone, name: internal ? 'Team' : guest.name, sessionId };
  const markSent = async () => {
    if (!internal && quote.status === 'draft') { quote.status = 'sent'; await quote.save(); }
  };

  // Without this the message said "a detailed PDF itinerary is attached" and nothing was ever
  // attached — the guest was told to look for a file that did not exist.
  if (!req.body.attachPdf) {
    const result = await sendWhatsAppText({ ...common, text });
    await markSent();
    return ok(res, { sent: true, pdf: false, ...result });
  }

  const org = await OrgProfile.getFor(req.organizationId).catch(() => null);
  // The document needs the hotels, activities and the rest populated, like every other PDF.
  const full = await loadFullQuote(quote._id);
  const pdf = await htmlToPdf(renderQuotation(full.toObject(), org?.toObject()));
  const filename = docFileName(quote.query, 'Quotation');

  // Gallabox never takes the bytes — Meta's API fetches a URL itself — so a public link is
  // minted for that path. OpenWA gets the file directly and needs no link.
  let link = null;
  if (env.whatsapp.provider !== 'openwa') {
    link = shareUrlFor('quote', await ensureShareToken(quote));
  }

  // A package message is routinely longer than a caption may be. Rather than let the gateway
  // refuse the send, the long text goes first as its own message and the file follows.
  const captionFits = text.length <= CAPTION_LIMIT;
  if (!captionFits) await sendWhatsAppText({ ...common, text });

  const result = await sendWhatsAppDocument({
    ...common,
    base64: pdf.toString('base64'),
    link,
    filename,
    caption: captionFits ? text : `Quotation ${quote.quoteNumber || ''}`.trim(),
  });

  await markSent();
  return ok(res, { sent: true, pdf: true, filename, ...result });
});

// DELETE /api/quotes/:id
export const deleteQuote = asyncHandler(async (req, res) => {
  const quote = await Quote.findByIdAndDelete(req.params.id);
  if (!quote) throw ApiError.notFound('Quote not found');
  await syncQuery(quote.query);
  return ok(res, { id: req.params.id });
});
