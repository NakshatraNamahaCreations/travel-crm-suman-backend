import XLSX from 'xlsx';
import { Query } from '../models/Query.js';
import { Destination } from '../models/Destination.js';
import { Comment } from '../models/Comment.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created, paginate } from '../utils/apiResponse.js';
import { QUERY_STATUSES, QUERY_STATUS_VALUES, DEAD_REASONS, DEAD_REASON_VALUES } from '../constants/queryStatus.js';
import { Quote } from '../models/Quote.js';
import { User } from '../models/User.js';
import { logActivity } from './activity.controller.js';
import { sendWhatsAppTemplate, whatsappEnabled } from '../utils/whatsapp.js';
import { WhatsappTemplate } from '../models/WhatsappTemplate.js';
import { DEFAULT_WHATSAPP_TEMPLATES } from '../config/whatsappTemplates.js';
import { resolveSessionId } from './whatsappConnection.controller.js';
import { autoSendTemplate } from '../utils/autoWhatsapp.js';
import { assignLead, recordManualOwner } from './leadAssignment.controller.js';
import { env } from '../config/env.js';
import { ownScope, applyScope, canChangeLead } from '../utils/ownScope.js';
import { assertLeadQuality, requireComment, noteOnLead, OPEN_LEAD_STATUSES } from '../utils/leadRules.js';
import { PENDING_FOLLOW_UP, parseFollowUpDate, hasPendingFollowUp, createFollowUp } from '../utils/followUps.js';

const LABEL = Object.fromEntries(QUERY_STATUSES.map((s) => [s.value, s.label]));

// The starter catalog's enquiry acknowledgement. A tenant may edit its copy or switch it off,
// but the key is the stable handle the automatic send looks it up by.
const AUTO_ENQUIRY_KEY = 'enquiry_received';

const POPULATE = [
  { path: 'source', select: 'name' },
  { path: 'salesTeam', select: 'name' },
  { path: 'tags', select: 'name color' },
  { path: 'destinations', select: 'name country' },
  { path: 'owner', select: 'name email' },
];

function buildFilter(query, user) {
  const filter = {};

  // Status tab. 'all' (or missing) returns everything.
  if (query.status && query.status !== 'all') {
    if (!QUERY_STATUS_VALUES.includes(query.status)) {
      throw ApiError.badRequest(`Unknown status: ${query.status}`);
    }
    filter.status = query.status;
  }

  // Search by query number, the agency's own reference, guest name, or phone number. The
  // reference is what staff read out on the phone ("your booking NA001"), so a guest quoting
  // it back has to find the trip.
  if (query.search) {
    const term = query.search.trim();
    const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const or = [{ 'guest.name': rx }, { 'guest.phones.number': rx }, { referenceId: rx }];
    const asNum = Number(term);
    if (!Number.isNaN(asNum)) or.push({ queryNumber: asNum });
    filter.$or = or;
  }

  // Comma-separated id lists → exact match (single) or $in (multiple).
  const idList = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);
  const oneOrMany = (v) => { const ids = idList(v); return ids.length > 1 ? { $in: ids } : ids[0]; };
  const dateRange = (after, before) => {
    const r = {};
    if (after) r.$gte = new Date(after);
    if (before) r.$lte = new Date(new Date(before).setHours(23, 59, 59, 999));
    return r;
  };

  if (query.owner) filter.owner = oneOrMany(query.owner);
  if (query.salesTeam) filter.salesTeam = query.salesTeam;
  if (query.source) filter.source = oneOrMany(query.source);
  if (query.destination) filter.destinations = oneOrMany(query.destination);
  if (query.tags) filter.tags = { $in: idList(query.tags) };
  if (query.createdAfter || query.createdBefore) filter.createdAt = dateRange(query.createdAfter, query.createdBefore);
  if (query.startAfter || query.startBefore) filter.startDate = dateRange(query.startAfter, query.startBefore);

  // Sales reps only see their own queries unless they're managers/admins.
  if (user && ['sales', 'operations'].includes(user.role) && query.mine !== 'false') {
    // default scope: own queries
  }
  return filter;
}

