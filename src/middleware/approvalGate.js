import mongoose from 'mongoose';
import { EditApproval } from '../models/EditApproval.js';
import { userCan } from '../config/permissions.js';

/**
 * Admin approval for edits and deletes.
 *
 * Every signed-in CRM request passes through here (mounted right after protect + tenantContext).
 * For anyone who is not the company admin, a change to an existing record (PUT / PATCH / DELETE,
 * plus the few bulk-delete and merge actions sent as POST) needs a live grant for that record.
 * Without one the request is refused with 428 APPROVAL_REQUIRED, and the panel asks the person
 * for the code their admin received (routes/approval.routes.js).
 *
 * Deliberately free, so daily work does not wait on the admin: creating things, trip / quote /
 * booking status changes, comments and tasks, notifications, recording and verifying
 * instalment payments, and the person's own profile.
 */

const OID = /^[a-f0-9]{24}$/i;

// [method or '*', path pattern] relative to /api — always allowed.
const FREE = [
  ['*', /^\/notifications(\/|$)/],
  ['*', /^\/comments(\/|$)/],
  ['*', /^\/approvals(\/|$)/],
  ['PATCH', /^\/(queries|quotes|bookings)\/[a-f0-9]{24}\/status$/i],
  ['PATCH', /^\/installments\/[a-f0-9]{24}\/(payment|verify)$/i],
  ['PATCH', /^\/leads\/assignment\/team\/[a-f0-9]{24}$/i], // a rep marking themselves away
];

// POST actions that delete or overwrite existing records.
const GATED_POST = [
  [/^\/hotels\/merge$/, 'edit'],
  [/^\/(hotels|transport-services)\/bulk-delete$/, 'delete'],
  [/^\/options\/bulk-delete-unused$/, 'delete'],
];

/** What the admin is told is being changed. */
const NAMES = {
  queries: ['Trip', 'Query', 'queryNumber', 4],
  quotes: ['Quote', 'Quote', 'quoteNumber'],
  bookings: ['Booking', 'Booking', 'bookingNumber'],
  'service-bookings': ['Service booking', 'ServiceBooking'],
  payments: ['Payment', 'Payment'],
  installments: ['Instalment', 'Installment'],
  accounts: ['Account', 'Account'],
  transactions: ['Transaction', 'Transaction'],
  'proforma-invoices': ['Proforma invoice', 'ProformaInvoice', 'invoiceNumber'],
  'gst-invoices': ['GST invoice', 'GstInvoice', 'invoiceNumber'],
  users: ['User', 'User'],
  teams: ['Team', 'Team'],
  destinations: ['Destination', 'Destination'],
  'query-sources': ['Trip source', 'QuerySource'],
  tags: ['Tag', 'Tag'],
  'inclusion-exclusions': ['Inclusion / exclusion', 'InclusionExclusion'],
  hotels: ['Hotel', 'Hotel'],
  'hotel-notes': ['Hotel note', 'HotelNote'],
  'hotel-prices': ['Hotel price', 'HotelPrice'],
  'transport-services': ['Transport service', 'TransportService'],
  'transport-prices': ['Transport price', 'TransportPrice'],
  'travel-activities': ['Activity', 'TravelActivity'],
  'travel-activity-prices': ['Activity price', 'TravelActivityPrice'],
  'whatsapp-templates': ['WhatsApp template', 'WhatsappTemplate'],
  'whatsapp-connection': ['WhatsApp connection'],
  integrations: ['Lead integration', 'Integration'],
  leads: ['Lead settings'],
  options: ['Option', 'Option'],
  'org-profile': ['Company profile'],
  'role-permissions': ['Role permissions'],
  states: ['State', 'State'],
  cities: ['City', 'City'],
};

const isAdmin = (user) => user?.role === 'admin' || user?.role === 'owner';

/** The request's path under /api, without the query string. */
const apiPath = (req) => String(req.originalUrl || '').split('?')[0].replace(/^\/api/, '');

/**
 * Which record a request changes: "quotes/<id>" for /quotes/<id>/…, or the collection alone
 * for settings-like paths with no id (/org-profile, /leads/capture).
 */
