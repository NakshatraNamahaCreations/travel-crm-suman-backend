// The organization's own WhatsApp number: link it, watch it, unlink it.
//
// A tenant scans its own QR, and from then on every template this CRM sends for that tenant
// leaves from that handset. The gateway holds the session; this controller is the tenant-scoped
// door to it, so one company can never address another's session.

import { WhatsappConnection } from '../models/WhatsappConnection.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok, created } from '../utils/apiResponse.js';
import { env } from '../config/env.js';
import {
  createSession,
  deleteSession,
  findSessionByName,
  getSession,
  getSessionQr,
  logoutSession,
  openwaConfigured,
  startSession,
  stopSession,
} from '../utils/openwaGateway.js';

// Derived from the organization id, not its display name: gateway session names are unique, and
// two tenants may well both be called "Travels". Prefixed so a gateway shared with something
// else still shows which rows are ours.
// The gateway allows 50 characters (letters, digits, hyphens). A user id is unique on its own, so a
// personal session is named after the user alone: crm-u-<24 hex> is 30 characters.
const sessionNameFor = (orgId, personalFor = null) =>
  personalFor ? `crm-u-${String(personalFor)}` : `crm-${String(orgId)}`;

/**
 * Admins link the company's number; everyone else links their own. The company number carries
 * automatic messages and stands in for any user who has not linked one.
 */
export const personalScopeFor = (user) => (user && user.role !== 'admin' && user.role !== 'owner' ? user._id : null);

/**
 * The row for this organization, created empty on first use so later writes are plain updates.
 *
 * Upserted in one operation rather than read-then-create: the connection page polls, so two
 * requests can arrive together on a tenant that has no row yet and would otherwise each insert one.
 */