/* ---- Automatic date-based stage rolling ----
   converted → on_trip once the start date arrives, and
   converted/on_trip → past once the trip has ended (start + nights).
   Runs lazily (throttled) whenever the trips list / stats are viewed. */
let lastRollAt = 0;
async function rollTripStatuses() {
  const now = Date.now();
  if (now - lastRollAt < 5 * 60 * 1000) return; // at most every 5 minutes
  lastRollAt = now;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // Trip end = startDate + nights days (checkout day counts as still on trip).
  const endExpr = { $add: ['$startDate', { $multiply: [{ $ifNull: ['$nights', 0] }, 86400000] }] };
  try {
    await Query.updateMany(
      { status: { $in: ['converted', 'on_trip'] }, startDate: { $ne: null }, $expr: { $lt: [endExpr, today] } },
      { status: 'past' }
    );
    await Query.updateMany(
      { status: 'converted', startDate: { $ne: null, $lte: new Date() }, $expr: { $gte: [endExpr, today] } },
      { status: 'on_trip' }
    );
  } catch {
    /* non-fatal — the list still renders with current statuses */
  }
}

// GET /api/queries
export const listQueries = asyncHandler(async (req, res) => {
  await rollTripStatuses();
  // Non-admin/manager users see only trips they own or created.
  const filter = applyScope(buildFilter(req.query, req.user), ownScope(req.user));
  const sortParam = req.query.sort || '-createdAt';

  let items;
  let meta;
  if (sortParam === 'followupAsc' || sortParam === 'followupDesc') {
    // Follow-up date lives on Comment, not Query, so a field sort can't do it.
    // Rank all matching ids by their latest comment (no comment = oldest),
    // paginate the ranked ids, then fetch just that page.
    const allIds = (await Query.find(filter).select('_id')).map((d) => d._id);
    const rows = allIds.length
      ? await Comment.aggregate([
          { $match: { query: { $in: allIds } } },
          { $sort: { createdAt: -1 } },
          { $group: { _id: '$query', createdAt: { $first: '$createdAt' } } },
        ])
      : [];
    const at = Object.fromEntries(rows.map((r) => [String(r._id), new Date(r.createdAt).getTime()]));
    const dir = sortParam === 'followupAsc' ? 1 : -1;
    allIds.sort((a, b) => ((at[String(a)] || 0) - (at[String(b)] || 0)) * dir);
    meta = paginate(req.query, allIds.length);
    const pageIds = allIds.slice(meta.skip, meta.skip + meta.limit);
    const order = new Map(pageIds.map((id, i) => [String(id), i]));
    items = await Query.find({ _id: { $in: pageIds } }).populate(POPULATE);
    items.sort((a, b) => order.get(String(a._id)) - order.get(String(b._id)));
  } else {
    const total = await Query.countDocuments(filter);
    meta = paginate(req.query, total);
    items = await Query.find(filter)
      .populate(POPULATE)
      .sort(sortParam)
      .skip(meta.skip)
      .limit(meta.limit);
  }

  // Latest comment per query, for the list's Follow-up column.
  const ids = items.map((i) => i._id);
  let lastByQuery = {};
  const quoteByQuery = {};
  if (ids.length) {
    const rows = await Comment.aggregate([
      { $match: { query: { $in: ids } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: '$query', body: { $first: '$body' }, createdAt: { $first: '$createdAt' }, createdBy: { $first: '$createdBy' } } },
    ]);
    const userIds = [...new Set(rows.map((r) => String(r.createdBy)).filter((v) => v && v !== 'undefined'))];
    const users = userIds.length ? await User.find({ _id: { $in: userIds } }).select('name') : [];
    const nameOf = Object.fromEntries(users.map((u) => [String(u._id), u.name]));
    lastByQuery = Object.fromEntries(rows.map((r) => [String(r._id), { body: r.body, createdAt: r.createdAt, by: nameOf[String(r.createdBy)] || '' }]));

    // Latest quote per query — amount, author and time for the list cards.
    const quotes = await Quote.find({ query: { $in: ids } })
      .select('query pricing.total createdAt createdBy')
      .sort('-createdAt')
      .populate('createdBy', 'name');
    for (const qt of quotes) {
      const k = String(qt.query);
      if (!quoteByQuery[k]) quoteByQuery[k] = { total: qt.pricing?.total || 0, createdAt: qt.createdAt, by: qt.createdBy?.name || '' };
    }
  }
  const nextByQuery = {};
  if (ids.length) {
    const rows = await Comment.aggregate([
      { $match: { query: { $in: ids }, ...PENDING_FOLLOW_UP } },
      { $group: { _id: '$query', dueDate: { $min: '$dueDate' } } },
    ]);
    for (const r of rows) nextByQuery[String(r._id)] = r.dueDate;
  }
  const out = items.map((i) => {
    const o = i.toObject({ virtuals: true });
    o.lastComment = lastByQuery[String(i._id)] || null;
    o.nextFollowUp = nextByQuery[String(i._id)] || null;
    o.latestQuote = quoteByQuery[String(i._id)] || null;
    return o;
  });
  return ok(res, out, meta);
});

