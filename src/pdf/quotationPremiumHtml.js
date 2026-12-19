/**
 * The "premium" quotation layout.
 *
 * Written as an answer to a specific complaint about the other two: they fill an A4 sheet with
 * coloured boxes and then, when a trip is short, leave most of the sheet white. This one is
 * editorial instead of brochure-like — a photographic cover, hairline rules rather than heavy
 * bars, one accent colour, and content that flows down the page and breaks where a break
 * actually means something. Nothing is given a fixed page height, so a two-night quotation is
 * simply a shorter document rather than the same document with holes in it.
 *
 * As with the other layouts, every name, logo, colour, photograph, phone number and term comes
 * from the organization's own profile and every date, hotel, vehicle and price from the quote.
 * A value that is genuinely missing takes its whole block with it: a guest reading a quotation
 * should never meet an empty labelled box.
 */

import { resolveQuotationTheme, themeCss, readableOn, shade } from '../utils/quotationTheme.js';
import { orgIdentity, orgBank } from './orgIdentity.js';
import { sectionOn, dayIncluded, dayIncludedHtml, dayExtras, daySubtitleHtml, dayExtrasHtml } from './quotationOptions.js';
import { priceSplit } from './quoteContent.js';

/* ------------------------------ small helpers ------------------------------ */

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inr = (n) => '&#8377;' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const fmtDayMon = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
const uniq = (a) => [...new Set(a.filter(Boolean))];
/** Day descriptions are authored in a rich-text box, so they may carry markup. Everywhere the
 *  document wants a sentence rather than a fragment of HTML, it gets the text alone. */
const plain = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
/** Guests type their own name into the enquiry form and most of them type it in lower case.
 *  Addressing someone as "suman" on the document they are being asked to spend money on reads
 *  as carelessness, so each word is capitalised for display. Words that are already mixed case
 *  (McLeod, D'Souza) are left exactly as typed rather than flattened. */
const nameCase = (s) => String(s || '').replace(/\S+/g, (w) => (/[A-Z]/.test(w.slice(1)) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()));
const stars = (n) => {
  const k = Math.min(Math.max(Number(n) || 0, 0), 5);
  return k ? `<span class="stars">${'&#9733;'.repeat(k)}</span>` : '';
};

/** A labelled value, dropped entirely when there is no value — the whole reason the cover and
 *  summary never show an empty field. */
const fact = (label, value, extra = '') => (!value ? '' : `
  <div class="fact">
    <div class="fact-k">${esc(label)}</div>
    <div class="fact-v">${value}</div>
    ${extra ? `<div class="fact-x">${extra}</div>` : ''}
  </div>`);

const section = (eyebrow, title, body, { breakBefore = false } = {}) => (!body ? '' : `
  <section class="sec${breakBefore ? ' brk' : ''}">
    <header class="sec-h">
      ${eyebrow ? `<div class="eyebrow">${esc(eyebrow)}</div>` : ''}
      <h2>${esc(title)}</h2>
    </header>
    ${body}
  </section>`);

/* ------------------------------- the document ------------------------------ */

