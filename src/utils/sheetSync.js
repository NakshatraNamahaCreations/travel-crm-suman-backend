import crypto from 'node:crypto';
import XLSX from 'xlsx';
import { Integration } from '../models/Integration.js';
import { runWithTenant } from '../tenant/context.js';
import { ingestAndRecord } from './integrationLead.js';

/**
 * Leads from a Google Sheet or an Excel/CSV file on Google Drive.
 *
 * The company pastes the share link (shared as "Anyone with the link can view"). Every few
 * seconds the sheet is downloaded and each row not seen before becomes a lead through the same
 * path as Google Ads / Meta leads: duplicate check, source, auto-assignment, event log.
 *
 * Only Google addresses are ever fetched, and the address is built here from the file id, never
 * taken as typed, so the link box cannot be used to make the server call anything else.
 */

// Every 10 seconds by default (SHEET_SYNC_SECONDS in .env changes it, never under 5). Reads
// never overlap: a slow read makes the next one wait rather than pile up.
const SYNC_EVERY_MS = Math.max(5, Number(process.env.SHEET_SYNC_SECONDS) || 10) * 1000;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_NEW_ROWS_PER_SYNC = 500;
const MAX_SEEN = 50000;

/* ------------------------------- the link ------------------------------- */

/** Works out what to download from a pasted Google link. Throws a readable error otherwise. */
export function parseSheetLink(raw) {
  const text = String(raw || '').trim();
  let u;
  try { u = new URL(text); } catch { throw badLink(); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw badLink();
  const host = u.hostname.toLowerCase();
  const gid = (u.hash.match(/gid=(\d+)/) || u.search.match(/gid=(\d+)/) || [])[1];
  const gidPart = gid ? `&gid=${gid}` : '';

  if (host === 'docs.google.com') {
    // Published to the web: /spreadsheets/d/e/<pubId>/pubhtml
    const pub = u.pathname.match(/^\/spreadsheets\/d\/e\/([\w-]{20,})/);
    if (pub) return { kind: 'published', fetchUrl: `https://docs.google.com/spreadsheets/d/e/${pub[1]}/pub?output=csv${gidPart}` };
    const id = u.pathname.match(/^\/spreadsheets\/d\/([\w-]{20,})/);
    if (id) return { kind: 'sheets', fetchUrl: `https://docs.google.com/spreadsheets/d/${id[1]}/export?format=csv${gidPart}` };
  }
  if (host === 'drive.google.com') {
    const id = (u.pathname.match(/\/file\/d\/([\w-]{20,})/) || [])[1] || u.searchParams.get('id');
    if (id && /^[\w-]{20,}$/.test(id)) return { kind: 'drive', fetchUrl: `https://drive.google.com/uc?export=download&id=${id}` };
  }
  throw badLink();
}

function badLink() {
  const e = new Error('Paste a Google Sheets link (docs.google.com/spreadsheets/…) or a Google Drive file link (drive.google.com/file/…).');
  e.status = 400;
  return e;
}

/* ------------------------------ download + read ------------------------------ */

/** Downloads the sheet and returns its rows as objects keyed by the header row. */
export async function fetchSheetRows(fetchUrl) {
  // Re-check: only ever the Google addresses parseSheetLink builds.
  if (!/^https:\/\/(docs|drive)\.google\.com\//.test(fetchUrl)) throw badLink();
  let res;
  try {
    res = await fetch(fetchUrl, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'TravelCRM-SheetImport/1.0' } });
  } catch (e) {
    throw withStatus(`Could not reach Google: ${e.name === 'TimeoutError' ? 'it took too long' : e.message}`, 502);
  }
  if (res.status === 401 || res.status === 403 || res.status === 404) throw notShared();
  if (!res.ok) throw withStatus(`Google answered ${res.status}. Check the link and try again.`, 502);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw withStatus('The file is larger than 10 MB.', 400);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_BYTES) throw withStatus('The file is larger than 10 MB.', 400);

  const type = String(res.headers.get('content-type') || '');
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b; // .xlsx
  const head = buf.subarray(0, 400).toString('utf8').trimStart().toLowerCase();
  // A private sheet answers with Google's sign-in page instead of the data.
  if (!isZip && (type.includes('text/html') || head.startsWith('<!doctype html') || head.startsWith('<html'))) throw notShared();

  let wb;
  try {
    wb = isZip || /\.xls|spreadsheetml|ms-excel/.test(type)
      ? XLSX.read(buf, { type: 'buffer', cellDates: false })
      : XLSX.read(buf.toString('utf8').replace(/^﻿/, ''), { type: 'string', raw: true });
  } catch {
    throw withStatus('Could not read the file. Use a Google Sheet, or an .xlsx / .csv file on Drive.', 400);
  }
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
  const headers = (XLSX.utils.sheet_to_json(ws, { header: 1, range: 0 })[0] || []).map((h) => String(h ?? '').trim()).filter(Boolean);
  return { rows, headers };
}

