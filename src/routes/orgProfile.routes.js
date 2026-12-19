import { Router } from 'express';
import { protect, can } from '../middleware/auth.js';
import { OrgProfile, POLICY_KINDS, POLICY_DOCS } from '../models/OrgProfile.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok } from '../utils/apiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { uploadImage, uploadImageUnique, cloudinaryEnabled } from '../utils/cloudinary.js';
import { DEFAULT_COLORS, COLOR_ROLES, cleanColor } from '../utils/quotationTheme.js';
import { QUOTATION_SECTIONS, QUOTATION_FONTS } from '../pdf/quotationOptions.js';
import { QUOTATION_TEMPLATES } from '../pdf/renderQuotation.js';
import { checkGstin } from '../utils/gstin.js';


const router = Router();
router.use(protect);

// Caps. A quotation with forty cover banners is a mistake rather than a requirement, and
// without a limit one tenant's settings document can grow until it is slow to load on every
// PDF render.
const MAX_BANNERS = 30;
const MAX_TERM_SECTIONS = 40;
const MAX_TERM_ITEMS = 60;
// Four is what the cover band was designed around; past six the cells are too narrow to read.
const MAX_ACCREDITATIONS = 6;
// Four fill the WHY US grid and the rest ride on the page after it, which holds four more.
const MAX_REVIEW_IMAGES = 8;
const MAX_REVIEW_LINKS = 6;

/** Pushes a freshly-picked image to Cloudinary and keeps only the CDN url. Falls back to
 *  storing the data URI inline, because a quotation that renders with a heavy inline image is
 *  better than one whose cover silently vanished. */