export function resourceOf(path) {
  const seg = path.split('/').filter(Boolean);
  if (!seg.length) return null;
  const id = seg.slice(1).find((s) => OID.test(s));
  return id ? `${seg[0]}/${id}` : seg[0];
}

/** null = no approval needed; otherwise { action, resource }. */
export function approvalNeeded(req) {
  if (isAdmin(req.user)) return null;
  const method = req.method.toUpperCase();
  const path = apiPath(req);
  if (FREE.some(([m, rx]) => (m === '*' || m === method) && rx.test(path))) return null;
  if (method === 'POST') {
    const hit = GATED_POST.find(([rx]) => rx.test(path));
    return hit ? { action: hit[1], resource: resourceOf(path) } : null;
  }
  if (method === 'PUT' || method === 'PATCH') return { action: 'edit', resource: resourceOf(path) };
  if (method === 'DELETE') return { action: 'delete', resource: resourceOf(path) };
  return null;
}

/** "Quote #5100004", "Trip #0002", "Hotel Sondarmall Palace", or just "Company profile". */
export async function labelFor(resource) {
  const [coll, id] = String(resource || '').split('/');
  const [noun, model, numberField, pad] = NAMES[coll] || [coll.replace(/-/g, ' ')];
  if (!id || !model || !mongoose.models[model]) return noun.charAt(0).toUpperCase() + noun.slice(1);
  try {
    const doc = await mongoose.models[model].findById(id).lean();
    if (!doc) return noun;
    const n = numberField && doc[numberField];
    if (n != null) return `${noun} #${pad ? String(n).padStart(pad, '0') : n}`;
    const name = doc.name || doc.title || doc.guest?.name || doc.hotelName || doc.email;
    return name ? `${noun} "${String(name).slice(0, 60)}"` : noun;
  } catch {
    return noun;
  }
}

/**
 * The role / permission checks (authorize, can) on the route this request will reach, found by
 * walking Express's router tree the same way Express will. Read-only: Layer.match only records
 * the match on the layer, which Express redoes itself when it gets there.
 */
function routeChecks(req) {
  const method = req.method.toLowerCase();
  const found = [];
  const walk = (stack, path) => {
    for (const layer of stack || []) {
      if (!layer.match(path)) continue;
      if (layer.route) {
        if (!layer.route._handles_method(method)) continue;
        found.push(...layer.route.stack.map((l) => l.handle));
        return true;
      }
      if (layer.handle?.stack) {
        // A mounted router: continue inside it with its prefix removed.
        const rest = path.slice(layer.path.length) || '/';
        if (walk(layer.handle.stack, rest.startsWith('/') ? rest : `/${rest}`)) return true;
        continue;
      }
      found.push(layer.handle); // router.use(middleware)
    }
    return false;
  };
  try {
    walk(req.app?._router?.stack, String(req.originalUrl || '').split('?')[0]);
  } catch {
    return [];
  }
  return found;
}

/** False when the route's own checks will refuse this person: no point asking an admin. */
function wouldBeAllowed(req) {
  const custom = req.organization?.rolePermissions;
  return routeChecks(req).every((fn) => {
    if (fn?._roles && !fn._roles.includes(req.user.role)) return false;
    if (fn?._perm && !userCan(req.user, fn._perm, custom)) return false;
    return true;
  });
}

export async function approvalGate(req, res, next) {
  try {
    const need = approvalNeeded(req);
    if (!need) return next();
    // Refused anyway (no permission for this): let the route say so in its usual words.
    if (!wouldBeAllowed(req)) return next();
    const grant = await EditApproval.exists({
      requester: req.user._id,
      resource: need.resource,
      action: need.action,
      status: 'granted',
      grantUntil: { $gt: new Date() },
    });
    if (grant) return next();
    return res.status(428).json({
      success: false,
      code: 'APPROVAL_REQUIRED',
      message: `Admin approval needed to ${need.action} this ${need.action === 'delete' ? 'item' : 'record'}. Ask your admin for the code.`,
      approval: { action: need.action, resource: need.resource, label: await labelFor(need.resource) },
    });
  } catch (e) {
    return next(e);
  }
}