// GET /api/queries/stats  — counts per pipeline status (for the sidebar tabs)
export const queryStats = asyncHandler(async (req, res) => {
  await rollTripStatuses();
  const scope = ownScope(req.user);
  const rows = await Query.aggregate([
    ...(Object.keys(scope).length ? [{ $match: scope }] : []),
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const byStatus = Object.fromEntries(rows.map((r) => [r._id, r.count]));
  const counts = QUERY_STATUSES.map((s) => ({
    ...s,
    count: byStatus[s.value] || 0,
  }));
  const all = rows.reduce((sum, r) => sum + r.count, 0);
  return ok(res, { counts, all });
});

// GET /api/queries/:id
export const getQuery = asyncHandler(async (req, res) => {
  const item = await Query.findById(req.params.id)
    .populate(POPULATE)
    .populate('createdBy', 'name');
  if (!item) throw ApiError.notFound('Query not found');
  return ok(res, item);
});

// POST /api/queries
// Fires the enquiry acknowledgement for a freshly created query.
//
// Deliberately total: a WhatsApp problem must never fail the enquiry the agent just entered,
// so every outcome — off, not configured, no template, no phone, Gallabox refusing — is
// reported back as a reason instead of thrown. The reason rides along in the create response
// so the agent is told the guest was NOT messaged, rather than assuming they were.
async function autoAcknowledgeEnquiry(query, userId) {
  // Opt-in per deployment: turning this on starts messaging real guests the moment an agent
  // saves an enquiry, with nobody reviewing the first thing the company ever says to them.
  if (!env.whatsapp.autoEnquiry) return { sent: false, reason: 'disabled' };

  // Shares the path every other stage message takes (quotation sent, payment receipt, GST
  // invoice), so the acknowledgement follows the same rules: this organization's own linked
  // number, the tenant's own copy of the template when it has one — falling back to the
  // starter copy for an organization that never seeded it — nothing sent with an unfilled
  // placeholder, and every outcome written to the trip rather than thrown.
  return autoSendTemplate(AUTO_ENQUIRY_KEY, {
    query,
    onLog: (text) => logActivity(query._id, userId, text, 'note'),
  });
}

export const createQuery = asyncHandler(async (req, res) => {
  if (!req.body.startDate) throw ApiError.badRequest('Start Date is required');
  // Whether the agent picked an owner matters to routing: an explicit choice is a decision and
  // must not be overridden, while the default (whoever typed it in) is just a placeholder that
  // the assignment rules are allowed to replace.
  // The form fills in the logged-in user by default; for an admin or manager (who are not in
  // the rotation) that is the placeholder, not a choice, so the rules still route the lead.
  const selfDefault = String(req.body.owner || '') === String(req.user._id) && ['admin', 'manager'].includes(req.user.role);
  const ownerChosen = !!req.body.owner && !selfDefault;
  const payload = {
    ...req.body,
    createdBy: req.user._id,
    owner: req.body.owner || req.user._id,
  };
  const item = await Query.create(payload);
  await logActivity(item._id, req.user._id, 'created the query', 'created');
  let populated = await item.populate(POPULATE);

  // Route it, unless the agent named an owner themselves. Total by design — a routing problem
  // reports back as a reason and never fails the enquiry that was just typed in.
  let assignment = null;
  if (!ownerChosen) {
    assignment = await assignLead(populated, { actor: req.user._id });
    if (assignment.assigned) populated = await Query.findById(item._id).populate(POPULATE);
  } else {
    assignment = { assigned: false, reason: 'owner_chosen', reasons: ['Owner was chosen by hand on the form.'] };
    await recordManualOwner(item._id, item.owner, req.user._id, 'Owner chosen by hand on the form.');
  }

  // Populated first: the acknowledgement names the destination, which is a ref.
  const whatsapp = await autoAcknowledgeEnquiry(populated, req.user._id);
  return created(res, { ...populated.toObject(), whatsapp, assignment });
});

// --- CSV bulk upload ---
// Hand-rolled CSV parser (RFC-4180-ish) — avoids xlsx coercing values like
// a "6,8" children cell into the number 68.
function parseCsvText(text) {
  const rows = [];
  let field = '', row = [], inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
function rowMap(row) {
  const o = {};
  for (const k of Object.keys(row)) o[normKey(k)] = row[k];
  return o;
}
function parseCsvDate(s) {
  if (s == null || s === '') return undefined;
  const str = String(s).trim();
  const m = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/); // DD-MM-YYYY
  if (m) {
    let [, d, mo, y] = m;
    if (y.length === 2) y = '20' + y;
    const dt = new Date(Date.UTC(+y, +mo - 1, +d));
    return Number.isNaN(dt.getTime()) ? undefined : dt;
  }
  const dt = new Date(str);
  return Number.isNaN(dt.getTime()) ? undefined : dt;
}
async function resolveDestinations(namesStr, cache) {
  const names = String(namesStr || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  const ids = [];
  for (const name of names) {
    const key = name.toLowerCase();
    if (cache.has(key)) { ids.push(cache.get(key)); continue; }
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let d = await Destination.findOne({ name: new RegExp(`^${esc}$`, 'i') });
    if (!d) d = await Destination.create({ name, region: 'Imported' });
    cache.set(key, d._id);
    ids.push(d._id);
  }
  return ids;
}

// POST /api/queries/upload-csv  (multipart: file, optional source, owner)
export const uploadQueriesCsv = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('File field is required');
  let rows;
  try {
    const name = req.file.originalname || '';
    if (/\.(xlsx|xls)$/i.test(name)) {
      const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
      rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: false });
    } else {
      const matrix = parseCsvText(req.file.buffer.toString('utf8')).filter((r) => r.some((c) => String(c).trim() !== ''));
      const headers = (matrix[0] || []).map((h) => String(h).trim());
      rows = matrix.slice(1).map((r) => Object.fromEntries(headers.map((h, idx) => [h, r[idx] ?? ''])));
    }
  } catch {
    throw ApiError.badRequest('Could not read the file — save it as .csv or .xlsx and try again');
  }
  if (!rows.length) throw ApiError.badRequest('The file has no data rows');

  const destCache = new Map();
  const createdNumbers = [];
  // No Sales Person picked: each lead goes through lead automation (Auto Assignment), the same
  // as a website or sheet lead. Before, every row silently went to whoever uploaded the file.
  const autoAssign = !req.body.owner;
  let assigned = 0;
  const errors = [];
  let rowNum = 1; // header = row 1

  for (const raw of rows) {
    rowNum += 1;
    const r = rowMap(raw);
    if (!r.destination && !r.guestname && !r.phonenumber && !r.tripid) continue; // blank row
    try {
      const destinations = await resolveDestinations(r.destination, destCache);
      const children = String(r.children || '')
        .split(/[,;]/).map((s) => s.trim()).filter(Boolean)
        .map((a) => ({ age: Number(a) || 0 }));
      const phones = r.phonenumber
        ? [{ countryCode: '91', number: String(r.phonenumber).trim(), isPrimary: true }]
        : [];
      const q = await Query.create({
        source: req.body.source || undefined,
        owner: req.body.owner || req.user._id,
        createdBy: req.user._id,
        referenceId: r.tripid ? String(r.tripid).trim() : undefined,
        destinations,
        startDate: parseCsvDate(r.startdate),
        nights: Number(r.noofnights) || 0,
        pax: { adults: Number(r.noofadults) || 1, children },
        guest: {
          name: r.guestname ? String(r.guestname).trim() : undefined,
          email: r.email ? String(r.email).trim() : undefined,
          phones,
        },
        comments: r.comments ? String(r.comments).trim() : undefined,
        // Shows as "Excel / Google Sheet" on Lead Sources instead of "Direct / Unknown".
        attribution: {
          channel: 'import',
          firstChannel: 'import',
          lastChannel: 'import',
          tracked: true,
          formName: `File upload: ${String(req.file.originalname || 'file').slice(0, 80)}`,
        },
      });
      createdNumbers.push(q.queryNumber);
      if (!autoAssign) await recordManualOwner(q._id, q.owner, req.user._id, 'Sales Person chosen on the file upload.');
      if (autoAssign) {
        const a = await assignLead(q, { actor: req.user._id }).catch(() => null);
        if (a?.assigned) assigned += 1;
      }
    } catch (e) {
      errors.push({ row: rowNum, error: e.message });
    }
  }

  return ok(res, { created: createdNumbers.length, assigned, autoAssign, queryNumbers: createdNumbers, errors, totalRows: rows.length });
});