async function hostImage(value, { publicId, folder } = {}) {
  if (typeof value !== 'string' || !value.startsWith('data:')) return value;
  if (!cloudinaryEnabled()) return value;
  try {
    // A fixed public id overwrites the previous image in that slot (logo, default banner);
    // a folder mints a new id each time, which is what a list of banners needs — replacing
    // one must not silently overwrite another's artwork.
    const url = publicId ? await uploadImage(value, publicId) : await uploadImageUnique(value, folder);
    return url || value;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[cloudinary] upload failed for ${publicId || folder}: ${err.message} — storing inline`);
    return value;
  }
}

const MAX_POLICIES = 20;
const MAX_POLICY_CHARS = 20000;

/** Validates the Terms & Policies list. Rows with neither a title nor text are dropped, so an
 *  empty row the user added and never filled does not block the save. */
function cleanPolicies(input) {
  if (!Array.isArray(input)) throw ApiError.badRequest('Invalid policies');
  const rows = input.filter((p) => p && (String(p.title || '').trim() || String(p.body || '').trim()));
  if (rows.length > MAX_POLICIES) throw ApiError.badRequest(`At most ${MAX_POLICIES} policies`);
  return rows.map((p, i) => {
    const title = String(p.title || '').trim().slice(0, 120);
    if (!title) throw ApiError.badRequest(`Policy ${i + 1} needs a title`);
    const body = String(p.body || '').replace(/\r\n/g, '\n').trim();
    if (body.length > MAX_POLICY_CHARS) throw ApiError.badRequest(`"${title}" is too long (max ${MAX_POLICY_CHARS} characters)`);
    const showOn = {};
    for (const d of POLICY_DOCS) showOn[d] = Boolean(p.showOn?.[d]);
    return {
      ...(p._id && /^[a-f0-9]{24}$/i.test(String(p._id)) ? { _id: p._id } : {}),
      kind: POLICY_KINDS.includes(p.kind) ? p.kind : 'other',
      title,
      body,
      showOn,
      order: i,
    };
  });
}

/** Validates and normalizes the quotation block. Throws a message an agent can act on rather
 *  than letting a bad value reach the stylesheet, where it breaks the rule it belongs to and
 *  shows up as an oddly-coloured PDF nobody can explain. */
function cleanQuotation(input) {
  if (input === undefined) return undefined;
  if (input === null || typeof input !== 'object') throw ApiError.badRequest('Invalid quotation settings');
  const out = {};

  if (input.template !== undefined) {
    if (!QUOTATION_TEMPLATES.some((t) => t.key === input.template)) {
      throw ApiError.badRequest(`Unknown layout: ${input.template}`);
    }
    out.template = input.template;
  }
  if (input.tagline !== undefined) out.tagline = String(input.tagline || '').trim().slice(0, 120) || undefined;
  if (input.watermark !== undefined) out.watermark = String(input.watermark ?? '').trim().slice(0, 60);
  if (input.watermarkOff !== undefined) out.watermarkOff = !!input.watermarkOff;
  if (input.advance !== undefined) {
    const pct = Math.round(Number(input.advance?.percent));
    if (input.advance?.percent !== undefined && !(pct >= 1 && pct <= 100)) {
      throw ApiError.badRequest('Advance must be between 1% and 100%');
    }
    out.advance = { show: !!input.advance?.show, percent: pct >= 1 && pct <= 100 ? pct : 50 };
  }
  if (input.whyUs !== undefined) {
    if (!Array.isArray(input.whyUs)) throw ApiError.badRequest('Why-us points must be a list');
    out.whyUs = input.whyUs
      .map((w) => ({ title: String(w?.title || '').trim().slice(0, 80), text: String(w?.text || '').trim().slice(0, 300) }))
      .filter((w) => w.title || w.text)
      .slice(0, 12);
  }

  if (input.whyUsHeadline !== undefined) {
    out.whyUsHeadline = String(input.whyUsHeadline || '').trim().slice(0, 160) || undefined;
  }

  if (input.reviewImages !== undefined) {
    if (!Array.isArray(input.reviewImages)) throw ApiError.badRequest('Review images must be a list');
    if (input.reviewImages.length > MAX_REVIEW_IMAGES) {
      throw ApiError.badRequest(`At most ${MAX_REVIEW_IMAGES} review images fit on the two closing pages`);
    }
    out.reviewImages = input.reviewImages.filter((x) => typeof x === 'string' && x);
  }

  if (input.reviewLinks !== undefined) {
    if (!Array.isArray(input.reviewLinks)) throw ApiError.badRequest('Review links must be a list');
    if (input.reviewLinks.length > MAX_REVIEW_LINKS) throw ApiError.badRequest(`At most ${MAX_REVIEW_LINKS} review links`);
    out.reviewLinks = input.reviewLinks
      .map((r) => ({
        _id: r?._id,
        label: String(r?.label || '').trim().slice(0, 40),
        url: String(r?.url || '').trim().slice(0, 300),
      }))
      // A row with no address to go to is a line of text pretending to be a link.
      .filter((r) => r.url);
  }

  if (input.accreditations !== undefined) {
    if (!Array.isArray(input.accreditations)) throw ApiError.badRequest('Accreditations must be a list');
    if (input.accreditations.length > MAX_ACCREDITATIONS) {
      throw ApiError.badRequest(`At most ${MAX_ACCREDITATIONS} accreditations fit on the cover band`);
    }
    out.accreditations = input.accreditations
      .map((a, i) => ({
        _id: a?._id,
        label: String(a?.label || '').trim().slice(0, 40),
        sublabel: String(a?.sublabel || '').trim().slice(0, 120) || undefined,
        rating: String(a?.rating || '').trim().slice(0, 8) || undefined,
        image: a?.image || undefined,
        order: Number.isFinite(Number(a?.order)) ? Number(a.order) : i,
      }))
      // An entry with neither a mark nor a logo would print as an empty cell.
      .filter((a) => a.label || a.image);
  }

  if (input.colors !== undefined) {
    const colors = {};
    for (const role of COLOR_ROLES) {
      const raw = input.colors?.[role.key];
      if (raw === undefined || raw === null || raw === '') continue;
      const c = cleanColor(raw);
      if (!c) throw ApiError.badRequest(`"${raw}" is not a colour — use a hex value like ${DEFAULT_COLORS[role.key]}`);
      colors[role.key] = c;
    }
    out.colors = colors;
  }

  if (input.banners !== undefined) {
    if (!Array.isArray(input.banners)) throw ApiError.badRequest('Banners must be a list');
    if (input.banners.length > MAX_BANNERS) throw ApiError.badRequest(`At most ${MAX_BANNERS} banners`);
    out.banners = input.banners.map((b, i) => {
      const label = String(b?.label || '').trim();
      if (!label) throw ApiError.badRequest(`Banner ${i + 1} needs a name, so you can tell them apart`);
      const template = String(b.template || '').trim();
      if (template && !QUOTATION_TEMPLATES.some((t) => t.key === template)) {
        throw ApiError.badRequest(`Banner ${i + 1}: unknown layout "${template}"`);
      }
      return {
        _id: b._id,
        label: label.slice(0, 60),
        destination: b.destination || undefined,
        match: String(b.match || '').trim().slice(0, 200) || undefined,
        image: b.image || undefined,
        // Empty means "use the organization's default", which is not the same as any key.
        template: template || undefined,
        order: Number.isFinite(Number(b.order)) ? Number(b.order) : i,
      };
    });
  }

  if (input.defaultBanner !== undefined) out.defaultBanner = input.defaultBanner || undefined;

  if (input.terms !== undefined) {
    if (!Array.isArray(input.terms)) throw ApiError.badRequest('Terms must be a list');
    if (input.terms.length > MAX_TERM_SECTIONS) throw ApiError.badRequest(`At most ${MAX_TERM_SECTIONS} terms sections`);
    out.terms = input.terms.map((s, i) => {
      const heading = String(s?.heading || '').trim();
      if (!heading) throw ApiError.badRequest(`Terms section ${i + 1} needs a heading`);
      const items = (Array.isArray(s.items) ? s.items : [])
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .slice(0, MAX_TERM_ITEMS);
      const rows = Array.isArray(s.table?.rows)
        ? s.table.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : [])).filter((r) => r.some(Boolean))
        : [];
      return {
        _id: s._id,
        heading: heading.slice(0, 160),
        intro: String(s.intro || '').trim() || undefined,
        boxTitle: String(s.boxTitle || '').trim() || undefined,
        table: rows.length ? { headers: (s.table.headers || []).map((h) => String(h || '').trim()), rows } : undefined,
        items,
        order: Number.isFinite(Number(s.order)) ? Number(s.order) : i,
      };
    });
  }

  if (input.bookingTerms !== undefined) out.bookingTerms = String(input.bookingTerms || '').trim().slice(0, 600) || undefined;

  // Sections & style (pdf/quotationOptions.js).
  if (input.sections !== undefined) {
    if (input.sections === null || typeof input.sections !== 'object') throw ApiError.badRequest('Invalid section choices');
    out.sections = Object.fromEntries(QUOTATION_SECTIONS.map(({ key }) => [key, input.sections[key] !== false]));
  }
  if (input.font !== undefined) {
    const font = String(input.font || 'default');
    if (!QUOTATION_FONTS.some((f) => f.key === font)) throw ApiError.badRequest('Unknown font: ' + font);
    out.font = font;
  }
  if (input.flow !== undefined) {
    if (!['pages', 'compact'].includes(input.flow)) throw ApiError.badRequest('Page flow must be pages or compact');
    out.flow = input.flow;
  }
  return out;
}

/** Validates a GSTIN and returns the normalized form, or throws with a message the agent can
 *  act on. `required` is false for the per-address field, which an agency with a single
 *  registration leaves blank — but a value that IS given is always checked, because a
 *  mistyped GSTIN on a tax invoice is a filing problem rather than a cosmetic one. */
function cleanGstin(raw, { required, label }) {
  const value = String(raw ?? '').trim();
  if (!value && !required) return '';
  const res = checkGstin(value, { label });
  if (!res.ok) throw ApiError.badRequest(res.error);
  return res.value;
}

// GET /api/org-profile — any signed-in user (needed to render invoices)
router.get('/', asyncHandler(async (req, res) => ok(res, await OrgProfile.getFor(req.organizationId))));

// GET /api/org-profile/quotation-defaults — the palette and starter Terms the document falls
// back to, so the editor can offer "reset to default" without hard-coding a second copy of them.
router.get('/quotation-defaults', asyncHandler(async (req, res) => ok(res, {
  colors: DEFAULT_COLORS,
  templates: QUOTATION_TEMPLATES,
  sections: QUOTATION_SECTIONS,
  fonts: QUOTATION_FONTS.map(({ key, label }) => ({ key, label })),
  roles: COLOR_ROLES,
  // No starter text: the sections the static config held were one real agency's, and
  // another agency must not issue them under its own name. An empty list means the editor
  // offers nothing to reset to, which is the honest answer.
  terms: [],
  bookingTerms: '',
})));

// PUT /api/org-profile — admins/managers edit the org details
router.put('/', can('settings.edit'), asyncHandler(async (req, res) => {
  const doc = await OrgProfile.getFor(req.organizationId);
  const { _id, organization, createdAt, updatedAt, quotation, ...patch } = req.body || {};

  // GSTIN is mandatory on the profile itself, but only checked when this request is the one
  // editing it. The same endpoint saves images, address lists and quotation settings, so
  // demanding a GSTIN on every call would lock an agency that has not supplied one yet out of
  // every unrelated setting on the page.
  if ('policies' in patch) patch.policies = cleanPolicies(patch.policies);
  // Default payment plan: whole numbers within range.
  if ('paymentTerms' in patch) {
    const t = patch.paymentTerms || {};
    const num = (v, def, max) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : def; };
    patch.paymentTerms = { advancePercent: num(t.advancePercent, 30, 100), balanceDaysBefore: num(t.balanceDaysBefore, 15, 365) };
  }
  if ('gstin' in patch) {
    patch.gstin = cleanGstin(patch.gstin, { required: true, label: 'GSTIN' });
  }
  // Per-address registrations are optional — one is needed only by an agency registered in
  // more than one state — but anything typed there has to be a real GSTIN, since that is the
  // number the seller block on a tax invoice prints.
  for (const key of ['billingAddresses', 'contactAddresses']) {
    if (!Array.isArray(patch[key])) continue;
    patch[key] = patch[key].map((a, i) => ({
      ...a,
      gstin: cleanGstin(a?.gstin, { required: false, label: `Address ${i + 1} GSTIN` }) || undefined,
    }));
  }

  // Freshly-uploaded images arrive as data URIs. With Cloudinary configured
  // they're pushed there (fixed public_id per slot → replacing overwrites)
  // and only the CDN URL is stored; otherwise the data URI is kept inline.
  if (patch.images && cloudinaryEnabled()) {
    for (const [key, val] of Object.entries(patch.images)) {
      if (typeof val === 'string' && val.startsWith('data:')) {
        patch.images[key] = await hostImage(val, { publicId: `travel-crm/org/${req.organizationId}/${key}` });
      }
    }
  }

  const nextQuotation = cleanQuotation(quotation);
  if (nextQuotation) {
    // Cover banners are full-width artwork, far larger than a logo — they go to the CDN under
    // their own ids rather than inline, or every PDF render would carry megabytes of base64.
    if (nextQuotation.banners) {
      for (const b of nextQuotation.banners) {
        b.image = await hostImage(b.image, { folder: `travel-crm/org/${req.organizationId}/quote-banners` });
      }
    }
    // Review posters are full-width artwork like the banners, so they go to the CDN under
    // their own ids rather than inline — otherwise every PDF render carries megabytes of base64.
    if (nextQuotation.reviewImages) {
      nextQuotation.reviewImages = await Promise.all(
        nextQuotation.reviewImages.map((img) =>
          hostImage(img, { folder: `travel-crm/org/${req.organizationId}/reviews` })
        )
      );
    }
    if (nextQuotation.defaultBanner) {
      nextQuotation.defaultBanner = await hostImage(nextQuotation.defaultBanner, { publicId: `travel-crm/org/${req.organizationId}/quote-default-banner` });
    }
    // Accreditation emblems are small, but they ride on every page render — same treatment as
    // the banners, under their own ids so replacing one does not overwrite another's logo.
    if (nextQuotation.accreditations) {
      for (const a of nextQuotation.accreditations) {
        a.image = await hostImage(a.image, { folder: `travel-crm/org/${req.organizationId}/accreditations` });
      }
    }
    doc.quotation = { ...(doc.quotation?.toObject?.() || doc.quotation || {}), ...nextQuotation };
    doc.markModified('quotation');
  }

  Object.assign(doc, patch);
  await doc.save();
  return ok(res, doc);
}));

export default router;