async function connectionRow(userId, personalFor = null) {
  return WhatsappConnection.findOneAndUpdate(
    { user: personalFor || null },
    { $setOnInsert: { status: 'none', createdBy: userId } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
}

/** What the client needs, with the gateway's credentials and internals kept on this side. */
const publicShape = (row) => ({
  connected: row.status === 'ready',
  status: row.status || 'none',
  phone: row.phone || null,
  pushName: row.pushName || null,
  connectedAt: row.connectedAt || null,
  lastError: row.lastError || null,
  hasSession: !!row.sessionId,
});

/**
 * Refresh the cached state from the gateway.
 *
 * The gateway is the authority: a handset can unlink a device without telling this server, so a
 * row saying 'ready' proves nothing on its own. A session the gateway no longer knows resets the
 * row to 'none' rather than leaving a dead id that every later send would fail against.
 */
async function refresh(row) {
  if (!row.sessionId) return row;
  const live = await getSession(row.sessionId);
  if (!live) {
    row.set({ sessionId: null, status: 'none', phone: null, pushName: null, connectedAt: null });
  } else {
    row.set({
      status: live.status || 'none',
      phone: live.phone || null,
      pushName: live.pushName || null,
      connectedAt: live.connectedAt || row.connectedAt,
      lastError: live.lastError || null,
    });
  }
  row.lastCheckedAt = new Date();
  await row.save();
  return row;
}

// ── Operations, free of req/res ──────────────────────────────────────────────
//
// Each runs inside whatever tenant context the caller established, so the tenant's own routes
// and the platform owner acting on a company's behalf share one implementation rather than two
// that could drift on something as consequential as which number sends.

/** Current link state, refreshed from the gateway. */
export async function readConnection(userId, personalFor = null) {
  if (!openwaConfigured()) return { configured: false, connected: false, status: 'not_configured' };
  const row = await refresh(await connectionRow(userId, personalFor));
  return { configured: true, scope: personalFor ? 'personal' : 'company', ...publicShape(row) };
}

/**
 * Gateway statuses that mean the session is already running, so asking it to start again is
 * both unnecessary and an error. `qr_ready` is the important one: that is a session showing a
 * QR and waiting to be scanned, which is exactly the state Connect is trying to reach.
 */
const RUNNING_STATUSES = new Set(['initializing', 'qr_ready', 'authenticating', 'ready']);

/** The gateway's way of saying "there was nothing to do", which is not a failure here. */
const isAlreadyStarted = (err) =>
  err?.statusCode === 400 && /already\s+started/i.test(String(err?.message || ''));

/** Create and start the session so a QR becomes available; reuses an existing one. */
export async function startConnection(orgId, userId, personalFor = null) {
  if (!openwaConfigured()) throw ApiError.badRequest('The WhatsApp gateway is not configured on this server');

  const row = await connectionRow(userId, personalFor);
  const name = sessionNameFor(orgId, personalFor);

  if (!row.sessionId) {
    // A session may already exist on the gateway from an earlier attempt whose row was lost;
    // adopt it instead of failing on the gateway's unique-name conflict.
    let session = await findSessionByName(name);
    if (!session) session = await createSession(name);
    row.set({ sessionId: session.id, sessionName: name, status: session.status || 'created' });
    await row.save();
  }

  const live = await getSession(row.sessionId);
  if (live?.status === 'ready') {
    // Already linked. Starting it again would be a no-op that leaves the caller waiting for a
    // QR that will never come.
    await refresh(row);
    return { configured: true, alreadyConnected: true, ...publicShape(row) };
  }

  // A session the gateway is already running must NOT be started again: it answers
  // 400 "Session is already started", which surfaced to the operator as a failure even though
  // the session was sitting at qr_ready with a perfectly good code waiting to be scanned.
  // Pressing Connect twice, or reopening the dialog, was enough to hit it.
  if (RUNNING_STATUSES.has(live?.status)) {
    row.set({ status: live.status, lastError: null });
    await row.save();
    return { configured: true, alreadyConnected: false, ...publicShape(row) };
  }

  let started;
  try {
    started = await startSession(row.sessionId);
  } catch (err) {
    // The status read above and this call are not atomic: the session can reach a running
    // state in between, and the gateway then rejects the start. That is the state we wanted,
    // so carry on and let the caller poll for the QR.
    if (!isAlreadyStarted(err)) throw err;
    started = await getSession(row.sessionId);
  }
  row.set({ status: started?.status || 'created', lastError: null });
  await row.save();
  return { configured: true, alreadyConnected: false, ...publicShape(row) };
}

/** The QR to scan, plus the state, so one poll answers both questions. */
export async function readQr(userId, personalFor = null) {
  const row = await connectionRow(userId, personalFor);
  if (!row.sessionId) throw ApiError.badRequest('Start a connection first');
  const qrCode = await getSessionQr(row.sessionId);
  await refresh(row);
  return { qrCode, ...publicShape(row) };
}

/** Unlink the handset but keep the session, so reconnecting is another scan, not a fresh setup. */
export async function endConnection(userId, personalFor = null) {
  const row = await connectionRow(userId, personalFor);
  if (!row.sessionId) return { configured: true, ...publicShape(row) };
  // logout unlinks the device; stop only halts the engine and would leave it linked.
  try {
    await logoutSession(row.sessionId);
  } catch {
    // Already logged out, or the engine never started: stopping is still worth attempting so the
    // gateway is not left holding a running browser for a session nobody is using.
    try { await stopSession(row.sessionId); } catch { /* nothing left to stop */ }
  }
  row.set({ status: 'stopped', phone: null, pushName: null, connectedAt: null });
  await row.save();
  return { configured: true, ...publicShape(row) };
}

/** Remove the session from the gateway entirely. */
export async function dropConnection(userId, personalFor = null) {
  const row = await connectionRow(userId, personalFor);
  if (row.sessionId) await deleteSession(row.sessionId);
  row.set({ sessionId: null, sessionName: null, status: 'none', phone: null, pushName: null, connectedAt: null });
  await row.save();
  return { configured: true, ...publicShape(row) };
}

// ── Tenant-facing handlers ───────────────────────────────────────────────────

/**
 * Whose number a request is about. A user always works on their own. An admin works on the
 * company number, or — with ?user=<id> — links or unlinks a team member's number for them, so
 * the admin can scan that person's phone without logging in as them.
 */
async function targetFor(req) {
  const own = personalScopeFor(req.user);
  if (own) return own;
  const id = String(req.query?.user || req.body?.user || '').trim();
  if (!id) return null;
  const member = /^[a-f0-9]{24}$/i.test(id) ? await User.findById(id).select('role').lean() : null;
  if (!member) throw ApiError.notFound('Team member not found');
  if (member.role === 'admin') throw ApiError.badRequest('An admin uses the company number');
  return member._id;
}

// GET /api/whatsapp-connection — current link state, refreshed from the gateway.
export const getConnection = asyncHandler(async (req, res) => {
  const personalFor = await targetFor(req);
  const state = await readConnection(req.user?._id, personalFor);
  if (state.configured === false) return ok(res, state);
  if (personalFor) {
    // A user without their own number still sends — from the company's. Say which.
    const company = await WhatsappConnection.findOne({ user: null }).select('status phone').lean();
    state.company = { connected: company?.status === 'ready', phone: company?.status === 'ready' ? company.phone : null };
  } else {
    // The admin sees every team member, linked or not, and can link a number for any of them.
    const [members, rows] = await Promise.all([
      User.find({ role: { $nin: ['admin', 'owner'] }, isActive: { $ne: false } }).select('name role').sort('name').lean(),
      WhatsappConnection.find({ user: { $ne: null } }).select('user status phone').lean(),
    ]);
    const byUser = new Map(rows.map((r) => [String(r.user), r]));
    state.team = members.map((m) => {
      const r = byUser.get(String(m._id));
      return { id: String(m._id), name: m.name, role: m.role, connected: r?.status === 'ready', phone: r?.status === 'ready' ? r.phone : null, hasSession: !!r?.sessionId };
    });
  }
  return ok(res, state);
});

// POST /api/whatsapp-connection/connect — create and start the session, so a QR becomes
// available. Safe to call again: an existing session is reused rather than duplicated.
export const connect = asyncHandler(async (req, res) => {
  const state = await startConnection(req.organization?._id ?? req.organization, req.user?._id, await targetFor(req));
  return state.alreadyConnected ? ok(res, state) : created(res, state);
});

// GET /api/whatsapp-connection/qr — the QR to scan, proxied so the gateway key stays server-side.
export const getQr = asyncHandler(async (req, res) => ok(res, await readQr(req.user?._id, await targetFor(req))));

// POST /api/whatsapp-connection/disconnect — unlink the handset but keep the session, so
// reconnecting is another scan rather than a fresh setup.
export const disconnect = asyncHandler(async (req, res) => ok(res, await endConnection(req.user?._id, await targetFor(req))));

// DELETE /api/whatsapp-connection — remove the session from the gateway entirely.
export const removeConnection = asyncHandler(async (req, res) => ok(res, await dropConnection(req.user?._id, await targetFor(req))));

/**
 * The gateway session that should carry this organization's messages.
 *
 * Only this organization's own linked number, and only while it is ready. `WhatsappConnection`
 * is tenant-scoped, so the lookup cannot see another company's row.
 *
 * There used to be a fallback here to a single session id named in the environment, left over
 * from the days before per-company linking. On a platform with several tenant companies that
 * fallback sent one company's guests a message from another company's WhatsApp number: every
 * organization that had not linked its own number — and any whose link had dropped out of
 * `ready` — quietly borrowed whichever session the variable happened to name. Returning null
 * instead makes the caller report "not connected", which is the truth.
 */
export async function resolveSessionId(sender = null) {
  // A user sending by hand goes out from their own linked number when they have one.
  const personalFor = personalScopeFor(sender);
  if (personalFor) {
    const own = await readySession(await WhatsappConnection.findOne({ user: personalFor }));
    if (own) return own;
  }
  return readySession(await WhatsappConnection.findOne({ user: null }));
}

async function readySession(row) {
  if (!row?.sessionId) return null;
  if (row.status === 'ready') return row.sessionId;
  // The stored status is only a cache, updated while someone has the Connection page open. A
  // company that scanned the QR and closed the page before the next poll stayed at 'qr_ready'
  // here forever, so every message was refused as "no number linked" while the phone showed the
  // device as linked. Ask the gateway before refusing.
  try {
    await refresh(row);
  } catch {
    return null;
  }
  return row.status === 'ready' ? row.sessionId : null;
}