const CONVERTED_STATUSES = ['converted', 'on_trip', 'past'];
const sameDay = (a, b) => (a ? new Date(a).toISOString().slice(0, 10) : '') === (b ? new Date(b).toISOString().slice(0, 10) : '');
const samePax = (a, b) => (a?.adults || 0) === (b?.adults || 0)
  && JSON.stringify((a?.children || []).map((c) => Number(c.age) || 0)) === JSON.stringify((b?.children || []).map((c) => Number(c.age) || 0));

// PUT /api/queries/:id
export const updateQuery = asyncHandler(async (req, res) => {
  // Once a trip is converted, its dates / nights / pax are owned by the
  // converted quote (the booking, instalments and hotel lines all follow
  // it). Editing them here would put the trip out of step again, so those
  // changes are refused with a pointer to the right place.
  const current = await Query.findById(req.params.id).select('status startDate nights pax owner');
  if (!current) throw ApiError.notFound('Query not found');
  const ownerChanged = req.body.owner && String(req.body.owner) !== String(current.owner);
  // Stage changes go through PATCH /:id/status (lead quality + comment rules), never this edit.
  if (req.body.status !== undefined) delete req.body.status;
  if (CONVERTED_STATUSES.includes(current.status)) {
    const wantsStart = req.body.startDate !== undefined && !sameDay(req.body.startDate, current.startDate);
    const wantsNights = req.body.nights !== undefined && Number(req.body.nights) !== current.nights;
    const wantsPax = req.body.pax !== undefined && !samePax(req.body.pax, current.pax);
    if (wantsStart || wantsNights || wantsPax) {
      throw ApiError.badRequest('This trip is converted: change its dates, nights or pax on the converted quote (All Quotes → Edit Quote). The trip, booking and hotel lines follow that quote.');
    }
    delete req.body.startDate;
    delete req.body.nights;
    delete req.body.pax;
  }

  const item = await Query.findByIdAndUpdate(req.params.id, req.body, {
    new: true,
    runValidators: true,
  }).populate(POPULATE);
  if (ownerChanged) await recordManualOwner(req.params.id, req.body.owner, req.user._id, 'Owner changed by hand on the trip.');
  if (!item) throw ApiError.notFound('Query not found');
  // Keep open quotes in step with the trip's edited basics — start date,
  // duration and traveller count flow into draft/sent quotes (via save() so
  // pricing recomputes and the itinerary tops up new days). Accepted
  // (converted) quotes keep the configuration they were sold with.
  if (req.body.pax || req.body.nights !== undefined || req.body.startDate !== undefined) {
    const openQuotes = await Quote.find({ query: item._id, status: { $in: ['draft', 'sent'] } });
    for (const qt of openQuotes) {
      if (req.body.pax) qt.pax = item.pax;
      if (req.body.nights !== undefined) qt.nights = item.nights;
      if (req.body.startDate !== undefined) qt.startDate = item.startDate;
      await qt.save();
    }
  }
  return ok(res, item);
});

