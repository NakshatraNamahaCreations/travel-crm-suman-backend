/**
 * The "luxury" quotation layout — a boutique travel brochure.
 *
 * Where the premium layout is a clean business document, this one is a piece of persuasion:
 * a full-bleed photographic cover, the destination set wide in a high-contrast serif, the
 * itinerary written as a numbered journey in the margin rather than a table, and a price
 * presented once, centred, without a breakdown fighting it for attention. It is for the
 * honeymoon and resort packages where the guest is buying a feeling before they buy a
 * schedule.
 *
 * Photographs carry it, so every one the quote can reach is used: the destination banner on
 * the cover and as section dividers, and each hotel's and activity's own picture where the
 * service is linked to a master record. Where there is no photograph the block falls back to
 * type and rules rather than leaving a grey rectangle — an empty image frame is the one thing
 * that makes an expensive-looking document look cheap.
 *
 * As with every layout here, the names, colours, terms and contact details come from the
 * organization's own profile and never from a shared default.
 */

import { resolveQuotationTheme, themeCss, readableOn, shade } from '../utils/quotationTheme.js';
import { orgIdentity, orgBank } from './orgIdentity.js';
import { sectionOn, dayIncluded, dayIncludedHtml, dayExtras, daySubtitleHtml, dayExtrasHtml } from './quotationOptions.js';
import { priceSplit } from './quoteContent.js';

/* ------------------------------ small helpers ------------------------------ */

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const inr = (n) => '&#8377;' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const fmtShort = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const uniq = (a) => [...new Set(a.filter(Boolean))];
const plain = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const isImg = (s) => typeof s === 'string' && /^(https?:|data:)/i.test(s);

/** Guests type their own names, usually in lower case. On a document like this one, printing
 *  "sathish" back at them undoes the rest of the page. Mixed case is left alone. */
const nameCase = (s) => String(s || '').replace(/\S+/g, (w) => (/[A-Z]/.test(w.slice(1)) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()));

/** Day numbers read as words in the margin: ONE, TWO, THREE. Past twelve the numeral is
 *  clearer than the word, and a three-week trip spelled out looks like a mistake. */
