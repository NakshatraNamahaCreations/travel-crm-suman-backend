import mongoose from 'mongoose';
// The list of layouts lives with the renderers that implement them. Repeating their keys
// here as a literal enum meant adding a layout and then finding it rejected on save by a
// second list nobody remembered. Nothing in the pdf/ chain imports a model, so this does
// not close a loop.
import { QUOTATION_TEMPLATES } from '../pdf/renderQuotation.js';

// Per-organization profile: who this tenant is, as printed on everything they send.
// One document per tenant, created empty on first read. Documents that render seller / bank
// blocks (quotations, proforma and tax invoices, vouchers) read from here and from nowhere
// else — there is deliberately no shared fallback, because one agency's bank account or GSTIN
// appearing on another's invoice sends money and tax filings to the wrong company.
const addressSchema = new mongoose.Schema(
  {
    label: { type: String, trim: true },
    address: { type: String, trim: true }, // multiline
    phone: { type: String, trim: true },
    email: { type: String, trim: true },
    gstin: { type: String, trim: true }, // billing addresses only
    primary: { type: Boolean, default: false },
  },
  { _id: true }
);

const bankAccountSchema = new mongoose.Schema(
  {
    holder: { type: String, trim: true },
    bank: { type: String, trim: true },
    branch: { type: String, trim: true },
    ifsc: { type: String, trim: true },
    accNo: { type: String, trim: true },
    currency: { type: String, trim: true, default: 'INR' },
  },
  { _id: true }
);

// A cover banner, chosen per destination when a quotation is rendered.
//
// Keyed by `match` keywords rather than only a Destination id: a quotation's cover is picked
// from the hotel cities it actually covers, which are free text and need not correspond to a
// Destination row. "kashmir|srinagar|gulmarg" catches the trip whichever of those the agent
// typed, and the id is still honoured when one is set.
const quoteBannerSchema = new mongoose.Schema(
  {
    label: { type: String, trim: true, required: true }, // 'Kashmir', shown in the picker
    destination: { type: mongoose.Schema.Types.ObjectId, ref: 'Destination' },
    match: { type: String, trim: true }, // pipe-separated keywords, case-insensitive
    image: { type: String }, // CDN url (or data URI when Cloudinary is not configured)
    // The layout this destination's quotations use. Blank means "whatever the organization's
    // default is" — adding a cover photograph for a destination must not quietly change the
    // shape of its document as well.
    template: { type: String, enum: [...QUOTATION_TEMPLATES.map((t) => t.key), '', null] },
    order: { type: Number, default: 0 },
  },
  { _id: true }
);

// One numbered Terms & Conditions block. Mirrors the shape the static config has always used
// (heading / intro / table / items), so an organization that has not customised anything keeps
// rendering exactly what it rendered before.
const quoteTermsSchema = new mongoose.Schema(
  {
    heading: { type: String, trim: true, required: true }, // '1. Booking Policy'
    intro: { type: String, trim: true },
    boxTitle: { type: String, trim: true },
    table: {
      headers: [{ type: String, trim: true }],
      rows: [[{ type: String, trim: true }]],
    },
    items: [{ type: String, trim: true }],
    order: { type: Number, default: 0 },
  },
  { _id: true }
);

// A company's own policy texts (Settings › Terms & Policies): terms and conditions,
// cancellation, payment, refund, or any other policy it names itself. Each one says which
// documents print it. The body is plain text; every non-empty line prints as one point.
export const POLICY_KINDS = ['terms', 'cancellation', 'payment', 'refund', 'other'];
export const POLICY_DOCS = ['quotation', 'invoice', 'voucher'];
const policySchema = new mongoose.Schema(
  {
    kind: { type: String, enum: POLICY_KINDS, default: 'other' },
    title: { type: String, trim: true, required: true },
    body: { type: String, trim: true },
    showOn: {
      quotation: { type: Boolean, default: true },
      invoice: { type: Boolean, default: false },
      voucher: { type: Boolean, default: false },
    },
    order: { type: Number, default: 0 },
  },
  { _id: true }
);