// PATCH /api/queries/:id/status
// Lifecycle rules: a query is dropped only *before* conversion; cancelled only *after*.
const BEFORE_CONVERT = ['new_query', 'in_progress', 'in_conversation'];
const AFTER_CONVERT = ['converted', 'on_trip'];

export const updateStatus = asyncHandler(async (req, res) => {
  const { status, lostReason, reminderOn, deadReason } = req.body;
  const note = String(req.body.comment || '').trim();
  if (!QUERY_STATUS_VALUES.includes(status)) {
    throw ApiError.badRequest(`Unknown status: ${status}`);
  }

  const current = await Query.findById(req.params.id);
  if (!current) throw ApiError.notFound('Query not found');
  if (!canChangeLead(req.user, current)) throw ApiError.forbidden('You can view this lead but not change it — ask your admin for Trips › Edit.');

  if (status === 'dropped' && !BEFORE_CONVERT.includes(current.status)) {
    throw ApiError.badRequest('A query can only be dropped before it is converted.');
  }
  if (status === 'canceled' && !AFTER_CONVERT.includes(current.status)) {
    throw ApiError.badRequest('A trip can only be cancelled after it is converted.');
  }

  // Dead Leads: in and out only with a written comment, so the notes show later why a lead was
  // given up on (or brought back) and by whom.
  const toDead = status === 'dead' && current.status !== 'dead';
  const fromDead = current.status === 'dead' && status !== 'dead';
  // In Conversation: the guest went quiet after the first talks and the team keeps trying.
  // Entered from New Query or In Progress only, and in and out with a comment, like Dead Leads.
  const toConv = status === 'in_conversation' && current.status !== 'in_conversation';
  // Back to the working list. Dead (own comment) and Dropped (own reason) are not counted here.
  const fromConv = current.status === 'in_conversation' && ['new_query', 'in_progress'].includes(status);
  if (toConv && !['new_query', 'in_progress'].includes(current.status)) {
    throw ApiError.badRequest('Only a New Query or In Progress lead can be moved to In Conversation.');
  }
  if (toDead) {
    if (!BEFORE_CONVERT.includes(current.status)) {
      throw ApiError.badRequest('Only a New Query, In Progress or In Conversation lead can be moved to Dead Leads.');
    }
    if (!DEAD_REASON_VALUES.includes(deadReason)) {
      throw ApiError.badRequest('Choose why: Not Answered or Not Interested.');
    }
  }
  // Every real stage move: lead quality marked first, and a written comment (sales agents
  // must not be able to deny later that they spoke to the guest).
  const moving = current.status !== status;
  if (moving) {
    assertLeadQuality(current);
    requireComment(note);
  }
  // A lead that stays open (New Query, In Conversation, In Progress) must keep a follow-up,
  // so the next call is never forgotten. Asked for unless one is already waiting.
  let followUpAt = null;
  if (moving && OPEN_LEAD_STATUSES.includes(status)) {
    if (req.body.followUpAt || !(await hasPendingFollowUp(current._id))) followUpAt = parseFollowUpDate(req.body.followUpAt);
  }

  const update = { status };
  if (['canceled', 'dropped'].includes(status) && lostReason) update.lostReason = lostReason;
  if (reminderOn !== undefined) update.reminderOn = reminderOn || undefined;
  if (toDead) Object.assign(update, { deadReason, deadAt: new Date(), deadBy: req.user._id });
  if (fromDead) update.$unset = { deadReason: 1, deadAt: 1, deadBy: 1 };
  const item = await Query.findByIdAndUpdate(req.params.id, update, { new: true }).populate(
    POPULATE
  );
  if (current.status !== status) {
    await logActivity(item._id, req.user._id, `updated stage from ${LABEL[current.status] || current.status} to ${LABEL[status] || status}`, 'stage');
  }
  if (moving) {
    const from = LABEL[current.status] || current.status;
    const to = LABEL[status] || status;
    const why = lostReason ? ` (${String(lostReason).trim()})` : '';
    let head = `Moved from ${from} to ${to}`;
    if (toDead) head = `Moved to Dead Leads (${DEAD_REASONS.find((r) => r.value === deadReason)?.label})`;
    else if (fromDead) head = `Moved back from Dead Leads to ${to}`;
    else if (toConv) head = 'Moved to In Conversation';
    else if (fromConv) head = `Moved from In Conversation to ${to}`;
    else if (status === 'dropped') head = `Dropped${why}`;
    else if (status === 'canceled') head = `Cancelled${why}`;
    await noteOnLead(item._id, req.user._id, `${head}: ${note}`);
  }
  if (followUpAt) {
    await createFollowUp({ queryId: item._id, userId: req.user._id, assignTo: current.owner, dueDate: followUpAt, body: `Follow-up: ${note}` });
  }
  return ok(res, item);
});

