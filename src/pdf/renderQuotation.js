/**
 * Picks which quotation layout an organization's document uses.
 *
 * One dispatcher rather than a choice repeated at each of the six places a quotation is
 * rendered (preview, PDF, pre-warm, email, share link): with the choice spread out, the
 * customer-facing share link would sooner or later serve a different layout from the one the
 * agent approved on screen.
 *
 * Unknown or missing values fall back to 'classic', which is what every existing
 * organization has been receiving.
 */

import { quotationHtml } from './quotationHtml.js';
import { quotationModernHtml } from './quotationModernHtml.js';
import { quotationPremiumHtml } from './quotationPremiumHtml.js';
import { quotationLuxuryHtml } from './quotationLuxuryHtml.js';
import { pickTemplate, tripOf } from '../utils/quotationTheme.js';
import { applyDocumentStyle, withHotelNames } from './quotationOptions.js';
import { applyPageBanners } from './pageBanners.js';
import { withDepartureDay, withLeisureDays } from './departureDay.js';
import { withoutTransportLines, withTaxInclusion, withPaymentTerms } from './quoteContent.js';

// The layout's own running header / footer, stood down when the company's banner takes its place.
const BANNER_REPLACES = {
  // Classic sizes its cover to fill the page between the margins.
  classic: {
    hideHeader: ['.lh'],
    extraCss: ({ availMm }) => `@media print { .page.cover-page { min-height: ${(availMm - 3).toFixed(1)}mm !important; } }`,
  },
  // Modern prints its own letterhead and contact bar as the page header/footer; a banner takes
  // the place of whichever one it replaces.
  modern: { hideHeader: ['.sheet-head'], hideFooter: ['.sheet-foot'], coverFirst: true },
  premium: { coverFirst: true },
  luxury: { coverFirst: true },
};

export const QUOTATION_TEMPLATES = [
  {
    key: 'classic',
    label: 'Classic brochure',
    description: 'The original full-bleed brochure cover with the services strip and gallery pages.',
  },
  {
    key: 'modern',
    label: 'Modern letterhead',
    description: 'Letterhead on every page, a quote summary, accommodation cards, a day table and a closing contact page.',
  },
  {
    key: 'premium',
    label: 'Premium editorial',
    description: 'A photographic cover, hairline rules and a day-by-day timeline. Flows to the length of the trip instead of padding every section out to a full page.',
  },
  {
    key: 'luxury',
    label: 'Luxury boutique',
    description: 'A brochure: full-page photographic cover, the itinerary written as a numbered journey, and the price shown once rather than itemised. For honeymoon and resort packages.',
  },
];

const RENDERERS = { classic: quotationHtml, modern: quotationModernHtml, premium: quotationPremiumHtml, luxury: quotationLuxuryHtml };

/**
 * Which layout a given quotation uses.
 *
 * The destination decides first: an agency selling both a glossy beach package and a plain
 * corporate tour wants them to look like different documents, and the destination is the one
 * fact that is true of the whole quote. A destination with no layout of its own falls back to
 * the organization's default, and an unknown or missing key to 'classic', which is what every
 * organization received before any of this existed.
 *
 * It uses the same matcher as the cover image, on the same trip facts, so the layout and the
 * photograph can never come from two different destinations.
 *
 * @param {object} quote plain quote object  @param {object|null} org plain OrgProfile
 * @returns {{key: string, source: string}}  `source` says which rule answered
 */
export function quotationLayoutFor(quote, org = null) {
  const { key, source } = pickTemplate(org, tripOf(quote));
  return RENDERERS[key] ? { key, source } : { key: 'classic', source: 'fallback' };
}

/** @param {object} quote plain quote object  @param {object|null} org plain OrgProfile */
export function renderQuotation(quote, org = null) {
  // Cab lines out of the day text first, so a day left empty by them is filled below. Then the
  // last day (it becomes Departure), then any other unplanned day reads as leisure.
  const q = withTaxInclusion(withLeisureDays(withDepartureDay(withHotelNames(withoutTransportLines(quote)))));
  const key = quotationLayoutFor(q, org).key;
  const html = applyDocumentStyle(RENDERERS[key](q, withPaymentTerms(org, q)), org);
  return applyPageBanners(html, org, BANNER_REPLACES[key]);
}