const WORDS = ['', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE'];
const dayWord = (n) => WORDS[n] || String(n);

/* ------------------------------- the document ------------------------------ */

export function quotationLuxuryHtml(q, org = null) {
  // Sections the company switched off under Quotation Template › Sections & style.
  const on = (key) => sectionOn(org, key);
  const id = orgIdentity(org);
  const bank = orgBank(org);
  const cfg = org?.quotation || {};
  const pkg = (q.packages || [])[q.selectedPackageIndex || 0] || {};
  const guest = q.query?.guest || {};

  const hotels = (pkg.hotels || []).filter((h) => !h.isAlternative);
  const adults = q.pax?.adults || 0;
  const children = (q.pax?.children || []).length;
  const pax = adults + children;
  const nights = q.nights || 0;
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
  const cover = isImg(theme.banner?.image) ? theme.banner.image : '';

  const price = q.pricing || {};
  const total = price.total || 0;
  // Per adult / per child figures that add up exactly to the total.
  const split = priceSplit(q);
  const perPerson = pax ? split.perAdult : 0;

  /* --------------------------- cover --------------------------- */

  const guestName = nameCase([guest.salutation, guest.name].filter(Boolean).join(' '));

  const coverBlock = `
<section class="cover${cover ? ' lit' : ''}">
  ${cover ? `<img class="cv-art" src="${esc(cover)}" alt="" onerror="this.remove()">` : ''}
  <div class="cv-veil"></div>
  <div class="cv-frame">
    <header class="cv-top">
      ${id.logo ? `<img class="cv-logo" src="${esc(id.logo)}" alt="" onerror="this.remove()">` : ''}
      <div class="cv-house">${esc(id.name)}</div>
    </header>

    <div class="cv-mid">
      <div class="cv-rule"></div>
      ${cfg.tagline ? `<p class="cv-sub">${esc(cfg.tagline)}</p>` : ''}
      <div class="cv-rule"></div>
      ${nights ? `<p class="cv-meta">${nights} ${nights === 1 ? 'night' : 'nights'} &middot; ${nights + 1} days${pax ? ` &middot; ${pax} travell${pax === 1 ? 'er' : 'ers'}` : ''}</p>` : ''}
    </div>

    <footer class="cv-foot">
      ${guestName ? `<div><span>Prepared for</span>${esc(guestName)}</div>` : ''}
      ${start ? `<div><span>Departing</span>${fmtDate(start)}</div>` : ''}
      ${q.quoteNumber ? `<div><span>Reference</span>No. ${esc(q.quoteNumber)}</div>` : ''}
    </footer>
  </div>
</section>`;

  /* --------------------------- the invitation --------------------------- */

  const facts = [
    ['The journey', destLine],
    ['Travelling', start ? `${fmtDate(start)}${end ? ` to ${fmtDate(end)}` : ''}` : ''],
    ['In your party', pax ? `${adults} adult${adults === 1 ? '' : 's'}${children ? `, ${children} child${children === 1 ? '' : 'ren'}` : ''}` : ''],
    ['Staying', hotels.length ? `${hotels.length} propert${hotels.length === 1 ? 'y' : 'ies'}${cities.length ? ` across ${cities.join(', ')}` : ''}` : ''],
  ].filter(([, v]) => v);

  const openingBlock = `
  <section class="chapter">
    <p class="dear">${guestName ? `Dear ${esc(guestName)},` : 'Dear traveller,'}</p>
    <p class="lede">
      Thank you for letting us plan this journey. What follows is the trip as we see it
      &mdash; where you will stay, how your days unfold, and what it comes to.
      ${destLine ? `We hope it reads like the ${esc(destLine)} you had in mind.` : ''}
    </p>
    <dl class="facts">
      ${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
    </dl>
  </section>`;

  /* ----------------------------- the stay ----------------------------- */

  const stayCards = hotels.map((h) => {
    const img = isImg(h.hotel?.imageUrl) ? h.hotel.imageUrl : '';
    // The second photo sits under the first in the same column.
    const img2 = isImg(h.hotel?.imageUrl2) ? h.hotel.imageUrl2 : '';
    const n = (h.nights || []).length || 1;
    const checkIn = start && (h.nights || []).length ? addDays(start, Math.min(...h.nights) - 1) : null;
    const notes = [h.roomType, h.mealPlan, h.rooms ? `${h.rooms} room${h.rooms === 1 ? '' : 's'}` : ''].filter(Boolean);
    const starCount = Math.min(Math.max(Number(h.hotel?.stars || h.stars) || 0, 0), 5);
    return `
    <article class="stay${img || img2 ? ' withpic' : ''}">
      ${img || img2 ? `<div class="stay-pic${img && img2 ? ' two' : ''}">${[img, img2].filter(Boolean).map((src) => `<img src="${esc(src)}" alt="" onerror="this.remove()">`).join('')}</div>` : ''}
      <div class="stay-text">
        <div class="stay-place">${esc(h.city || '')}${checkIn ? ` &middot; from ${fmtShort(checkIn)}` : ''}</div>
        <h3>${esc(h.hotelName || h.hotel?.name || 'Your hotel')}</h3>
        ${starCount ? `<div class="stay-stars">${'&#9733;'.repeat(starCount)}</div>` : ''}
        ${notes.length ? `<p class="stay-notes">${notes.map(esc).join(' &nbsp;&middot;&nbsp; ')}</p>` : ''}
        <p class="stay-nights">${n} night${n === 1 ? '' : 's'}</p>
      </div>
    </article>`;
  }).join('');

  // No forced break: the opening letter is four lines and a short table, so giving the rooms a
  // sheet of their own left the page before them two-thirds white — the complaint this whole
  // exercise started from. The journey still opens on a fresh page, where a break earns itself.
  const stayBlock = !hotels.length ? '' : `
  <section class="chapter">
    <div class="ch-head"><span>Where you will stay</span><h2>Your rooms</h2></div>
    <div class="stays">${stayCards}</div>
    <p class="aside">Each property is held subject to availability at the time of confirmation. Should one be unavailable we will offer an equivalent of the same standing, with your agreement.</p>
  </section>`;

  /* --------------------------- the itinerary --------------------------- */

  const transports = pkg.transports || [];
  const activities = pkg.activities || [];
  const onDay = (x, n) => (Array.isArray(x.days) && x.days.length ? x.days : [x.day || 1]).includes(n);

  const dayBlocks = (q.days || []).map((d) => {
    const n = d.dayNumber || 1;
    const date = d.date ? new Date(d.date) : (start ? addDays(start, n - 1) : null);
    const acts = activities.filter((a) => onDay(a, n));
    const svc = uniq([
      ...transports.filter((t) => onDay(t, n)).map((t) => t.serviceType || t.serviceLocation),
      ...acts.map((a) => a.name),
    ]);
    const body = plain(d.description || d.sightseeing);
    // One picture per day at most: the first activity that has one. A column of photographs
    // down the page would turn the itinerary into a gallery and bury the words.
    const pic = acts.map((a) => a.activity?.imageUrl).find(isImg) || '';
    return `
    <article class="day">
      <div class="day-no">
        <span class="dw">${dayWord(n)}</span>
        ${date ? `<span class="dd">${fmtShort(date)}</span>` : ''}
      </div>
      <div class="day-body">
        <h3>${esc(d.title || `Day ${n}`)}</h3>
        ${daySubtitleHtml(d)}
        ${body ? `<p>${esc(body)}</p>` : ''}
        ${dayExtrasHtml(d)}
        ${svc.length ? `<p class="day-svc">${svc.map(esc).join(' &nbsp;&middot;&nbsp; ')}</p>` : ''}
        ${dayIncludedHtml(d)}
        ${pic ? `<div class="day-pic"><img src="${esc(pic)}" alt="" onerror="this.parentElement.remove()"></div>` : ''}
      </div>
    </article>`;
  }).join('');

  const itineraryBlock = !dayBlocks ? '' : `
  <section class="chapter">
    <div class="ch-head"><span>Day by day</span><h2>The journey</h2></div>
    <div class="days">${dayBlocks}</div>
  </section>`;

  /* ------------------------------ the price ------------------------------ */

  const lines = [
    ['Package', price.subtotal],
    ['Service', price.markup],
    ['Discount', price.discount ? -Math.abs(price.discount) : 0],
    [`Taxes${q.taxPercent ? ` (${q.taxPercent}%)` : ''}`, price.tax],
  ].filter(([, v]) => Number(v));

  const priceBlock = total <= 0 ? '' : `
  <section class="chapter">
    <div class="ch-head"><span>The investment</span><h2>Your price</h2></div>
    <div class="price">
      <div class="price-sum">${inr(total)}</div>
      <div class="price-sub">${perPerson ? esc(split.text) : ''}${pax ? ` &middot; ${pax} travell${pax === 1 ? 'er' : 'ers'}` : ''}</div>
      ${lines.length > 1 ? `<table class="price-t">
        ${lines.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v < 0 ? '&minus; ' : ''}${inr(Math.abs(v))}</td></tr>`).join('')}
      </table>` : ''}
    </div>
  </section>`;

  /* --------------------------- what is included --------------------------- */

  const inc = (q.inclusions || []).filter(Boolean);
  const exc = (q.exclusions || []).filter(Boolean);
  const extras = (pkg.extras || []).map((e) => e.label || e.name).filter(Boolean);

  const incBlock = (!inc.length && !exc.length) ? '' : `
  <section class="chapter">
    <div class="ch-head"><span>The detail</span><h2>Included &amp; not included</h2></div>
    <div class="incols">
      ${inc.length ? `<div><h3>Included</h3><ul class="yes">${inc.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      ${exc.length ? `<div><h3>Not included</h3><ul class="no">${exc.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    </div>
    ${extras.length ? `<p class="aside gift">With our compliments &mdash; ${esc(extras.join(', '))}</p>` : ''}
  </section>`;

  /* ------------------------------ reassurance ------------------------------ */

  const points = (cfg.whyUs || []).filter((w) => w?.title || w?.text);
  const posters = (cfg.reviewImages || []).filter(isImg).slice(0, 3);
  const links = (cfg.reviewLinks || []).filter((r) => r?.url);

  const whyBlock = (!points.length && !posters.length && !links.length) ? '' : `
  <section class="chapter">
    <div class="ch-head"><span>In good hands</span><h2>${esc(cfg.whyUsHeadline || `Travelling with ${id.name || 'us'}`)}</h2></div>
    ${points.length ? `<div class="points">${points.map((w) => `
      <div>${w.title ? `<h3>${esc(w.title)}</h3>` : ''}${w.text ? `<p>${esc(w.text)}</p>` : ''}</div>`).join('')}</div>` : ''}
    ${posters.length ? `<div class="posters">${posters.map((s) => `<img src="${esc(s)}" alt="" onerror="this.remove()">`).join('')}</div>` : ''}
    ${links.length ? `<p class="aside">Read what our guests say &mdash; ${links.map((r) => `${esc(r.label || 'Reviews')}: ${esc(r.url)}`).join(' &nbsp;&middot;&nbsp; ')}</p>` : ''}
  </section>`;

  /* -------------------------- payment and terms -------------------------- */

  const payBlock = !bank ? '' : `
  <section class="chapter">
    <div class="ch-head"><span>To confirm</span><h2>Payment</h2></div>
    <dl class="facts tight">
      ${bank.holder ? `<div><dt>Account name</dt><dd>${esc(bank.holder)}</dd></div>` : ''}
      ${bank.accNo ? `<div><dt>Account number</dt><dd>${esc(bank.accNo)}</dd></div>` : ''}
      ${bank.ifsc ? `<div><dt>IFSC</dt><dd>${esc(bank.ifsc)}</dd></div>` : ''}
      ${bank.bank ? `<div><dt>Bank</dt><dd>${esc(bank.bank)}${bank.branch ? `, ${esc(bank.branch)}` : ''}</dd></div>` : ''}
    </dl>
    ${theme.bookingTerms ? `<p class="aside">${esc(theme.bookingTerms)}</p>` : ''}
  </section>`;

  const termSections = (theme.terms || []).filter((s) => s?.heading);
  const termsBlock = !termSections.length ? '' : `
  <section class="chapter">
    <div class="ch-head"><span>The small print</span><h2>Terms &amp; conditions</h2></div>
    <div class="terms">
      ${termSections.map((s) => `
        <div class="term">
          <div class="term-top">
          <h3>${esc(s.heading)}</h3>
          ${s.intro ? `<p>${esc(s.intro)}</p>` : ''}
          ${!(s.table?.rows || []).length && (s.items || []).length ? `<ul>${s.items.slice(0, 2).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          </div>
          ${(s.table?.rows || []).length ? `<table class="term-t">
            ${(s.table.headers || []).length ? `<thead><tr>${s.table.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>` : ''}
            <tbody>${s.table.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
          </table>` : ''}
          ${(() => { const rest = (s.table?.rows || []).length ? (s.items || []) : (s.items || []).slice(2); return rest.length ? `<ul>${rest.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''; })()}
        </div>`).join('')}
    </div>
  </section>`;

  /* ------------------------------- closing ------------------------------- */

  const contact = [
    id.phones?.length ? ['Telephone', id.phones.join(', ')] : null,
    id.emails?.length ? ['Email', id.emails.join(', ')] : null,
    id.websiteLabel ? ['Online', id.websiteLabel] : null,
    id.addressLines?.length ? ['Office', id.addressLines.map((l) => String(l).replace(/[,\s]+$/, '')).join(', ')] : null,
    id.gstin ? ['GSTIN', id.gstin] : null,
  ].filter(Boolean);

  const closing = `
  <section class="closing">
    <div class="cl-rule"></div>
    <p class="cl-line">We would be delighted to arrange this for you.</p>
    <p class="cl-small">Reply to this quotation and we will hold your dates while you decide.</p>
    ${contact.length ? `<dl class="facts tight cl-contact">${contact.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
    <div class="cl-sign">
      ${id.logo ? `<img src="${esc(id.logo)}" alt="" onerror="this.remove()">` : ''}
      <div>
        <b>${esc(id.officialName || id.name)}</b>
        ${cfg.tagline ? `<i>${esc(cfg.tagline)}</i>` : ''}
      </div>
    </div>
  </section>`;

  /* ------------------------------ stylesheet ------------------------------ */

  const ink = theme.colors.text;
  const onPrimary = readableOn(theme.colors.primary);

  return `<!doctype html><html><head><meta charset="utf-8"/><meta name="pdf-page-numbers" content="skip-first"/>
<link rel="preconnect" href="https://fonts.googleapis.com"/>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,500;0,600;1,300;1,400&family=Jost:wght@300;400;500&display=swap" rel="stylesheet"/>
<style>
${themeCss(theme.colors)}
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }

:root {
  --ink: ${ink};
  /* shade() takes a fraction toward white, not a percentage. */
  --muted: ${shade(ink, 0.34)};
  --faint: ${shade(ink, 0.56)};
  --hair: ${shade(ink, 0.82)};
  --brand: var(--q-primary);
  --brand-dk: var(--q-primary-dark);
  --accent: var(--q-accent);
  --on-brand: ${onPrimary};
  --gut: 22mm;
}

html { font-size: 11pt; }
body {
  font-family: 'Jost', -apple-system, 'Segoe UI', Arial, sans-serif;
  font-weight: 300; color: var(--ink); background: #fff; line-height: 1.68;
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3, .serif { font-family: 'Cormorant Garamond', Garamond, Georgia, serif; font-weight: 400; line-height: 1.12; }

/* A wide margin and a narrow measure are most of what makes this read as a brochure rather
   than a form. Nothing is given a page's height; the document is as long as the trip. */
@page { size: A4; margin: 16mm 18mm 15mm; }
@page cover { margin: 0; }
.cover { page: cover; }
.doc { padding: 0; }
/* @page margins exist only in print. The on-screen preview is this same file in an iframe,
   so without a gutter of its own the text would run to the edge of the frame there. */
@media screen { .doc { padding: 18mm var(--gut); } }
.brk { break-before: page; page-break-before: always; }

/* ============================== cover ============================== */
.cover {
  position: relative; height: 297mm; overflow: hidden; display: flex; color: #fff;
  background: linear-gradient(165deg, ${shade(theme.colors.primaryDark, 0.1)} 0%, var(--brand-dk) 45%, ${shade(theme.colors.primaryDark, -0.45)} 100%);
  break-after: page; page-break-after: always;
}
.cv-art { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
/* Even and deep. A boutique cover wants the photograph quietened all over so the type sits on
   it like foil on board, not a vignette with a bright middle fighting the title. */
.cv-veil { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(10,16,30,0.56) 0%, rgba(10,16,30,0.42) 45%, rgba(10,16,30,0.72) 100%); }
.cv-frame {
  position: relative; z-index: 1; flex: 1; display: flex; flex-direction: column;
  margin: 13mm; border: 1px solid rgba(255,255,255,0.42); padding: 12mm 10mm 10mm;
}
.cv-top { display: flex; align-items: center; justify-content: center; gap: 10px; }
.cv-logo { height: 40px; max-width: 120px; object-fit: contain; }
.cv-house { font-size: 8.5pt; letter-spacing: 0.42em; text-transform: uppercase; font-weight: 400; }

.cv-mid { margin: auto 0; text-align: left; }
/* With a photo the title sits on its own solid panel at the foot of the cover. Banner photos
   often carry their own lettering ("JAMMU & KASHMIR", a tagline); type laid straight over that
   reads as two titles fighting. The panel covers whatever is under it. */
.cover.lit .cv-mid {
  margin: auto -10mm 6mm; padding: 8mm 10mm 7mm;
  background: var(--brand-dk);
  border-top: 1px solid rgba(255,255,255,0.32); border-bottom: 1px solid rgba(255,255,255,0.32);
  box-shadow: 0 10px 34px rgba(0,0,0,0.35);
}
.cover.lit .cv-mid h1 { margin-top: 5mm; font-size: 40pt; text-shadow: none; }
.cover.lit .cv-veil { background: linear-gradient(180deg, rgba(10,16,30,0.42) 0%, rgba(10,16,30,0.10) 40%, rgba(10,16,30,0.55) 100%); }
.cv-rule { width: 54px; height: 1px; background: rgba(255,255,255,0.62); margin: 0; }
.cv-mid h1 { font-size: 46pt; font-weight: 300; letter-spacing: 0.1em; text-transform: uppercase; margin: 7mm 0 0; text-shadow: 0 2px 26px rgba(0,0,0,0.34); }
.cv-sub { font-family: 'Cormorant Garamond', Georgia, serif; font-style: italic; font-size: 15pt; font-weight: 300; opacity: 0.93; margin: 3mm 0 7mm; }
.cv-mid h1 + .cv-rule { margin-top: 7mm; }
.cv-meta { margin-top: 5mm; font-size: 8.4pt; letter-spacing: 0.26em; text-transform: uppercase; opacity: 0.84; }

.cv-foot { display: flex; justify-content: space-between; gap: 8mm; text-align: center; }
.cv-foot div { flex: 1; font-size: 9.6pt; }
.cv-foot span { display: block; font-size: 7pt; letter-spacing: 0.24em; text-transform: uppercase; opacity: 0.66; margin-bottom: 2px; }

/* ============================= chapters ============================= */
.chapter { padding-top: 9mm; }
.chapter:first-child { padding-top: 0; }
.ch-head { text-align: center; margin-bottom: 6mm; break-inside: avoid; page-break-inside: avoid; break-after: avoid; page-break-after: avoid; }
.ch-head span { display: block; font-size: 7.4pt; letter-spacing: 0.3em; text-transform: uppercase; color: var(--accent); }
.ch-head h2 { font-size: 22pt; font-weight: 400; color: var(--brand-dk); margin-top: 2mm; }
.ch-head h2::after { content: ''; display: block; width: 40px; height: 1px; background: var(--accent); margin: 3.5mm auto 0; }

/* ---------- opening letter ---------- */
.dear { font-family: 'Cormorant Garamond', Georgia, serif; font-size: 16pt; color: var(--brand-dk); }
.lede { margin-top: 3mm; font-size: 10.6pt; color: var(--muted); max-width: 135mm; }

/* ---------- labelled facts ---------- */
.facts { margin-top: 6mm; display: grid; grid-template-columns: 1fr 1fr; gap: 0; }
.facts > div { padding: 3.5mm 0; border-top: 1px solid var(--hair); }
.facts.tight > div { padding: 3.5mm 0; }
.facts dt { font-size: 7.2pt; letter-spacing: 0.22em; text-transform: uppercase; color: var(--faint); }
.facts dd { font-family: 'Cormorant Garamond', Georgia, serif; font-size: 14pt; color: var(--ink); margin-top: 1mm; line-height: 1.3; }

/* ---------- the rooms ---------- */
.stays { display: grid; grid-template-columns: 1fr 1fr; gap: 5mm 8mm; }
.stays .stay.withpic { grid-column: 1 / -1; }
.stay { break-inside: avoid; page-break-inside: avoid; }
.stay.withpic { display: grid; grid-template-columns: 62mm 1fr; gap: 8mm; align-items: center; }
.stay-pic img { width: 100%; height: 44mm; object-fit: cover; display: block; }
.stay-pic.two img { height: 30mm; }
.stay-pic.two img + img { margin-top: 2mm; }
.stay-place { font-size: 7.4pt; letter-spacing: 0.24em; text-transform: uppercase; color: var(--accent); }
.stay-text h3 { font-size: 16pt; color: var(--brand-dk); margin-top: 2mm; }
.stay-stars { color: var(--accent); font-size: 9pt; letter-spacing: 3px; margin-top: 1.5mm; }
.stay-notes { font-size: 9.4pt; color: var(--muted); margin-top: 2.5mm; }
.stay-nights { font-family: 'Cormorant Garamond', Georgia, serif; font-style: italic; font-size: 11pt; color: var(--faint); margin-top: 1mm; }
.stay:not(.withpic) .stay-text { border-left: 1px solid var(--hair); padding-left: 7mm; }

/* ---------- the journey ---------- */
.day { display: grid; grid-template-columns: 24mm 1fr; gap: 7mm; padding-bottom: 6mm; break-inside: avoid; page-break-inside: avoid; }
.day-no { text-align: right; padding-top: 2mm; }
.dw { display: block; font-family: 'Cormorant Garamond', Georgia, serif; font-size: 15pt; letter-spacing: 0.16em; color: var(--accent); }
.dd { display: block; font-size: 7.4pt; letter-spacing: 0.18em; text-transform: uppercase; color: var(--faint); margin-top: 1mm; }
.day-body { border-left: 1px solid var(--hair); padding-left: 7mm; }
.day-body h3 { font-size: 15pt; color: var(--brand-dk); }
.day-body p { font-size: 10pt; color: var(--muted); margin-top: 1.5mm; }
.day-svc { font-size: 8.6pt !important; letter-spacing: 0.1em; text-transform: uppercase; color: var(--faint) !important; margin-top: 3mm !important; }
.day-pic { margin-top: 5mm; }
.day-pic img { width: 100%; max-height: 52mm; object-fit: cover; display: block; }

/* ---------- the price ---------- */
.price { text-align: center; padding: 6mm 0; border-top: 1px solid var(--hair); border-bottom: 1px solid var(--hair); }
.price-sum { font-family: 'Cormorant Garamond', Georgia, serif; font-size: 32pt; font-weight: 400; color: var(--brand-dk); line-height: 1; }
.price-sub { font-size: 8.6pt; letter-spacing: 0.2em; text-transform: uppercase; color: var(--faint); margin-top: 3mm; }
.price-t { margin: 7mm auto 0; border-collapse: collapse; min-width: 74mm; }
.price-t td { padding: 2mm 6mm; font-size: 9.4pt; color: var(--muted); }
.price-t td:first-child { text-align: left; }
.price-t td:last-child { text-align: right; }

/* ---------- included ---------- */
.incols { display: grid; grid-template-columns: 1fr 1fr; gap: 0 11mm; }
.incols h3 { font-size: 13pt; color: var(--brand-dk); padding-bottom: 3mm; border-bottom: 1px solid var(--hair); }
.incols ul { list-style: none; margin-top: 4mm; }
.incols li { position: relative; padding-left: 7mm; font-size: 9.8pt; color: var(--muted); margin-bottom: 2.5mm; break-inside: avoid; }
.incols li::before { position: absolute; left: 0; top: 0; font-size: 9pt; color: var(--accent); }
.incols .yes li::before { content: '\\2014'; }
.incols .no li::before { content: '\\00d7'; opacity: 0.6; }

/* ---------- reassurance ---------- */
.points { display: grid; grid-template-columns: 1fr 1fr; gap: 7mm 10mm; }
.points h3 { font-size: 13pt; color: var(--brand-dk); }
.points p { font-size: 9.6pt; color: var(--muted); margin-top: 1.5mm; }
.posters { margin-top: 8mm; display: grid; grid-template-columns: repeat(3, 1fr); gap: 5mm; break-inside: avoid; page-break-inside: avoid; }
.posters img { width: 100%; display: block; border: 1px solid var(--hair); }

/* ---------- terms ---------- */
.term { margin-bottom: 5mm; }
.term-top { break-inside: avoid; page-break-inside: avoid; }
.term h3 { font-size: 13pt; color: var(--brand-dk); margin-bottom: 2mm; }
.term p { font-size: 9.4pt; color: var(--muted); margin-bottom: 2mm; }
.term ul { list-style: none; }
.term li { position: relative; padding-left: 5mm; font-size: 9.4pt; color: var(--muted); margin-bottom: 1.5mm; }
.term li::before { content: '\\2014'; position: absolute; left: 0; color: var(--accent); }
.term-t { width: 100%; border-collapse: collapse; margin: 3mm 0 4mm; }
.term-t th { font-size: 7.4pt; letter-spacing: 0.18em; text-transform: uppercase; color: var(--faint); text-align: left; padding: 2mm 3mm; border-bottom: 1px solid var(--hair); font-weight: 400; }
.term-t td { font-size: 9.4pt; color: var(--muted); padding: 2mm 3mm; border-bottom: 1px solid var(--hair); }

/* ---------- asides ---------- */
.aside { margin-top: 6mm; font-family: 'Cormorant Garamond', Georgia, serif; font-style: italic; font-size: 11pt; color: var(--faint); text-align: center; max-width: 140mm; margin-left: auto; margin-right: auto; }
.aside.gift { color: var(--brand-dk); }

/* ---------- closing ---------- */
.closing { margin-top: 6mm; text-align: center; }
.cl-rule, .cl-line, .cl-small { break-after: avoid; page-break-after: avoid; }
.cl-rule { width: 54px; height: 1px; background: var(--accent); margin: 0 auto 5mm; }
.cl-line { font-family: 'Cormorant Garamond', Georgia, serif; font-size: 20pt; color: var(--brand-dk); }
.cl-small { font-size: 9.6pt; color: var(--muted); margin-top: 2mm; }
.cl-contact { max-width: 150mm; margin-left: auto; margin-right: auto; text-align: left; }
.cl-contact dd { font-size: 12pt; }
.cl-sign { margin-top: 6mm; display: flex; align-items: center; justify-content: center; gap: 4mm; }
.cl-sign img { height: 32px; max-width: 100px; object-fit: contain; }
.cl-sign div { text-align: left; }
.cl-sign b { display: block; font-family: 'Cormorant Garamond', Georgia, serif; font-size: 14pt; font-weight: 500; color: var(--brand-dk); }
.cl-sign i { display: block; font-family: 'Cormorant Garamond', Georgia, serif; font-size: 10.5pt; color: var(--faint); }
</style></head>
<body>
${coverBlock}
<main class="doc">
${openingBlock}
${on('hotels') ? stayBlock : ''}
${on('itinerary') ? itineraryBlock : ''}
${priceBlock}
${on('inclusions') ? incBlock : ''}
${on('whyUs') ? whyBlock : ''}
${on('payment') ? payBlock : ''}
${on('terms') ? termsBlock : ''}
${on('contact') ? closing : ''}
</main>
</body></html>`;
}