// DELETE /api/queries/:id  (admin/manager)
export const deleteQuery = asyncHandler(async (req, res) => {
  const item = await Query.findByIdAndDelete(req.params.id);
  if (!item) throw ApiError.notFound('Query not found');
  return ok(res, { id: req.params.id });
});

// POST /api/queries/:id/whatsapp-template  { templateName, bodyValues }
// Sends any approved Gallabox template to the trip's guest. Trip-scoped
// (rather than per-instalment) so every stage template — quotation,
// follow-up, confirmation, travel documents, review — sends the same way.
export const sendQueryWhatsAppTemplate = asyncHandler(async (req, res) => {
  const query = await Query.findById(req.params.id).select('guest queryNumber owner createdBy');
  if (!query) throw ApiError.notFound('Query not found');
  if (!canChangeLead(req.user, query)) throw ApiError.forbidden('You can view this lead but not change it — ask your admin for Trips › Edit.');

  const { templateName, bodyValues } = req.body;
  if (!String(templateName || '').trim()) throw ApiError.badRequest('Template name is required');

  const phone0 = (query.guest?.phones || []).find((p) => p.isPrimary) || query.guest?.phones?.[0];
  const phone = phone0 ? `${phone0.countryCode || '91'}${phone0.number || ''}` : '';
  if (!phone) throw ApiError.badRequest('This trip has no guest phone number to message');
  const guestName = [query.guest?.salutation, query.guest?.name].filter(Boolean).join(' ') || 'Guest';

  // The OpenWA transport sends finished text, so it needs the copy this name refers to. Looked
  // up server-side rather than trusted from the client: the body that reaches a guest must be
  // the tenant's stored template, not whatever a request body happened to carry. Falls back to
  // the starter catalog for a template the organization never seeded.
  const stored = await WhatsappTemplate.findOne({ name: templateName }).select('body').lean();
  const body = stored?.body || DEFAULT_WHATSAPP_TEMPLATES.find((t) => t.name === templateName)?.body;

  const result = await sendWhatsAppTemplate({
    phone,
    name: guestName,
    templateName,
    bodyValues,
    body,
    sessionId: env.whatsapp.provider === 'openwa' ? await resolveSessionId(req.user) : undefined,
  });
  await logActivity(query._id, req.user._id, `sent WhatsApp template "${templateName}"`, 'note');
  return ok(res, { sent: true, ...result });
});