const orgProfileSchema = new mongoose.Schema(
  {
    organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, unique: true },
    officialName: { type: String, trim: true },
    brandName: { type: String, trim: true },
    supportPhones: [{ type: String, trim: true }],
    emails: [{ type: String, trim: true }],
    website: { type: String, trim: true },
    // The agency's own GST registration. Required once a tenant edits its profile (the API
    // enforces the format and check digit); older rows created before this field existed may
    // still be empty, which is why the schema itself does not mark it required — that would
    // block every unrelated save, images included, until someone filled it in.
    gstin: { type: String, trim: true, uppercase: true },
    brandPrefixCode: { type: String, trim: true },
    colorTheme: { type: String, trim: true, default: '#1e56d6' },
    autoLockDays: { type: Number, default: 0 }, // 0 = not active
    // Default payment plan on the Convert page: advance % due on the day of booking, the
    // balance this many days before travel (or on the day of booking if travel is sooner).
    paymentTerms: {
      advancePercent: { type: Number, min: 0, max: 100, default: 30 },
      balanceDaysBefore: { type: Number, min: 0, max: 365, default: 15 },
    },

    // Brand images stored as data URIs (small, downscaled client-side) so
    // they inline directly into generated PDFs with no static hosting.
    images: {
      logo: { type: String },
      headerBanner: { type: String }, // branded PDF header/letterhead
      footerBanner: { type: String }, // branded PDF footer
      headerBannerPlain: { type: String }, // used when Hide Branding is on
      footerBannerPlain: { type: String },
    },
    contactAddresses: [addressSchema],
    billingAddresses: [addressSchema],
    bankAccounts: [bankAccountSchema],
    // Unset until the company saves the Terms & Policies page; nothing prints until then.
    policies: { type: [policySchema], default: undefined },

    // How this organization's quotation PDF looks. Every field is optional: anything left
    // unset falls back to the static config the document used before this existed, so an
    // organization that never opens the editor sees no change at all.
    quotation: {
      // Which layout the document uses. 'classic' is the brochure-style original; 'modern'
      // is the letterhead-and-sections layout. Kept as a choice rather than a replacement
      // because an organization already sending the classic one must not have its documents
      // change shape underneath it.
      template: { type: String, enum: QUOTATION_TEMPLATES.map((t) => t.key), default: 'classic' },
      // Sections the company has switched off (see pdf/quotationOptions.js). A key that is
      // missing or true prints; only an explicit false hides the section.
      sections: {
        hotels: Boolean,
        priceBreakdown: Boolean,
        itinerary: Boolean,
        inclusions: Boolean,
        payment: Boolean,
        terms: Boolean,
        whyUs: Boolean,
        contact: Boolean,
      },
      // Document font (QUOTATION_FONTS key); unset or 'default' keeps the layout's own.
      font: { type: String, trim: true },
      // "Advance to confirm booking" line under the price. Off unless switched on, because a
      // fixed percentage that does not match the company's payment terms misleads the guest.
      advance: {
        show: { type: Boolean, default: false },
        percent: { type: Number, min: 1, max: 100, default: 50 },
      },
      // 'pages': each part starts a new page (the layouts' own behaviour). 'compact': parts
      // run on, for fewer pages.
      flow: { type: String, enum: ['pages', 'compact', '', null] },
      // Printed under the destination name on the cover: "Where Every Moment Feels Like Magic".
      tagline: { type: String, trim: true },
      // Closing page selling points. Rendered as bullets by the modern layout.
      whyUs: {
        type: [new mongoose.Schema(
          { title: { type: String, trim: true }, text: { type: String, trim: true } },
          { _id: true }
        )],
        default: undefined,
      },
      // The classic layout's "WHY US" page. Its three pieces used to come from the static
      // company config — one agency's headline, its seven review posters and its Google and
      // Tripadvisor links, printed on every tenant's quotation. When that fallback was removed
      // nothing took its place, so the page rendered "No review images configured" for
      // everyone. These are the tenant's own, and the page is skipped when they are empty:
      // an agency with no reviews yet should not be made to show a blank page about them.
      whyUsHeadline: { type: String, trim: true },
      // Guest review posters. The first four fill the 2x2 grid on the WHY US page; the rest
      // sit in a row on the page after it. CDN urls, or inline data URIs when Cloudinary is off.
      reviewImages: { type: [String], default: undefined },
      // "Read More Reviews" — where a guest can go and read them in full.
      reviewLinks: {
        type: [new mongoose.Schema(
          { label: { type: String, trim: true }, url: { type: String, trim: true } },
          { _id: true }
        )],
        default: undefined,
      },
      // The "Trusted & Recognised" band on the cover: memberships, review scores, awards.
      // These used to be four emblems hardcoded into the template — one agency's TAAI and
      // ADTOI memberships and its 5.0 ratings, printed on every tenant's quotation whether
      // or not they held them. A claimed accreditation nobody holds is worse than a plain
      // cover, so there is no default: the band is omitted until a tenant adds its own.
      accreditations: {
        type: [new mongoose.Schema(
          {
            label: { type: String, trim: true }, // 'TAAI' — the mark, shown when no logo
            sublabel: { type: String, trim: true }, // 'Travel Agents Association of India'
            rating: { type: String, trim: true }, // '5.0' for a reviews badge; blank otherwise
            image: { type: String }, // CDN url (or inline data URI when Cloudinary is off)
            order: { type: Number, default: 0 },
          },
          { _id: true }
        )],
        default: undefined,
      },
      // Faint repeating wordmark behind each page, as on a printed brochure. Empty means
      // "use the brand name". Switching it OFF is a separate boolean rather than a blank or
      // whitespace value: `trim: true` below would erase a whitespace sentinel on save, and
      // the document would quietly keep printing the watermark the tenant had turned off.
      watermark: { type: String, trim: true },
      watermarkOff: { type: Boolean, default: false },
      colors: {
        primary: { type: String, trim: true }, // headings, section bars, cover text
        accent: { type: String, trim: true }, // price highlights, call-outs
        text: { type: String, trim: true }, // body copy
        soft: { type: String, trim: true }, // hairline borders
        tint: { type: String, trim: true }, // pale panel fills
      },
      banners: { type: [quoteBannerSchema], default: undefined },
      // Used when no banner's destination or keywords match the trip.
      defaultBanner: { type: String },
      terms: { type: [quoteTermsSchema], default: undefined },
      bookingTerms: { type: String, trim: true },
    },
  },
  { timestamps: true }
);

// Fetch (or lazily create from the config template) the profile of one org.
orgProfileSchema.statics.getFor = async function getFor(orgId) {
  if (!orgId) throw new Error('OrgProfile.getFor: organization id is required');
  const existing = await this.findOne({ organization: orgId });
  if (existing) return existing;
  // A new tenant starts with its own name and nothing else.
  //
  // This used to be seeded from the static config in config/company.js, which meant every
  // agency that signed up began life holding another agency's address, GSTIN and bank
  // account — pre-filled in their settings and printed on any invoice they raised before
  // noticing. Empty fields are simply left out of the documents.
  const Org = mongoose.models.Organization;
  const org = Org ? await Org.findById(orgId).select('name').lean() : null;
  const name = org?.name || '';
  return this.create({ organization: orgId, officialName: name, brandName: name });
};

export const OrgProfile = mongoose.model('OrgProfile', orgProfileSchema);
