/**
 * Company-level choices about what a quotation contains and how it reads, shared by all four
 * layouts (Settings › Quotation Template › "Sections & style"). Stored on the OrgProfile as
 * `quotation.sections`, `quotation.font` and `quotation.flow`; anything unset keeps the
 * layout's own behaviour, so existing companies see no change until they choose otherwise.
 */

/** Sections a company can switch off, in the order the settings page lists them. */
export const QUOTATION_SECTIONS = [
  { key: 'hotels', label: 'Hotel details', hint: 'The hotels, room types and meal plans.' },
  { key: 'priceBreakdown', label: 'Price breakdown', hint: 'Cost, markup, discount and tax lines. Off: the total price only.' },
  { key: 'itinerary', label: 'Day-wise itinerary', hint: 'What happens each day.' },
  { key: 'inclusions', label: 'Inclusions & exclusions', hint: 'What the price covers and what it does not.' },
  { key: 'payment', label: 'Payment details', hint: 'Bank account and QR code for paying.' },
  { key: 'terms', label: 'Terms & conditions', hint: 'Your terms, from section 5 of this page.' },
  { key: 'whyUs', label: 'Why choose us & reviews', hint: 'Your selling points and guest reviews.' },
  { key: 'contact', label: 'Contact page', hint: 'The closing page with your address and phone numbers.' },
];

/** Fonts a company can set for the whole document. 'default' keeps each layout's own pairing. */
export const QUOTATION_FONTS = [
  { key: 'default', label: "Layout's own font", css: '' },
  { key: 'poppins', label: 'Poppins (modern)', css: "'Poppins', Arial, sans-serif", google: 'Poppins:wght@300;400;500;600;700;800' },
  { key: 'inter', label: 'Inter (clean)', css: "'Inter', Arial, sans-serif", google: 'Inter:wght@300;400;500;600;700;800' },
  { key: 'lato', label: 'Lato (friendly)', css: "'Lato', Arial, sans-serif", google: 'Lato:wght@300;400;700;900' },
  { key: 'merriweather', label: 'Merriweather (classic serif)', css: "'Merriweather', Georgia, serif", google: 'Merriweather:wght@300;400;700;900' },
  { key: 'playfair', label: 'Playfair Display (elegant)', css: "'Playfair Display', Georgia, serif", google: 'Playfair+Display:wght@400;500;600;700;800' },
];

/** What a day's plan says is included (Breakfast, Transfer…), set on the Create Itinerary page. */
export function dayIncluded(d) {
  return (Array.isArray(d?.included) ? d.included : []).map((s) => String(s || '').trim()).filter(Boolean);
}

/**
 * The "Included" line under a day in any layout. Inline styles only and colours taken from the
 * surrounding text, so it sits in each layout's own palette without per-layout CSS.
 */