// GET /api/queries/next-reference — what the agency's next trip reference will be.
//
// The New Query form fills its Reference ID box with this so the agent sees "NA001" rather than
// an empty field. It only looks: a form that is opened and abandoned must not leave a gap in
// the series, so the number is taken on save, not here.
export const nextReference = asyncHandler(async (req, res) => {
  const { peekReferenceId } = await import('../utils/referenceId.js');
  return ok(res, { referenceId: await peekReferenceId(req.organizationId) });
});

// GET /api/queries/export?format=csv|xlsx (plus the list's own filters)
//
// The trips/leads the user can see, as a spreadsheet. The first ten columns are the upload
// format, in the same order, so an exported file can be edited and imported again; the rest
// are what the list shows. Same scope as the list: sales staff export only their own.
const EXPORT_LIMIT = 20000;
export const exportQueries = asyncHandler(async (req, res) => {
  const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
  const filter = applyScope(buildFilter(req.query, req.user), ownScope(req.user));
  const sortParam = /^-?[A-Za-z.]+$/.test(req.query.sort || '') ? req.query.sort : '-createdAt';
  const items = await Query.find(filter).populate(POPULATE).sort(sortParam).limit(EXPORT_LIMIT).lean();

  const day = (d) => {
    if (!d) return '';
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return '';
    return `${String(dt.getUTCDate()).padStart(2, '0')}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${dt.getUTCFullYear()}`;
  };
  const phoneOf = (g) => {
    const p = (g?.phones || []).find((x) => x.isPrimary) || g?.phones?.[0];
    return p?.number ? String(p.number) : '';
  };
  const header = [
    'Destination', 'Start Date', 'No of Nights', 'Trip ID', 'Guest Name', 'Phone Number', 'Email', 'No of Adults', 'Children', 'Comments',
    'Query No', 'Status', 'Source', 'Sales Person', 'Tags', 'Created On',
  ];
  const rows = items.map((q) => [
    (q.destinations || []).map((d) => d?.name).filter(Boolean).join(', '),
    day(q.startDate),
    q.nights ?? '',
    q.referenceId || '',
    q.guest?.name || '',
    phoneOf(q.guest),
    q.guest?.email || '',
    q.pax?.adults ?? '',
    (q.pax?.children || []).map((c) => c?.age ?? '').join(','),
    q.comments || '',
    q.queryNumber ?? '',
    LABEL[q.status] || q.status || '',
    q.source?.name || '',
    q.owner?.name || '',
    (q.tags || []).map((t) => t?.name).filter(Boolean).join(', '),
    day(q.createdAt),
  ]);

  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  const stamp = new Date().toISOString().slice(0, 10);
  const name = `Leads-${stamp}.${format}`;
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('X-Total-Rows', String(rows.length));
  if (format === 'xlsx') {
    ws['!cols'] = header.map((h, i) => ({ wch: Math.min(40, Math.max(h.length + 2, ...rows.slice(0, 200).map((r) => String(r[i] ?? '').length + 1))) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Leads');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  // BOM so Excel opens the CSV as UTF-8 (names with accents, ₹).
  return res.send('\ufeff' + XLSX.utils.sheet_to_csv(ws));
});

// GET /api/queries/import-sample — the import columns with three example rows, as an Excel file.
export const importSampleXlsx = asyncHandler(async (req, res) => {
  const header = ['Destination', 'Start Date', 'No of Nights', 'Trip ID', 'Guest Name', 'Phone Number', 'Email', 'No of Adults', 'Children', 'Comments'];
  const rows = [
    ['Rajasthan', '20-12-2026', '9', '1231312', 'Sudhir M', '9999999999', 'sudhir@example.com', '4', '3,3,5,8', ''],
    ['Sikkim', '13-01-2026', '5', '', 'Anand SS', '', '', '4', '', 'Budget:56,000'],
    ['Kerala', '07-12-2026', '5', 'AB123232', 'Rajat Sharma', '', 'rajat@example.com', '6', '1,2', '5 star Hotels'],
  ];
  const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
  ws['!cols'] = header.map((h) => ({ wch: Math.max(14, h.length + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Leads');
  res.setHeader('Content-Disposition', 'attachment; filename="leads-import-sample.xlsx"');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  return res.send(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
});
