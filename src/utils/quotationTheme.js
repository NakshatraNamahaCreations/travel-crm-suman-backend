// Resolves how one organization's quotation document should look.
//
// The quotation used to read its cover art, colours and terms straight out of the static
// config in config/company.js — fine for a single-company deployment, wrong the moment a
// second tenant sends a quote, because every company's document came out branded as the
// first one's. This layer puts the organization's own settings on top and keeps the config
// as the fallback, so a tenant that has never opened the editor renders exactly what it
// rendered before.
//
// Nothing here throws. A quotation is a document an agent is trying to send to a guest right
// now; a malformed colour or a deleted banner must degrade to the default, not produce an
// error page.



// The palette the document was built with. Each key maps to one role rather than one element,
// so a tenant picking two colours gets a coherent document instead of having to name nineteen
// separate shades.
export const DEFAULT_COLORS = {
  primary: '#092a78', // headings, section bars, cover wordmark
  accent: '#f05a18', // prices, call-outs
  text: '#2c3d51', // body copy
  soft: '#9bd3ef', // hairline borders
  tint: '#eef4fb', // pale panel fills
};

export const COLOR_ROLES = [
  { key: 'primary', label: 'Headings & section bars', hint: 'The main brand colour. Used for titles, the cover and every section header.' },
  { key: 'accent', label: 'Prices & highlights', hint: 'Draws the eye to the package price and call-outs.' },
  { key: 'text', label: 'Body text', hint: 'Paragraphs and table content.' },
  { key: 'soft', label: 'Borders', hint: 'Hairlines around cards and tables.' },
  { key: 'tint', label: 'Panel background', hint: 'The pale fill behind boxed sections.' },
];

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A usable CSS colour, or null. Anything else is ignored rather than passed into the
 *  stylesheet, where a malformed value silently breaks the rule it belongs to. */
export function cleanColor(v) {
  const s = String(v ?? '').trim();
  return HEX.test(s) ? s.toLowerCase() : null;
}

/** Lighten/darken a hex colour by `amt` (-1..1). Used to derive the few shades the document
 *  needs either side of the chosen primary, so a tenant picks one colour and not four. */
export function shade(hex, amt) {
  const c = cleanColor(hex);
  if (!c) return hex;
  const n = parseInt(c.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const next = amt >= 0 ? v + (255 - v) * amt : v * (1 + amt);
    return Math.max(0, Math.min(255, Math.round(next)));
  });
  return '#' + ch.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Readable foreground for a given background — white on dark, near-black on light. */
export function readableOn(hex) {
  const c = cleanColor(hex);
  if (!c) return '#ffffff';
  const n = parseInt(c.slice(1), 16);
  // Rec. 601 luma: good enough for picking between two fixed foregrounds.
  const luma = (((n >> 16) & 255) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000;
  return luma > 150 ? '#13233a' : '#ffffff';
}

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

/**
 * The colours this organization's quotation should use, with every unset or malformed role
 * falling back to the document's original value.
 */
export function resolveColors(org) {
  const chosen = org?.quotation?.colors || {};
  const out = { ...DEFAULT_COLORS };
  for (const key of Object.keys(DEFAULT_COLORS)) {
    const c = cleanColor(chosen[key]);
    if (c) out[key] = c;
  }
  // A couple of shades the stylesheet needs that nobody should have to choose by hand.
  out.primaryDark = shade(out.primary, -0.25);
  out.primaryLight = shade(out.primary, 0.12);
  out.onPrimary = readableOn(out.primary);
  return out;
}

/**
 * Terms & Conditions sections, in order. They come only from Settings › Terms & Policies and
 * from the trip's destinations (Settings › Destinations); the quotation template no longer
 * has terms of its own. A destination's policy of a named kind (its own cancellation policy,
 * say) replaces the company's general one of that kind rather than printing both.
 */
export function resolveTerms(org, { doc = 'quotation', destinations = [] } = {}) {
  const company = activePolicies(org?.policies, doc);
  const own = [];
  const seen = new Set();
  for (const d of destinations || []) {
    if (!d || typeof d !== 'object') continue;
    const key = String(d._id || d.name);
    if (seen.has(key)) continue;
    seen.add(key);
    own.push(...activePolicies(d.policies, doc));
  }
  const replaced = new Set(own.map((p) => p.kind).filter((k) => k && k !== 'other'));
  return [...company.filter((p) => !replaced.has(p.kind)), ...own].map(policySection);
}

/**
 * The company's Terms & Policies (Settings › Terms & Policies) that print on this kind of
 * document ('quotation' | 'invoice' | 'voucher'), as term sections: one point per line.
 */
export function resolvePolicies(org, doc) {
  return activePolicies(org?.policies, doc).map(policySection);
}

function activePolicies(list, doc) {
  if (!Array.isArray(list)) return [];
  return [...list]
    .filter((p) => p?.showOn?.[doc] && !isBlank(p.title) && !isBlank(p.body))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

function policySection(p) {
  return {
    heading: String(p.title).trim(),
    intro: '',
    boxTitle: '',
    items: String(p.body)
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/, '').trim())
      .filter(Boolean),
  };
}