const withStatus = (msg, status) => Object.assign(new Error(msg), { status });
const notShared = () => withStatus('Google did not share the file. In the sheet click Share › General access › "Anyone with the link" › Viewer, then try again.', 400);

/* ------------------------------ row → lead ------------------------------ */

const norm = (k) => String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Header names people actually use, normalised (lower case, letters and digits only).
const FIELDS = {
  name: ['name', 'guestname', 'fullname', 'customername', 'clientname', 'travellername', 'yourname', 'leadname', 'contactname'],
  firstName: ['firstname', 'fname', 'givenname'],
  lastName: ['lastname', 'lname', 'surname', 'familyname'],
  phone: ['phone', 'phonenumber', 'phoneno', 'mobile', 'mobilenumber', 'mobileno', 'whatsapp', 'whatsappnumber', 'whatsappno', 'contact', 'contactnumber', 'contactno', 'number', 'cell'],
  email: ['email', 'emailaddress', 'emailid', 'mail', 'youremail'],
  destination: ['destination', 'tripdestination', 'wheretogo', 'place', 'package', 'tour', 'destinations'],
  startDate: ['startdate', 'traveldate', 'dateoftravel', 'tripdate', 'checkin', 'checkindate', 'departuredate', 'journeydate', 'fromdate'],
  nights: ['nights', 'noofnights', 'numberofnights', 'duration', 'night'],
  adults: ['adults', 'noofadults', 'numberofadults', 'pax', 'persons', 'travellers', 'travelers', 'guests', 'noofpax', 'adult'],
  children: ['children', 'kids', 'noofchildren', 'child', 'childrenages', 'childages'],
  city: ['city', 'fromcity', 'location', 'yourcity', 'hometown', 'state'],
  message: ['message', 'comments', 'comment', 'notes', 'note', 'remarks', 'requirement', 'requirements', 'query', 'enquiry', 'details'],
  externalId: ['leadid', 'id', 'enquiryid', 'tripid', 'referenceid', 'refid'],
};
const FIELD_OF = new Map(Object.entries(FIELDS).flatMap(([f, names]) => names.map((n) => [n, f])));

/** A day-first date (27/12/2026, 27-12-26) or anything Date understands (2026-12-27). */
export function parseDate(s) {
  const str = String(s ?? '').trim();
  if (!str) return undefined;
  const m = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    let [, d, mo, y] = m;
    if (y.length === 2) y = `20${y}`;
    // 12/27/2026 can only be month-first.
    if (+mo > 12 && +d <= 12) [d, mo] = [mo, d];
    const dt = new Date(Date.UTC(+y, +mo - 1, +d));
    return Number.isNaN(dt.getTime()) ? undefined : dt;
  }
  const dt = new Date(str);
  return Number.isNaN(dt.getTime()) ? undefined : dt;
}

const firstNumber = (v) => {
  const m = String(v ?? '').match(/\d+/);
  return m ? Number(m[0]) : undefined;
};

/** One sheet row as the lead fields createIntegrationLead understands. */
export function rowToLead(row) {
  const lead = { extra: {}, answers: [] };
  for (const [header, value] of Object.entries(row)) {
    const v = String(value ?? '').trim();
    if (!v) continue;
    lead.answers.push({ label: header, value: v });
    const f = FIELD_OF.get(norm(header));
    if (!f || lead[f] !== undefined) {
      if (!/^__empty/i.test(header)) lead.extra[header] = v;
      continue;
    }
    lead[f] = v;
  }
  if (!lead.name && (lead.firstName || lead.lastName)) lead.name = [lead.firstName, lead.lastName].filter(Boolean).join(' ');
  delete lead.firstName;
  delete lead.lastName;
  if (lead.startDate) lead.startDate = parseDate(lead.startDate);
  if (lead.nights) lead.nights = firstNumber(lead.nights);
  if (lead.adults) lead.adults = firstNumber(lead.adults);
  if (lead.children) {
    // "2", or ages "5, 8" (two children)
    const parts = String(lead.children).split(/[,;/]/).map((s) => s.trim()).filter(Boolean);
    lead.children = parts.length > 1 ? parts.length : firstNumber(lead.children) || 0;
  }
  return lead;
}

