// Fine-grained permission catalog layered on top of roles.
//
// Each user's effective permission for a key is resolved as:
//   1. explicit per-user override (user.permissionOverrides[key], true/false) — wins if set
//   2. otherwise the role default (see ROLE_DEFAULTS / SUPER_ROLES below)
//
// The role defaults below intentionally mirror the pre-permission route
// `authorize(...)` lists, so turning the system on does not change any
// existing access — admins simply gain the ability to grant/revoke per user.

export const PERMISSION_MODULES = [
  { key: 'trips', label: 'Trips / Queries', actions: ['create', 'edit', 'delete'] },
  { key: 'quotes', label: 'Quotes & Itineraries', actions: ['create', 'edit', 'delete'] },
  { key: 'bookings', label: 'Bookings', actions: ['create', 'cancel'] },
  { key: 'payments', label: 'Payments', actions: ['create', 'cancel'] },
  { key: 'invoices', label: 'Invoices (Proforma / GST)', actions: ['create', 'edit', 'delete'] },
  { key: 'accounting', label: 'Accounts & Transactions', actions: ['create', 'edit', 'delete'] },
  { key: 'hotels', label: 'Hotels & Hotel Prices', actions: ['create', 'edit', 'delete'] },
  { key: 'transport', label: 'Transport & Prices', actions: ['create', 'edit', 'delete'] },
  { key: 'activities', label: 'Activities & Prices', actions: ['create', 'edit', 'delete'] },
  { key: 'masterdata', label: 'Destinations, Cities, Tags & Sources', actions: ['create', 'edit', 'delete'] },
  { key: 'teams', label: 'Teams', actions: ['create', 'edit', 'delete'] },
  { key: 'settings', label: 'Organization Profile', actions: ['edit'] },
  { key: 'imports', label: 'Excel Imports', actions: ['create'] },
  { key: 'users', label: 'Users', actions: ['create', 'edit', 'delete'] },
  { key: 'whatsapp', label: 'WhatsApp Templates', actions: ['create', 'edit', 'delete'] },
  { key: 'leads', label: 'Lead Sources, Tracking & Assignment', actions: ['edit', 'assign'] },
  // Read access to everyone's leads, trips and reports (not only the person's own). Changing
  // a lead that is not theirs still needs Trips › Edit.
  { key: 'data', label: 'Whole team data (read)', actions: ['view_all'] },
];

export const ACTION_LABELS = {
  create: 'Create / Add',
  edit: 'Edit',
  delete: 'Delete',
  cancel: 'Cancel / Delete',
  assign: 'Reassign leads',
  view_all: 'See all leads & reports',
};