/**
 * The one-line booking terms under the price belonged to the quotation template's own terms,
 * which were removed (payment terms live in Terms & Policies). Layouts asking for it get ''.
 */
export function resolveBookingTerms() {
  return '';
}

/** Normalizes the words a banner matches on. */
const keywordsOf = (banner) =>
  String(banner?.match || banner?.label || '')
    .split('|')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

/**
 * Picks the cover banner for one quotation.
 *
 * Checked in order of how specific the evidence is:
 *   1. a banner pinned to one of the trip's Destination rows
 *   2. a banner whose keywords appear in a destination name or a hotel city
 *   3. the organization's default banner
 *   4. whatever the static config supplied (the behaviour before this existed)
 *
 * Keyword matching walks the NAMES in the order given, not the banners: the caller passes
 * destination names first, then hotel cities, then the package name, and the first name that
 * matches any banner wins. Walking banners instead would let a package still titled "Kashmir
 * Group Tour" put a Kashmir cover on a trip whose destination and every hotel say Andaman —
 * the stalest field in the quote would outvote the freshest ones.
 *
 * @param {object} org
 * @param {object} trip  from tripOf(): destination ids, then names in order of freshness
 * @returns {{image: string|null, source: string}}  `source` explains the choice, for debugging
 */
/**
 * The per-destination rule that applies to one trip, or null.
 *
 * Lifted out of pickBanner because two things are now chosen per destination — the cover
 * image and the layout — and a second copy of this walk would eventually disagree with the
 * first. A quotation laid out as Kerala but covered with the Andaman photograph is a harder
 * bug to see than either half alone.
 *
 * @param {object}   org
 * @param {object}   trip
 * @param {Function} [accept]  extra test a rule must pass (a cover needs an image; a layout
 *                             does not), so a row that only sets one of the two is skipped
 *                             for the other rather than blocking it.
 */
function matchRule(org, { destinationIds = [], names = [] } = {}, accept = () => true) {
  const rules = (org?.quotation?.banners || [])
    .filter((b) => b && accept(b))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (!rules.length) return null;

  const wantedIds = destinationIds.map((d) => String(d?._id || d)).filter(Boolean);
  const byId = rules.find((b) => b.destination && wantedIds.includes(String(b.destination)));
  if (byId) return { rule: byId, source: 'destination:' + byId.label };

  for (const raw of names) {
    const name = String(raw || '').toLowerCase().trim();
    if (!name) continue;
    // Rule order still breaks ties between two rules matching the SAME name.
    const hit = rules.find((b) => keywordsOf(b).some((k) => name.includes(k)));
    if (hit) return { rule: hit, source: 'keyword:' + hit.label };
  }
  return null;
}

/**
 * The trip facts the rules are matched against, in the order they are trusted.
 *
 * One function rather than the same four lines in every renderer and in the dispatcher: the
 * dispatcher picks the layout from this and the renderer picks the cover from it, and if the
 * two built it differently they could land on different destinations for the same quote.
 */
export function tripOf(quote) {
  const q = quote || {};
  const pkg = (q.packages || [])[q.selectedPackageIndex || 0] || {};
  return {
    destinationIds: (q.query?.destinations || []).map((d) => d?._id || d),
    names: [
      ...(q.query?.destinations || []).map((d) => d?.name || d),
      ...(q.packages || []).flatMap((p) => (p.hotels || []).map((h) => h.city)),
      pkg.name,
    ].filter(Boolean),
  };
}