export function dayIncludedHtml(d) {
  const items = dayIncluded(d);
  if (!items.length) return '';
  const e = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<div class="day-included" style="margin:6px 0 2px;font-size:0.92em;line-height:1.6;break-inside:avoid">`
    + `<b style="margin-right:6px">Included:</b>`
    + items.map((s) => `<span style="display:inline-block;margin:0 10px 0 0;white-space:nowrap">&#10003;&nbsp;${e(s)}</span>`).join('')
    + `</div>`;
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** The "+" stops under a day ("Gurdwara Darshan - Srinagar" / "Complimentary • Free of cost"). */
export function dayExtras(d) {
  return (Array.isArray(d?.extras) ? d.extras : [])
    .map((x) => ({ title: String(x?.title || '').trim(), note: String(x?.note || '').trim() }))
    .filter((x) => x.title);
}

/** The small line under a day's title ("Pick-up: Srinagar Railway Station"), styled for any layout. */
export function daySubtitleHtml(d) {
  const s = String(d?.subtitle || '').trim();
  return s ? `<div class="day-subtitle" style="margin:1px 0 5px;font-size:0.88em;opacity:.7">${escHtml(s)}</div>` : '';
}

/**
 * The "+" stops under a day, for any layout: a small boxed "+", an optional date, the stop's
 * name and its note. Inline styles in the surrounding text colours, like dayIncludedHtml.
 */
export function dayExtrasHtml(d, dateLabel = '') {
  const items = dayExtras(d);
  if (!items.length) return '';
  return items.map((x) => `<div class="day-extra" style="display:flex;gap:10px;align-items:flex-start;margin:8px 0 2px;break-inside:avoid;page-break-inside:avoid">`
    + `<span style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;flex-shrink:0;border:1px solid currentColor;border-radius:5px;font-weight:700;opacity:.75">+</span>`
    + `<div style="min-width:0">`
    + (dateLabel ? `<div style="font-size:0.85em;opacity:.65">${escHtml(dateLabel)}</div>` : '')
    + `<div style="font-weight:700">${escHtml(x.title)}</div>`
    + (x.note ? `<div style="font-size:0.9em;opacity:.75">${escHtml(x.note)}</div>` : '')
    + `</div></div>`).join('');
}

/** Is this section switched on? Everything is on unless the company turned it off. */
export function sectionOn(org, key) {
  return org?.quotation?.sections?.[key] !== false;
}

/**
 * The document's HTML with the company's font and page-flow choices applied. Done as a style
 * block added at the end of <head>, so it wins over each layout's own rules without every
 * layout needing to know about it.
 *
 * flow 'compact' lets sections run on from one page to the next instead of each starting a
 * fresh page: fewer pages and no half-empty ones, for agencies that send short quotations.
 */
export function applyDocumentStyle(html, org) {
  const q = org?.quotation || {};
  const font = QUOTATION_FONTS.find((f) => f.key === q.font && f.css);
  const css = [];
  let head = '';
  if (font) {
    head += `<link href="https://fonts.googleapis.com/css2?family=${font.google}&display=swap" rel="stylesheet"/>`;
    // Every text element, so headings set in the layout's display face follow too.
    css.push(`body, body h1, body h2, body h3, body h4, body p, body div, body span, body td, body th, body li, body b, body small { font-family: ${font.css} !important; }`);
  }
  if (q.flow === 'compact') {
    css.push(`
      .pb, .brk { page-break-after: auto !important; break-after: auto !important; page-break-before: auto !important; break-before: auto !important; }
      .page:not(.cover-page) { min-height: 0 !important; }
      .page + .page { margin-top: 8mm; }
      section.chapter, section.sec { break-before: auto !important; page-break-before: auto !important; }`);
  }
  // Page-break hygiene for every layout: a heading or section bar is never cut in two or left
  // alone at the foot of a page, and a table row, list line or picture is never split across
  // two pages. Without this a long quote could print half a heading bar at the bottom of one
  // page and the other half, overlapping, at the top of the next.
  css.push(`
    h1, h2, h3, h4, .band, .secban, .ch-head, .dwhead, .sec-head, .sec-h, .chapter-head, .eyebrow {
      break-inside: avoid; page-break-inside: avoid; break-after: avoid; page-break-after: avoid;
    }
    tr, li, .introrow, img, .cocard2, .notestrip { break-inside: avoid; page-break-inside: avoid; }
    p { orphans: 3; widows: 3; }`);
  head += `<style id="org-style">${css.join('\n')}</style>`;
  return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${head}</head>`) : head + html;
}

/**
 * Fill in each hotel line's name and city from the hotel list when the quote line has none.
 * A hotel picked from the master list could be saved with an empty name on the line, and every
 * layout then printed a hotel row with no hotel in it.
 */
export function withHotelNames(quote) {
  if (!quote?.packages?.length) return quote;
  const fill = (h) => {
    const master = h?.hotel && typeof h.hotel === 'object' ? h.hotel : null;
    if (!master) return h;
    return {
      ...h,
      hotelName: h.hotelName || master.name || '',
      stars: h.stars ?? master.stars,
    };
  };
  return {
    ...quote,
    packages: quote.packages.map((p) => ({ ...p, hotels: (p.hotels || []).map(fill) })),
  };
}