// Pages under each top menu. Each page is a "view.<id>" key: ticked, the page shows in the
// menu and opens; unticked, it is hidden. `roles` are the staff roles that see it by default
// (admins and managers always see everything). `via` lists action keys that also open it for a
// person given one of them by hand before page ticks existed, so nobody loses a page they had.
const STAFF = ['sales', 'operations', 'accounts'];
// Marketing runs the lead side: sources, campaigns, tracking, integrations.
const MKT = ['marketing'];
const STAFF_MKT = [...STAFF, ...MKT];
export const PAGE_SECTIONS = [
  { key: 'trips', label: 'Trips', modules: ['trips', 'quotes', 'imports', 'data'], pages: [
    { id: 'trips', label: 'Trips', roles: STAFF_MKT },
    { id: 'sales_reports', label: 'Sales Reports', roles: STAFF_MKT },
    { id: 'trip_plan_requests', label: 'Trip Plan Requests', roles: STAFF },
  ] },
  { key: 'leads', label: 'Leads', modules: ['leads'], pages: [
    { id: 'lead_sources', label: 'Lead Sources', roles: STAFF_MKT },
    { id: 'lead_assignment', label: 'Auto Assignment', roles: MKT, via: ['leads.edit', 'leads.assign'] },
    { id: 'lead_integrations', label: 'Integrations', roles: MKT, via: ['leads.edit'] },
    { id: 'tracking_links', label: 'Tracking Links', roles: STAFF_MKT },
    { id: 'utm_capture', label: 'UTM Capture', roles: MKT, via: ['leads.edit'] },
    { id: 'lead_setup', label: 'Setup', roles: MKT, via: ['leads.edit'] },
  ] },
  { key: 'bookings', label: 'Bookings', modules: ['bookings'], pages: [
    { id: 'bookings', label: 'All Bookings', roles: STAFF },
    { id: 'hotel_bookings', label: 'Hotel Bookings', roles: STAFF },
    { id: 'hotel_checkins', label: 'Hotel Check-In/Outs', roles: STAFF },
    { id: 'operational_bookings', label: 'Operational Bookings', roles: STAFF },
    { id: 'quote_bookings_diff', label: 'Quote Bookings Diff', roles: STAFF },
  ] },
  { key: 'accounting', label: 'Accounting', modules: ['payments', 'invoices', 'accounting'], pages: [
    { id: 'incoming_payments', label: 'Incoming Payments', roles: ['accounts'], via: ['payments.create', 'payments.cancel'] },
    { id: 'outgoing_payments', label: 'Outgoing Payments', roles: ['accounts'], via: ['payments.create', 'payments.cancel'] },
    { id: 'invoices', label: 'Invoices', roles: ['accounts'], via: ['invoices.create', 'invoices.edit', 'invoices.delete'] },
    { id: 'trip_check_in_out', label: 'Trip Check In/Out Report', roles: ['accounts'], via: ['accounting.create', 'accounting.edit', 'accounting.delete'] },
    { id: 'accounts', label: 'Accounts', roles: ['accounts'], via: ['accounting.create', 'accounting.edit', 'accounting.delete'] },
    { id: 'transactions', label: 'Transactions', roles: ['accounts'], via: ['accounting.create', 'accounting.edit', 'accounting.delete'] },
  ] },
  { key: 'services', label: 'Services', modules: ['hotels', 'transport', 'activities'], pages: [
    { id: 'hotels', label: 'Hotels', roles: ['operations', 'sales'], via: ['hotels.create', 'hotels.edit', 'hotels.delete'] },
    { id: 'hotel_prices', label: 'Hotel Prices', roles: ['operations', 'sales'], via: ['hotels.create', 'hotels.edit', 'hotels.delete'] },
    { id: 'transport', label: 'Transport', roles: ['operations'], via: ['transport.create', 'transport.edit', 'transport.delete'] },
    { id: 'transport_prices', label: 'Transport Prices', roles: ['operations'], via: ['transport.create', 'transport.edit', 'transport.delete'] },
    { id: 'activities', label: 'Travel Activities', roles: ['operations'], via: ['activities.create', 'activities.edit', 'activities.delete'] },
    { id: 'activity_prices', label: 'Travel Activity Prices', roles: ['operations'], via: ['activities.create', 'activities.edit', 'activities.delete'] },
  ] },
  { key: 'whatsapp', label: 'WhatsApp', modules: ['whatsapp'], pages: [
    { id: 'whatsapp_connection', label: 'Connection', roles: STAFF_MKT, via: ['whatsapp.create', 'whatsapp.edit', 'whatsapp.delete'] },
    { id: 'whatsapp_templates', label: 'Message Templates', roles: MKT, via: ['whatsapp.create', 'whatsapp.edit', 'whatsapp.delete'] },
  ] },
  { key: 'settings', label: 'Settings', modules: ['users', 'settings', 'teams', 'masterdata'], pages: [
    { id: 'users', label: 'Users & Roles', via: ['users.create', 'users.edit', 'users.delete'] },
    { id: 'org_profile', label: 'Organization Profile', via: ['settings.edit'] },
    { id: 'quotation_template', label: 'Quotation Template', via: ['settings.edit'] },
    { id: 'terms_policies', label: 'Terms & Policies', via: ['settings.edit'] },
    { id: 'organization_teams', label: 'Organization & Teams', via: ['teams.create', 'teams.edit', 'teams.delete'] },
    { id: 'destinations', label: 'Destinations', via: ['masterdata.create', 'masterdata.edit', 'masterdata.delete'] },
    { id: 'cities', label: 'Cities / Towns', via: ['masterdata.create', 'masterdata.edit', 'masterdata.delete'] },
    { id: 'states', label: 'States / Regions', via: ['masterdata.create', 'masterdata.edit', 'masterdata.delete'] },
    { id: 'inclusions_exclusions', label: 'Inclusions & Exclusions', via: ['masterdata.create', 'masterdata.edit', 'masterdata.delete'] },
  ] },
];
export const PAGES = PAGE_SECTIONS.flatMap((s) => s.pages.map((pg) => ({ ...pg, key: 'view.' + pg.id, section: s.key })));
export const VIEW_PERMISSIONS = PAGES.map((pg) => pg.key);
const isView = (k) => String(k).startsWith('view.');
const pageViewsFor = (role) => PAGES.filter((pg) => (pg.roles || []).includes(role)).map((pg) => pg.key);

export const ALL_PERMISSIONS = [
  ...PERMISSION_MODULES.flatMap((m) => m.actions.map((a) => `${m.key}.${a}`)),
  ...VIEW_PERMISSIONS,
];

// Roles that implicitly hold every permission.
export const SUPER_ROLES = ['admin', 'manager'];