/** Stable id for a row: who it is, not where it sits, so sorting the sheet changes nothing. */
export function rowKey(lead) {
  const phone = String(lead.phone || '').replace(/\D/g, '').slice(-10);
  const email = String(lead.email || '').trim().toLowerCase();
  const name = String(lead.name || '').trim().toLowerCase();
  const own = String(lead.externalId || '').trim().toLowerCase();
  if (!phone && !email && !name && !own) return null;
  return crypto.createHash('sha256').update([own, phone, email, name].join('|')).digest('hex').slice(0, 20);
}

/* --------------------------------- sync --------------------------------- */

/**
 * Reads the sheet and imports rows not seen before. Must run inside the integration's tenant
 * context. `markOnly` records the current rows as seen without importing them (the "only new
 * rows from now on" choice when the sheet already holds old leads).
 */
export async function syncSheetIntegration(doc, { markOnly = false } = {}) {
  const counts = { rows: 0, created: 0, merged: 0, skipped: 0, failed: 0, pending: 0, errors: [] };
  const full = await Integration.findById(doc._id).select('+sheet.seen');
  if (!full?.sheet?.fetchUrl) throw withStatus('No sheet link saved', 400);

  let data;
  try {
    data = await fetchSheetRows(full.sheet.fetchUrl);
  } catch (e) {
    await Integration.updateOne({ _id: full._id }, { $set: { 'sheet.lastError': e.message, 'sheet.lastSyncAt': new Date() } }).setOptions({ skipTenant: true });
    throw e;
  }

  const seen = new Set(full.sheet.seen || []);
  const fresh = [];
  for (const row of data.rows) {
    const lead = rowToLead(row);
    const key = rowKey(lead);
    if (!key) continue; // blank row
    counts.rows += 1;
    if (seen.has(key)) { counts.skipped += 1; continue; }
    fresh.push({ key, lead });
  }

  const handled = [];
  for (const { key, lead } of fresh) {
    if (markOnly) { handled.push(key); counts.skipped += 1; continue; }
    if (handled.length >= MAX_NEW_ROWS_PER_SYNC) { counts.pending += 1; continue; }
    try {
      const r = await ingestAndRecord(full, { ...lead, externalId: lead.externalId ? `${lead.externalId}` : key, formName: full.name });
      if (r.kind === 'lead') counts.created += 1;
      else counts.merged += 1;
    } catch (e) {
      // A row with no phone or email is reported once, not on every read; fixing the row in
      // the sheet changes its key, so it is picked up again then.
      counts.failed += 1;
      if (counts.errors.length < 5) counts.errors.push(e.message);
    }
    handled.push(key);
  }

  const allSeen = [...seen, ...handled];
  // What happened to the newest rows, kept until the next read that finds new rows, so the
  // panel can say why a row did not become a new lead (same phone as a lead, or no phone).
  const change = handled.length
    ? { 'sheet.lastChange': { at: new Date(), created: counts.created, merged: counts.merged, failed: counts.failed, error: counts.errors[0] } }
    : {};
  await Integration.updateOne(
    { _id: full._id },
    {
      $set: {
        ...change,
        'sheet.seen': allSeen.slice(-MAX_SEEN),
        'sheet.lastSyncAt': new Date(),
        'sheet.lastRowCount': counts.rows,
        'sheet.headers': data.headers.slice(0, 60),
      },
      $unset: { 'sheet.lastError': 1 },
    }
  ).setOptions({ skipTenant: true });
  return counts;
}

let running = false;

async function runAutoSync() {
  if (running) return;
  running = true;
  try {
    // Every company's active sheets; each one then handled inside its own organization.
    const rows = await Integration.find({ type: 'google_sheet', isActive: true, 'sheet.fetchUrl': { $exists: true } });
    for (const doc of rows) {
      try {
        const r = await runWithTenant(doc.organization, () => syncSheetIntegration(doc));
        if (r.created || r.merged) console.log(`[sheet-sync] ${doc.name}: ${r.created} new, ${r.merged} merged`); // eslint-disable-line no-console
      } catch (e) {
        // Logged once per new problem, not every 5 minutes while the sheet stays unshared.
        if (doc.sheet?.lastError !== e.message) {
          await Integration.record(doc._id, { kind: 'error', message: `Automatic read failed: ${e.message}` }).catch(() => {});
        }
      }
    }
  } catch (e) {
    console.error('[sheet-sync]', e.message); // eslint-disable-line no-console
  } finally {
    running = false;
  }
}

/** Reads every linked sheet every few seconds (SYNC_EVERY_MS). SHEET_AUTO_SYNC=false turns it off. */
export function startSheetAutoSync() {
  if (process.env.SHEET_AUTO_SYNC === 'false') return;
  setTimeout(runAutoSync, 5 * 1000).unref();
  setInterval(runAutoSync, SYNC_EVERY_MS).unref();
}