export function quotationPremiumHtml(q, org = null) {
  const id = orgIdentity(org);
  const bank = orgBank(org);
  const cfg = org?.quotation || {};
  // Sections the company switched off under Quotation Template › Sections & style.
  const on = (key) => sectionOn(org, key);
  const pkg = (q.packages || [])[q.selectedPackageIndex || 0] || {};
  const guest = q.query?.guest || {};

  const hotels = (pkg.hotels || []).filter((h) => !h.isAlternative);
  const adults = q.pax?.adults || 0;
  const children = (q.pax?.children || []).length;
  const pax = adults + children;
  const nights = q.nights || 0;
  const days = nights + 1;
  const start = (q.startDate || q.query?.startDate) ? new Date(q.startDate || q.query.startDate) : null;
  const end = start ? addDays(start, nights) : null;

  const destNames = uniq((q.query?.destinations || []).map((d) => d?.name || d));
  const cities = uniq(hotels.map((h) => h.city));
  const destLine = destNames.join(' & ') || cities.join(' & ') || pkg.name || '';

  const theme = resolveQuotationTheme(org, {
    destinationIds: (q.query?.destinations || []).map((d) => d?._id || d),
    destinations: q.query?.destinations || [],
    names: [...destNames, ...cities, pkg.name].filter(Boolean),
  });
  const cover = theme.banner?.image && /^(https?:|data:)/i.test(theme.banner.image) ? theme.banner.image : '';

  const price = q.pricing || {};
  const total = price.total || 0;
  // Per adult / per child figures that add up exactly to the total.
  const split = priceSplit(q);
  const perPerson = pax ? split.perAdult : 0;
  const ppWord = (q.pax?.children || []).length && (q.pax?.adults || 0) ? 'per adult' : 'per person';

  /* ----------------------------- cover ----------------------------- */

  const guestName = nameCase([guest.salutation, guest.name].filter(Boolean).join(' '));
  const coverFacts = [
    fact('Travel dates', start ? `${fmtDate(start)}${end ? ` &ndash; ${fmtDate(end)}` : ''}` : ''),
    fact('Duration', nights ? `${nights} Nights &middot; ${days} Days` : ''),
    fact('Travellers', pax ? `${adults} Adult${adults === 1 ? '' : 's'}${children ? ` &middot; ${children} Child${children === 1 ? '' : 'ren'}` : ''}` : ''),
    fact('Prepared for', esc(guestName)),
  ].join('');

  const coverBlock = `
<section class="cover${cover ? ' has-art' : ''}">
  ${cover ? `<img class="cover-art" src="${esc(cover)}" alt="" onerror="this.remove()">` : ''}
  <div class="cover-veil"></div>
  <div class="cover-in">
    <div class="cover-top">
      ${id.logo ? `<img class="cover-logo" src="${esc(id.logo)}" alt="" onerror="this.remove()">` : ''}
      <div class="cover-brand">
        <div class="cover-name">${esc(id.name)}</div>
        ${id.websiteLabel ? `<div class="cover-site">${esc(id.websiteLabel)}</div>` : ''}
      </div>
      ${q.quoteNumber ? `<div class="cover-ref">Quotation<b>#${esc(q.quoteNumber)}</b></div>` : ''}
    </div>

    <div class="cover-mid">
      <div class="cover-kicker">A journey designed for you</div>
      ${cfg.tagline ? `<div class="cover-tag">${esc(cfg.tagline)}</div>` : ''}
    </div>

    <div class="cover-card">
      <div class="cover-facts">${coverFacts}</div>
      ${total > 0 ? `
      <div class="cover-price">
        <div class="cp-k">Total package</div>
        <div class="cp-v">${inr(total)}</div>
        ${perPerson ? `<div class="cp-x">${inr(perPerson)} ${ppWord}${split.perChild != null ? ` &middot; ${inr(split.perChild)} per child` : ''}</div>` : ''}
      </div>` : ''}
    </div>
  </div>
</section>`;

  /* --------------------------- at a glance --------------------------- */

  const glance = [
    fact('Destinations', destNames.length ? esc(destNames.join(', ')) : (cities.length ? esc(cities.join(', ')) : '')),
    // Each city is escaped first and the arrows joined in afterwards; escaping the joined
    // string turns the arrow entity into the literal text "&rarr;" on the page.
    fact('Route', cities.length > 1 ? cities.map(esc).join(' <i>&rarr;</i> ') : ''),
    fact('Check-in', start ? fmtDate(start) : ''),
    fact('Check-out', end ? fmtDate(end) : ''),
    fact('Hotels', hotels.length ? `${hotels.length} propert${hotels.length === 1 ? 'y' : 'ies'}` : ''),
    fact('Guest contact', [guest.phones?.[0]?.number || guest.phone, guest.email].filter(Boolean).map(esc).join(' &middot; ')),
  ].join('');

  const priceRows = [
    ['Package subtotal', price.subtotal],
    ['Service charge', price.markup],
    ['Discount', price.discount ? -Math.abs(price.discount) : 0],
    [`Taxes${q.taxPercent ? ` (${q.taxPercent}% GST)` : ''}`, price.tax],
  ].filter(([, v]) => Number(v)).map(([k, v]) => `
    <tr><td>${esc(k)}</td><td class="n">${v < 0 ? '&minus; ' : ''}${inr(Math.abs(v))}</td></tr>`).join('');

  const priceBlock = total <= 0 ? '' : `
  <div class="price">
    <table class="price-t">
      ${on('priceBreakdown') ? priceRows : ''}
      <tr class="tot"><td>Total payable</td><td class="n">${inr(total)}</td></tr>
    </table>
    ${perPerson ? `<div class="price-pp">Works out to <b>${esc(split.text)}</b>.${split.note ? ` ${esc(split.note)}` : ''}</div>` : ''}
  </div>`;

  const glanceBlock = section('Overview', 'At a glance', `
    <div class="facts">${glance}</div>
    ${priceBlock}`);

  /* ------------------------------ stay ------------------------------ */

  const stayBlock = section('Accommodation', 'Where you will stay', !hotels.length ? '' : `
    <div class="stays">
      ${hotels.map((h) => {
    const nightsOn = (h.nights || []).length || 1;
    const checkIn = start && (h.nights || []).length ? addDays(start, Math.min(...h.nights) - 1) : null;
    const chips = [
      h.roomType && `${esc(h.roomType)}`,
      h.mealPlan && `${esc(h.mealPlan)}`,
      h.rooms && `${h.rooms} room${h.rooms === 1 ? '' : 's'}`,
    ].filter(Boolean).map((c) => `<span class="chip">${c}</span>`).join('');
    return `
      <article class="stay">
        <div class="stay-city">
          <div class="stay-city-n">${esc(h.city || '')}</div>
          <div class="stay-city-x">${nightsOn} night${nightsOn === 1 ? '' : 's'}</div>
        </div>
        <div class="stay-main">
          <div class="stay-name">${esc(h.hotelName || 'Hotel')} ${stars(h.stars)}</div>
          ${chips ? `<div class="chips">${chips}</div>` : ''}
        </div>
        ${checkIn ? `<div class="stay-date">${fmtDayMon(checkIn)}</div>` : ''}
      </article>`;
  }).join('')}
    </div>
    <p class="note">Hotels are held subject to availability at the time of confirmation. An equivalent property of the same category is offered if one is unavailable.</p>`);

  /* ---------------------------- itinerary ---------------------------- */

  const transports = pkg.transports || [];
  const activities = pkg.activities || [];
  const onDay = (x, n) => (Array.isArray(x.days) && x.days.length ? x.days : [x.day || 1]).includes(n);

  const dayItems = (q.days || []).map((d) => {
    const n = d.dayNumber || 1;
    const date = d.date ? new Date(d.date) : (start ? addDays(start, n - 1) : null);
    const svc = [
      ...transports.filter((t) => onDay(t, n)).map((t) => t.serviceType || t.serviceLocation),
      ...activities.filter((a) => onDay(a, n)).map((a) => a.name),
    ].filter(Boolean)
      // A tag that only repeats the day's title (or a stop already listed under it) says nothing new.
      .filter((s) => ![d.title, ...(d.extras || []).map((x) => x.title)].some((t) => t && String(t).trim().toLowerCase() === String(s).trim().toLowerCase()));
    const body = plain(d.description || d.sightseeing);
    return `
      <article class="day">
        <div class="day-rail"><div class="day-no">${n}</div></div>
        <div class="day-main">
          <div class="day-head">
            <h3>${esc(d.title || `Day ${n}`)}</h3>
            ${date ? `<time>${fmtDayMon(date)}</time>` : ''}
          </div>
          ${daySubtitleHtml(d)}
          ${body ? `<p>${esc(body)}</p>` : ''}
          ${dayExtrasHtml(d)}
          ${svc.length ? `<div class="chips">${uniq(svc).map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</div>` : ''}
          ${dayIncludedHtml(d)}
        </div>
      </article>`;
  }).join('');

  const itineraryBlock = section('Day by day', `Your ${nights ? `${nights}-night ` : ''}itinerary`,
    dayItems ? `<div class="days">${dayItems}</div>` : '', { breakBefore: true });

  /* ------------------------ inclusions / exclusions ------------------------ */

  const listCol = (title, items, kind) => (!items.length ? '' : `
    <div class="incol ${kind}">
      <h3>${esc(title)}</h3>
      <ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    </div>`);

  const inc = (q.inclusions || []).filter(Boolean);
  const exc = (q.exclusions || []).filter(Boolean);
  const extras = (pkg.extras || []).map((e) => e.label || e.name).filter(Boolean);

  const incBlock = section('The detail', 'What is and is not included',
    (!inc.length && !exc.length) ? '' : `
    <div class="incols">
      ${listCol('Included', inc, 'yes')}
      ${listCol('Not included', exc, 'no')}
    </div>
    ${extras.length ? `<div class="extras"><b>With our compliments</b> &mdash; ${esc(extras.join(', '))}</div>` : ''}`);

  /* ------------------------------- why us ------------------------------- */

  const points = (cfg.whyUs || []).filter((w) => w?.title || w?.text);
  const posters = (cfg.reviewImages || []).filter((s) => /^(https?:|data:)/i.test(s));
  const links = (cfg.reviewLinks || []).filter((r) => r?.url);

  const whyBlock = section('Why travel with us', cfg.whyUsHeadline || `Travelling with ${id.name || 'us'}`,
    (!points.length && !posters.length && !links.length) ? '' : `
    ${points.length ? `<div class="points">${points.map((w) => `
      <div class="point">
        ${w.title ? `<div class="point-t">${esc(w.title)}</div>` : ''}
        ${w.text ? `<div class="point-x">${esc(w.text)}</div>` : ''}
      </div>`).join('')}</div>` : ''}
    ${posters.length ? `<div class="posters">${posters.slice(0, 4).map((s) => `<img src="${esc(s)}" alt="" onerror="this.remove()">`).join('')}</div>` : ''}
    ${links.length ? `<div class="rlinks">Read more: ${links.map((r) => `<span><b>${esc(r.label || 'Reviews')}</b> ${esc(r.url)}</span>`).join('')}</div>` : ''}`);
  // No forced break before this section. Reserving a fresh sheet for the review posters left
  // the sheet before it two-thirds empty — the same complaint this layout exists to answer.
  // The poster grid declares break-inside: avoid instead, so it moves down whole when it will
  // not fit and the page before it stays full.

  /* ------------------------------- payment ------------------------------- */

  const payBlock = section('Payment', 'How to pay', !bank ? '' : `
    <div class="pay">
      <table class="pay-t">
        ${bank.holder ? `<tr><td>Account name</td><td>${esc(bank.holder)}</td></tr>` : ''}
        ${bank.accNo ? `<tr><td>Account number</td><td>${esc(bank.accNo)}</td></tr>` : ''}
        ${bank.ifsc ? `<tr><td>IFSC</td><td>${esc(bank.ifsc)}</td></tr>` : ''}
        ${bank.bank ? `<tr><td>Bank</td><td>${esc(bank.bank)}${bank.branch ? `, ${esc(bank.branch)}` : ''}</td></tr>` : ''}
      </table>
      ${theme.bookingTerms ? `<div class="pay-note">${esc(theme.bookingTerms)}</div>` : ''}
    </div>`);

  /* -------------------------------- terms -------------------------------- */

  const termSections = (theme.terms || []).filter((s) => s?.heading);
  const termsBlock = section('The small print', 'Terms & conditions', !termSections.length ? '' : `
    <div class="terms">
      ${termSections.map((s) => `
        <div class="term">
          <h3>${esc(s.heading)}</h3>
          ${s.intro ? `<p>${esc(s.intro)}</p>` : ''}
          ${(s.table?.rows || []).length ? `
          <table class="term-t">
            ${(s.table.headers || []).length ? `<thead><tr>${s.table.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>` : ''}
            <tbody>${s.table.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>` : ''}
          ${(s.items || []).length ? `<ul>${s.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        </div>`).join('')}
    </div>`);
  // Terms flow on after the sections above. They used to sit in a one-column multicol box,
  // which Chrome could not split cleanly between pages: it left a heading alone at the foot of
  // one page and pushed the closing onto a sheet of its own.

  /* ------------------------------- closing ------------------------------- */

  const contacts = [
    id.phones?.length ? `<div><span>Phone</span>${id.phones.map(esc).join(', ')}</div>` : '',
    id.emails?.length ? `<div><span>Email</span>${id.emails.map(esc).join(', ')}</div>` : '',
    id.websiteLabel ? `<div><span>Web</span>${esc(id.websiteLabel)}</div>` : '',
    // Address lines are typed one per row and people end their own rows with commas. Joining
    // those with another comma printed "Nakshatra Namaha Creations,," on the closing page.
    id.addressLines?.length
      ? `<div><span>Address</span>${id.addressLines.map((l) => esc(String(l).replace(/[,\s]+$/, ''))).join(', ')}</div>`
      : '',
    id.gstin ? `<div><span>GSTIN</span>${esc(id.gstin)}</div>` : '',
  ].filter(Boolean).join('');

  const closing = `
  <section class="closing">
    <div class="thanks">
      <div class="thanks-k">Thank you</div>
      <div class="thanks-t">We would love to plan this trip with you${guest.name ? `, ${esc(nameCase(guest.name.split(' ')[0]))}` : ''}.</div>
      ${id.name ? `<div class="thanks-x">Reply to this quotation and we will hold your dates while you decide.</div>` : ''}
    </div>
    ${contacts ? `<div class="contact">${contacts}</div>` : ''}
    <div class="sign">
      ${id.logo ? `<img src="${esc(id.logo)}" alt="" onerror="this.remove()">` : ''}
      <div>
        <b>${esc(id.officialName || id.name)}</b>
        ${cfg.tagline ? `<span>${esc(cfg.tagline)}</span>` : ''}
      </div>
    </div>
  </section>`;

  /* ------------------------------ stylesheet ------------------------------ */

  const onPrimary = readableOn(theme.colors.primary);
  const ink = theme.colors.text;

  return `<!doctype html><html><head><meta charset="utf-8"/><meta name="pdf-page-numbers" content="skip-first"/>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,600;9..144,700&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet"/>
<style>
${themeCss(theme.colors)}
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }

:root {
  --ink: ${ink};
  /* shade() takes a fraction of the way to white, not a percentage: 46 and 72 both clamp to
     #ffffff, which turned every label and every body paragraph invisible on white paper. */
  --muted: ${shade(ink, 0.4)};
  --faint: ${shade(ink, 0.58)};
  --rule: ${theme.colors.soft};
  --tint: ${theme.colors.tint};
  --brand: var(--q-primary);
  --brand-dk: var(--q-primary-dark);
  --accent: var(--q-accent);
  --on-brand: ${onPrimary};
  --gut: 17mm;
}

html { font-size: 10.5pt; }
body {
  font-family: 'Inter', -apple-system, 'Segoe UI', Arial, sans-serif;
  color: var(--ink); background: #fff; line-height: 1.55;
  font-variant-numeric: tabular-nums;
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3 { font-family: 'Fraunces', Georgia, serif; font-weight: 600; line-height: 1.15; letter-spacing: -0.01em; }

/* ---------- page geometry ----------
   No element is given a page's height. A short trip makes a short document; the only forced
   breaks are the ones that carry meaning, and a section never splits its own heading off the
   content under it. */
/* The page margin, not padding on a wrapper, is what gives every sheet after the first its
   top and bottom air. With margin:0 and the gutter on the wrapper instead, page two onward
   began flush against the paper's edge, because padding applies once to the whole box and
   not again at each break. The cover is the exception and bleeds to the trim. */
/* A literal, not var(--gut): custom properties resolve inconsistently inside @page, and a
   margin that is silently dropped there is invisible until a printed sheet comes out wrong. */
@page { size: A4; margin: 15mm 17mm 14mm; }
@page cover { margin: 0; }
.cover { page: cover; }

/* @page exists only when printing. The on-screen preview puts this same HTML in an iframe,
   where those margins do nothing at all — so without a gutter of its own the document ran to
   both edges of the frame and the right-hand column (the day dates) was clipped off. Screen
   gets the padding; print drops it again and lets the page margin do the work, so the two
   stay the same document. */
.doc { padding: 12mm var(--gut) 14mm; }
@media print { .doc { padding: 0; } }
.brk { break-before: page; page-break-before: always; }

/* ============================ cover ============================ */
.cover {
  position: relative; height: 297mm; overflow: hidden;
  background: linear-gradient(150deg, var(--brand) 0%, var(--brand-dk) 58%, ${shade(theme.colors.primaryDark, -18)} 100%);
  color: #fff; display: flex; break-after: page; page-break-after: always;
}
.cover-art { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
/* Dark at the foot, clear at the head: the photograph stays readable as a photograph while the
   type over the lower third keeps its contrast whatever the picture happens to be. */
.cover-veil {
  position: absolute; inset: 0;
  background: linear-gradient(185deg, rgba(8,18,38,0.52) 0%, rgba(8,18,38,0.18) 34%, rgba(8,18,38,0.62) 72%, rgba(8,18,38,0.88) 100%);
}
.cover-in { position: relative; z-index: 1; flex: 1; display: flex; flex-direction: column; padding: 16mm var(--gut) 14mm; }

.cover-top { display: flex; align-items: center; gap: 11px; }
.cover-logo { height: 46px; max-width: 150px; object-fit: contain; }
.cover-brand { min-width: 0; }
.cover-name { font-size: 13.5pt; font-weight: 700; letter-spacing: -0.01em; line-height: 1.2; }
.cover-site { font-size: 7.6pt; letter-spacing: 0.1em; text-transform: uppercase; opacity: 0.78; margin-top: 2px; }
.cover-ref { margin-left: auto; text-align: right; font-size: 7.6pt; letter-spacing: 0.14em; text-transform: uppercase; opacity: 0.82; }
.cover-ref b { display: block; font-size: 13pt; letter-spacing: 0; margin-top: 1px; }

/* With a photograph the title sits low, over the darkest part of the image. With no
   photograph there is nothing for it to sit against, and bottom-aligning it left the top
   two-thirds of the sheet as one flat empty field — so the block centres instead and the
   cover reads as composed rather than as a page that failed to load. */
.cover-mid { margin-top: auto; padding-bottom: 9mm; }
.cover:not(.has-art) .cover-mid { margin-bottom: auto; padding-bottom: 0; }
.cover-kicker { font-size: 8pt; letter-spacing: 0.26em; text-transform: uppercase; opacity: 0.8; margin-bottom: 7px; }
.cover-title { font-size: 44pt; font-weight: 600; letter-spacing: -0.025em; text-shadow: 0 2px 22px rgba(0,0,0,0.3); }
.cover-tag { margin-top: 8px; font-size: 11.5pt; font-weight: 300; opacity: 0.92; max-width: 72%; }

.cover-card {
  display: flex; align-items: stretch; gap: 0;
  background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.26);
  border-radius: 14px; overflow: hidden; backdrop-filter: blur(3px);
}
.cover-facts { flex: 1; display: grid; grid-template-columns: 1fr 1fr; gap: 0; }
.cover-facts .fact { padding: 9px 14px; border-right: 1px solid rgba(255,255,255,0.16); border-bottom: 1px solid rgba(255,255,255,0.16); }
.cover-facts .fact:nth-child(2n) { border-right: 0; }
.cover-facts .fact:nth-last-child(-n+2) { border-bottom: 0; }
.cover-facts .fact-k { font-size: 7.2pt; letter-spacing: 0.15em; text-transform: uppercase; opacity: 0.74; }
.cover-facts .fact-v { font-size: 10.5pt; font-weight: 600; margin-top: 1px; }
.cover-price { width: 46mm; flex-shrink: 0; background: var(--accent); color: ${readableOn(theme.colors.accent)}; padding: 12px 14px; display: flex; flex-direction: column; justify-content: center; }
.cp-k { font-size: 7.2pt; letter-spacing: 0.15em; text-transform: uppercase; opacity: 0.82; }
.cp-v { font-family: 'Fraunces', Georgia, serif; font-size: 20pt; font-weight: 700; line-height: 1.1; margin-top: 2px; }
.cp-x { font-size: 8pt; opacity: 0.86; margin-top: 2px; }

/* ============================ sections ============================ */
.sec { padding-top: 8mm; break-inside: auto; }
.sec + .sec { padding-top: 8mm; }
/* The eyebrow and its heading travel together: never the label at the foot of one page and
   the heading at the top of the next. */
.sec-h { margin-bottom: 5mm; break-inside: avoid; page-break-inside: avoid; break-after: avoid; page-break-after: avoid; }
.eyebrow { font-size: 7.4pt; letter-spacing: 0.22em; text-transform: uppercase; color: var(--accent); font-weight: 600; }
.sec-h h2 { font-size: 20pt; margin-top: 3px; color: var(--brand-dk); }
.sec-h::after { content: ''; display: block; width: 46px; height: 2.5px; background: var(--accent); border-radius: 2px; margin-top: 9px; }

/* ---------- fact grid ---------- */
.facts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0; border-top: 1px solid var(--rule); }
.facts .fact { padding: 8px 14px 9px; border-bottom: 1px solid var(--rule); border-right: 1px solid var(--rule); }
.facts .fact:nth-child(3n) { border-right: 0; }
/* The last fact closes the grid whether or not its row is full. Without this, a row with one
   or two facts in it left a vertical hairline hanging down beside empty space, which reads as
   a half-drawn table rather than a deliberate stop. */
.facts .fact:last-child { border-right: 0; }
.fact-k { font-size: 7.2pt; letter-spacing: 0.14em; text-transform: uppercase; color: var(--faint); }
.fact-v { font-size: 10.5pt; font-weight: 600; margin-top: 1px; }
.fact-v i { font-style: normal; color: var(--accent); padding: 0 1px; }
.fact-x { font-size: 8.4pt; color: var(--muted); }

/* ---------- price ---------- */
.price { margin-top: 7mm; display: flex; flex-direction: column; align-items: flex-end; }
.price-t { width: 86mm; border-collapse: collapse; }
.price-t td { padding: 6px 0; font-size: 10pt; border-bottom: 1px solid var(--rule); }
.price-t td.n { text-align: right; font-weight: 500; }
.price-t tr.tot td { border-bottom: 0; border-top: 2px solid var(--brand-dk); padding-top: 9px; font-family: 'Fraunces', Georgia, serif; font-size: 14pt; font-weight: 700; color: var(--brand-dk); }
.price-pp { width: 86mm; margin-top: 5px; font-size: 8.6pt; color: var(--muted); text-align: right; }

/* ---------- stays ---------- */
.stays { border-top: 1px solid var(--rule); }
.stay { display: flex; align-items: center; gap: 14px; padding: 10px 2px; border-bottom: 1px solid var(--rule); break-inside: avoid; page-break-inside: avoid; }
.stay-city { width: 34mm; flex-shrink: 0; }
.stay-city-n { font-family: 'Fraunces', Georgia, serif; font-size: 12.5pt; font-weight: 600; color: var(--brand-dk); line-height: 1.2; }
.stay-city-x { font-size: 8pt; color: var(--faint); letter-spacing: 0.04em; }
.stay-main { flex: 1; min-width: 0; }
.stay-name { font-size: 10.6pt; font-weight: 600; }
.stay-date { font-size: 8.6pt; color: var(--muted); white-space: nowrap; }
.stars { color: var(--accent); font-size: 8.6pt; letter-spacing: 1px; }

.chips { margin-top: 5px; display: flex; flex-wrap: wrap; gap: 5px; }
.chip { font-size: 7.8pt; font-weight: 500; color: var(--brand-dk); background: var(--tint); border: 1px solid var(--rule); border-radius: 999px; padding: 1.5px 9px; }

.note { margin-top: 7px; font-size: 8.4pt; color: var(--faint); font-style: italic; }

/* ---------- itinerary ---------- */
.days { position: relative; }
.day { display: flex; gap: 14px; break-inside: avoid; page-break-inside: avoid; padding-bottom: 5mm; }
.day-rail { position: relative; width: 26px; flex-shrink: 0; }
.day-no {
  width: 26px; height: 26px; border-radius: 50%; background: var(--brand); color: var(--on-brand);
  font-size: 9.5pt; font-weight: 700; display: flex; align-items: center; justify-content: center;
}
/* The thread down the left margin that makes a list of days read as one journey. It stops at
   the last day: a line running past the final stop looks like a page that failed to finish. */
.day:not(:last-child) .day-rail::after {
  content: ''; position: absolute; left: 12px; top: 30px; bottom: -7mm; width: 2px; background: var(--rule);
}
.day-main { flex: 1; min-width: 0; padding-bottom: 1px; }
.day-head { display: flex; align-items: baseline; gap: 10px; }
.day-head h3 { font-size: 13pt; color: var(--brand-dk); }
.day-head time { margin-left: auto; font-size: 8.4pt; color: var(--faint); white-space: nowrap; letter-spacing: 0.04em; }
.day-main p { margin-top: 4px; font-size: 9.8pt; color: var(--muted); }

/* ---------- inclusions ---------- */
.incols { display: grid; grid-template-columns: 1fr 1fr; gap: 0 10mm; }
.incol h3 { font-size: 11pt; margin-bottom: 7px; padding-bottom: 5px; border-bottom: 2px solid var(--rule); }
.incol.yes h3 { color: #157347; border-bottom-color: #157347; }
.incol.no h3 { color: #b02a37; border-bottom-color: #b02a37; }
.incol ul { list-style: none; }
.incol li { position: relative; padding-left: 17px; font-size: 9.6pt; margin-bottom: 5px; break-inside: avoid; }
.incol li::before { position: absolute; left: 0; top: -0.5px; font-weight: 700; }
.incol.yes li::before { content: '\\2713'; color: #157347; }
.incol.no li::before { content: '\\00d7'; color: #b02a37; font-size: 11pt; top: -1.5px; }
.extras { margin-top: 7mm; background: var(--tint); border-left: 3px solid var(--accent); border-radius: 0 8px 8px 0; padding: 9px 13px; font-size: 9.4pt; }
.extras b { color: var(--brand-dk); }

/* ---------- why us ---------- */
.points { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm 8mm; }
.point { border-left: 2.5px solid var(--accent); padding-left: 11px; break-inside: avoid; }
.point-t { font-weight: 700; font-size: 10.2pt; color: var(--brand-dk); }
.point-x { font-size: 9.4pt; color: var(--muted); margin-top: 2px; }
/* A strip of four, not a 2x2 block. Square posters two-up stood half a page tall, which left
   whatever followed them with nowhere to go and cost the document a whole extra sheet. Across
   the full measure they are supporting evidence at the size supporting evidence deserves. */
.posters { margin-top: 7mm; display: grid; grid-template-columns: repeat(4, 1fr); gap: 4mm; break-inside: avoid; page-break-inside: avoid; }
.posters img { width: 100%; border: 1px solid var(--rule); border-radius: 8px; display: block; break-inside: avoid; }
.rlinks { margin-top: 6mm; font-size: 9pt; color: var(--muted); }
.rlinks span { display: inline-block; margin-right: 16px; }
.rlinks b { color: var(--brand-dk); }

/* ---------- payment ---------- */
.pay { display: flex; gap: 8mm; align-items: flex-start; }
.pay-t { border-collapse: collapse; min-width: 86mm; }
.pay-t td { padding: 6px 14px 6px 0; font-size: 9.8pt; border-bottom: 1px solid var(--rule); }
.pay-t td:first-child { color: var(--faint); font-size: 8.2pt; letter-spacing: 0.1em; text-transform: uppercase; white-space: nowrap; }
.pay-t td:last-child { font-weight: 600; }
.pay-note { flex: 1; background: var(--tint); border-radius: 10px; padding: 11px 14px; font-size: 9.2pt; color: var(--muted); }

/* ---------- terms ---------- */
.term { break-inside: avoid; page-break-inside: avoid; margin-bottom: 6mm; }
.term h3 { font-size: 11pt; color: var(--brand-dk); margin-bottom: 4px; }
.term p { font-size: 9.4pt; color: var(--muted); margin-bottom: 5px; }
.term ul { list-style: none; }
.term li { position: relative; padding-left: 14px; font-size: 9.3pt; color: var(--muted); margin-bottom: 3px; }
.term li::before { content: ''; position: absolute; left: 2px; top: 7px; width: 4px; height: 4px; border-radius: 50%; background: var(--accent); }
.term-t { width: 100%; border-collapse: collapse; margin: 5px 0 6px; }
.term-t th { background: var(--tint); font-size: 8.2pt; letter-spacing: 0.08em; text-transform: uppercase; color: var(--brand-dk); text-align: left; padding: 6px 10px; }
.term-t td { font-size: 9.3pt; padding: 5px 10px; border-bottom: 1px solid var(--rule); }

/* ---------- closing ---------- */
.closing { margin-top: 12mm; padding-top: 9mm; border-top: 2px solid var(--brand-dk); break-inside: avoid; page-break-inside: avoid; }
.thanks-k { font-size: 7.6pt; letter-spacing: 0.24em; text-transform: uppercase; color: var(--accent); font-weight: 600; }
.thanks-t { font-family: 'Fraunces', Georgia, serif; font-size: 17pt; font-weight: 600; color: var(--brand-dk); margin-top: 4px; }
.thanks-x { font-size: 9.6pt; color: var(--muted); margin-top: 4px; }
.contact { margin-top: 7mm; display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10mm; }
.contact div { font-size: 9.4pt; display: flex; gap: 9px; }
.contact span { flex-shrink: 0; width: 20mm; font-size: 7.6pt; letter-spacing: 0.12em; text-transform: uppercase; color: var(--faint); padding-top: 2.5px; }
.sign { margin-top: 8mm; display: flex; align-items: center; gap: 11px; }
.sign img { height: 34px; max-width: 110px; object-fit: contain; }
.sign b { display: block; font-size: 10.4pt; color: var(--brand-dk); }
.sign span { display: block; font-size: 8.8pt; color: var(--faint); font-style: italic; }
</style></head>
<body>
${coverBlock}
<main class="doc">
${glanceBlock}
${on('hotels') ? stayBlock : ''}
${on('itinerary') ? itineraryBlock : ''}
${on('inclusions') ? incBlock : ''}
${on('payment') ? payBlock : ''}
${on('whyUs') ? whyBlock : ''}
${on('terms') ? termsBlock : ''}
${on('contact') ? closing : ''}
</main>
</body></html>`;
}