export function pickBanner(org, trip) {
  const hit = matchRule(org, trip, (b) => b.image);
  if (hit) return { image: hit.rule.image, source: hit.source };

  const fallback = org?.quotation?.defaultBanner;
  if (fallback) return { image: fallback, source: 'default' };
  return { image: null, source: 'config' };
}

// Stock cover photos for a company that has set no banner, by the trip's place names. A cover
// that is only a blue block looks unfinished; a photo of the right kind of place does not.
const STOCK_COVERS = [
  { rx: /kashmir|srinagar|gulmarg|pahalgam|sonamarg|dal lake/i, id: '1595815771614-ade9d652a65d' },
  { rx: /ladakh|\bleh\b|himachal|manali|shimla|spiti|sikkim|gangtok|darjeeling|uttarakhand|nainital|mussoorie|auli|nepal|bhutan|switzerland|mountain|hill/i, id: '1464822759023-fed622ff2c3b' },
  { rx: /kerala|munnar|alleppey|alappuzha|kochi|cochin|backwater|thekkady/i, id: '1602216056096-3b40cc0c9944' },
  { rx: /rajasthan|jaipur|udaipur|jodhpur|jaisalmer|pushkar/i, id: '1477587458883-47145ed94245' },
  { rx: /agra|taj|delhi|golden triangle/i, id: '1524492412937-b28074a5d7da' },
  { rx: /bali|indonesia/i, id: '1537996194471-e657df975ab4' },
  { rx: /andaman|port blair|havelock|goa|maldives|lakshadweep|mauritius|phuket|krabi|beach|island/i, id: '1507525428034-b723cf961d3e' },
];
const STOCK_DEFAULT = '1488646953014-85cb44e25828';

/** A stock cover photo for this trip (destination names first, then hotel cities). */
export function stockCover(trip) {
  const names = (trip?.names || []).map((n) => String(n || ''));
  for (const n of names) {
    const hit = STOCK_COVERS.find((s) => s.rx.test(n));
    if (hit) return `https://images.unsplash.com/photo-${hit.id}?w=1600&q=75`;
  }
  return `https://images.unsplash.com/photo-${STOCK_DEFAULT}?w=1600&q=75`;
}

/**
 * Which layout this trip's destination asks for.
 *
 * A rule that names no layout is not an answer — it is a rule about the cover only — so the
 * search passes over it and the organization's own default decides. That way adding a cover
 * photograph for a destination never silently changes the shape of its document.
 *
 * @returns {{key: string|null, source: string}}
 */
export function pickTemplate(org, trip) {
  const hit = matchRule(org, trip, (b) => b.template);
  if (hit) return { key: hit.rule.template, source: hit.source };
  const fallback = org?.quotation?.template;
  return { key: fallback || null, source: fallback ? 'organization' : 'default' };
}

/** Everything the renderer needs, in one object. */
export function resolveQuotationTheme(org, trip) {
  return {
    colors: resolveColors(org),
    banner: pickBanner(org, trip),
    terms: resolveTerms(org, { destinations: trip?.destinations }),
    bookingTerms: resolveBookingTerms(org),
    advance: resolveAdvance(org),
  };
}

/** The "advance to confirm booking" line: printed only when the company switched it on
 *  (Quotation Template page), at the percentage it set there. */
export function resolveAdvance(org) {
  const a = org?.quotation?.advance;
  const pct = Number(a?.percent);
  return { show: a?.show === true, percent: pct >= 1 && pct <= 100 ? pct : 50 };
}

/**
 * The `:root` block injected into the document's stylesheet. The renderer's hard-coded hexes
 * were replaced with these variables, so one declaration re-themes the whole document.
 */
export function themeCss(colors) {
  return `:root{
  --q-primary:${colors.primary};
  --q-primary-dark:${colors.primaryDark};
  --q-primary-light:${colors.primaryLight};
  --q-on-primary:${colors.onPrimary};
  --q-accent:${colors.accent};
  --q-text:${colors.text};
  --q-soft:${colors.soft};
  --q-tint:${colors.tint};
}`;
}