// Baseline grants for the remaining roles (mirrors previous route authorize lists).
const BASE = [
  'trips.create', 'trips.edit', 'bookings.create',
  // Quoting has always been part of the sales flow, so it stays with BASE to
  // avoid changing anyone's existing access when these keys were introduced.
  'quotes.create', 'quotes.edit',
];
const ROLE_ACTIONS = {
  // Sales add the hotels they quote; editing and deleting stay with operations.
  sales: [...BASE, 'hotels.create'],
  operations: [
    ...BASE,
    'hotels.create', 'hotels.edit', 'hotels.delete',
    'transport.create', 'transport.edit', 'transport.delete',
    'activities.create', 'activities.edit', 'activities.delete',
    'masterdata.create', 'masterdata.edit',
    'imports.create',
  ],
  // Marketing adds and edits leads, imports lead sheets, and manages lead sources, tracking,
  // integrations and message templates. Reassigning leads stays with managers unless ticked.
  // Read only: the whole team's data, no actions (the server also refuses every change).
  viewer: ['data.view_all'],
  marketing: [
    'data.view_all',
    'trips.create', 'trips.edit',
    'imports.create',
    'leads.edit',
    'whatsapp.create', 'whatsapp.edit',
  ],
  accounts: [
    ...BASE,
    'payments.create', 'payments.cancel',
    'invoices.create', 'invoices.edit', 'invoices.delete',
    'accounting.create', 'accounting.edit', 'accounting.delete',
  ],
};
// A viewer opens every page outside Settings.
const viewerPages = () => PAGES.filter((pg) => pg.section !== 'settings').map((pg) => pg.key);
export const ROLE_DEFAULTS = Object.fromEntries(
  Object.entries(ROLE_ACTIONS).map(([role, keys]) => [role, [...keys, ...(role === 'viewer' ? viewerPages() : pageViewsFor(role))]])
);

/**
 * What a role grants before any per-user override.
 *
 * The lists above are the starting point every organization gets. An agency that wants its
 * sales staff to raise invoices, or its operations team kept out of master data, saves its own
 * list against the role (Settings > Roles & Permissions) and that wins — per company, so one
 * agency's policy does not become everybody's.
 *
 * @param role    'sales' | 'operations' | 'accounts' | 'admin' | 'manager'
 * @param custom  the organization's saved lists, keyed by role (a Map or a plain object).
 *                Anything unset falls back to the built-in list for that role.
 */
export function roleDefaults(role, custom = null) {
  // Admin and manager run the company; they are deliberately not configurable, because a
  // policy that can remove an admin's own access to Settings can lock everyone out.
  if (SUPER_ROLES.includes(role)) return ALL_PERMISSIONS;

  const saved = custom && (typeof custom.get === 'function' ? custom.get(role) : custom[role]);
  if (Array.isArray(saved)) {
    const list = saved.filter((k) => ALL_PERMISSIONS.includes(k));
    // A list saved before page ticks existed has none: it keeps the pages the role saw then
    // (its built-in pages, plus any page one of its saved actions opened).
    // Marketing reads the whole team's leads: a role list saved before that key existed keeps it.
    if (['marketing', 'viewer'].includes(role) && !list.includes('data.view_all')) list.push('data.view_all');
    if (!list.some(isView)) {
      const pages = PAGES.filter((pg) => (pg.roles || []).includes(role) || (pg.via || []).some((k) => list.includes(k)));
      return [...list, ...pages.map((pg) => pg.key)];
    }
    return list;
  }
  return ROLE_DEFAULTS[role] || [];
}

// Permission keys are dotted ("bookings.cancel") but Mongoose Map keys cannot
// contain dots, so they are stored with ':' and translated at the persistence
// boundary. The API contract stays dotted in both directions.
export const encodePermissionKey = (k) => String(k).replace(/\./g, ':');
export const decodePermissionKey = (k) => String(k).replace(/:/g, '.');

// Reads an override from either a Mongoose Map or a plain object, accepting
// the stored (encoded) key and the dotted form for any pre-existing data.
function readOverride(overrides, key) {
  if (!overrides) return undefined;
  const enc = encodePermissionKey(key);
  if (typeof overrides.get === 'function') {
    const v = overrides.get(enc);
    return v === undefined ? overrides.get(key) : v;
  }
  return overrides[enc] === undefined ? overrides[key] : overrides[enc];
}

export function userCan(user, key, custom = null) {
  if (!user) return false;
  const ov = readOverride(user.permissionOverrides, key);
  if (ov !== undefined && ov !== null) return !!ov;
  if (roleDefaults(user.role, custom).includes(key)) return true;
  // Everyone links their own WhatsApp number there, so a role list saved before that existed
  // must not hide it.
  if (key === 'view.whatsapp_connection') return true;
  // A page nobody ticked or unticked for this person still opens when they were given one of
  // its actions by hand (e.g. a sales user ticked for "Hotels › Create" keeps Services › Hotels).
  if (isView(key)) {
    const page = PAGES.find((pg) => pg.key === key);
    return !!page?.via?.some((k) => readOverride(user.permissionOverrides, k) === true);
  }
  return false;
}

// Flat list of every permission this user effectively holds (sent to the client).
export function effectivePermissions(user, custom = null) {
  return ALL_PERMISSIONS.filter((k) => userCan(user, k, custom));
}
