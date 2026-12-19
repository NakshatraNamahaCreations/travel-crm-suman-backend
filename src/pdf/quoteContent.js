/**
 * What the guest reads in a quotation, tidied at print time. Nothing here is saved: the quote
 * keeps whatever the team wrote.
 *
 *  - withoutTransportLines: day text no longer repeats the cab booked that day. Older quotes had
 *    the cab's name added to every day's description when the day plan was built.
 *  - withTaxInclusion: a price that already includes GST does not list "GST / taxes" under
 *    exclusions; it says "GST 5% included" under inclusions instead.
 *  - withPaymentTerms: a Payment Terms section on the quotation (advance and balance).
 *  - priceSplit: per adult / per child figures that add up exactly to the total.
 */

const lineKey = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const inr = (n) => '\u20B9' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const selected = (q) => (q?.packages || [])[q?.selectedPackageIndex || 0] || {};
const daysOf = (x, dflt) => (Array.isArray(x.days) && x.days.length ? x.days : [dflt]).filter(Boolean).map(Number);

/** The lines a transport may have left in a day's description. */
function transportKeys(t) {
  const loc = String(t.serviceLocation || '').trim();
  const type = String(t.serviceType || '').trim();
  return [
    loc, type,
    [type, t.startTime].filter(Boolean).join(' · '),
    [loc, type].filter(Boolean).join(' — '),
    [loc, type].filter(Boolean).join(' - '),
  ].map(lineKey).filter(Boolean);
}

/** @param {object} quote plain quote object @returns {object} the quote, day text without cab lines */
export function withoutTransportLines(quote) {
  const days = Array.isArray(quote?.days) ? quote.days : [];
  const keys = new Set((quote?.packages || []).flatMap((p) => (p.transports || []).flatMap(transportKeys)));
  if (!days.length || !keys.size) return quote;
  let changed = false;
  const out = days.map((d) => {
    const text = String(d.description || '');
    const kept = text.split('\n').filter((l) => !keys.has(lineKey(l)));
    if (kept.length === text.split('\n').length) return d;
    changed = true;
    return { ...d, description: kept.join('\n').trim() };
  });
  return changed ? { ...quote, days: out } : quote;
}

/** The transports booked on one day, as "SUV (Xylo/Ertiga) — Srinagar sightseeing". */
export function transportsOnDay(quote, dayNo) {
  const pkg = selected(quote);
  return (pkg.transports || [])
    .filter((t) => daysOf(t, t.day || 1).includes(Number(dayNo)))
    .map((t) => {
      const veh = (pkg.sameCabType ? pkg.sharedCabItems || [] : t.items || [])
        .map((i) => String(i.type || '').trim() && (i.qty > 1 ? `${i.qty} × ${i.type}` : i.type)).filter(Boolean).join(', ');
      const what = t.serviceType || t.serviceLocation || 'Transfer';
      return [veh, what].filter(Boolean).join(' — ');
    });
}

// GST lines in an exclusions list. A local tourist tax is not GST and stays.
const GST_RX = /\bgst\b|goods and services tax|^\s*(all\s+)?(applicable\s+)?(govt\.?\s+|government\s+)?taxes?\b|\b(govt\.?|government)\s+taxes?\b|\bservice tax\b/i;

/** @param {object} quote plain quote object @returns {object} the quote with GST moved to inclusions when the price has it */
export function withTaxInclusion(quote) {
  const pkg = selected(quote);
  const pct = Number(pkg.taxPercent) || 0;
  if (!pkg.taxApplied || !pct || !(Number(quote?.pricing?.tax) > 0)) return quote;
  // Multi-line entries lose only their GST lines.
  const exclusions = (quote.exclusions || []).map((x) => String(x || '').split('\n').filter((l) => !GST_RX.test(l)).join('\n').trim()).filter(Boolean);
  const name = String(pkg.taxName || 'GST').trim() || 'GST';
  const has = (quote.inclusions || []).some((x) => /\bgst\b|\btax/i.test(x) && /includ/i.test(x));
  const inclusions = has ? quote.inclusions || [] : [...(quote.inclusions || []), `${name} ${pct}% included in the price`];
  return { ...quote, inclusions, exclusions };
}

const PAYMENT_RX = /payment|advance|balance/i;
const pick = (...v) => v.map(Number).find((n) => Number.isFinite(n) && n > 0);

/**
 * The organization with a Payment Terms policy on its quotations, when none prints yet: the
 * company's own payment text (Terms & Policies, even if not ticked for quotations); else the
 * advance % and balance days from the company profile; else a standard line.
 * @param {object|null} org plain OrgProfile @param {object} quote plain quote object
 */
export function withPaymentTerms(org, quote) {
  const policies = Array.isArray(org?.policies) ? org.policies : [];
  const filled = (p) => String(p?.title || '').trim() && String(p?.body || '').trim();
  const isPayment = (p) => filled(p) && (p.kind === 'payment' || PAYMENT_RX.test(p.title));
  const onQuote = (p) => p?.showOn?.quotation;
  const destPayment = (quote?.query?.destinations || []).some((d) => (d?.policies || []).some((p) => isPayment(p) && p?.showOn?.quotation !== false));
  if (policies.some((p) => isPayment(p) && onQuote(p)) || destPayment) return org;

  const own = policies.find(isPayment);
  const pt = org?.paymentTerms || {};
  const pct = pick(pt.advancePercent, org?.advancePercent, org?.quotation?.advance?.show ? org.quotation.advance.percent : null);
  const days = pick(pt.balanceDaysBefore, pt.balanceDueDays, org?.balanceDueDays);
  const total = Number(quote?.pricing?.total) || 0;
  const start = quote?.startDate || quote?.query?.startDate;
  let body;
  // The company's own wording first: it may say more than a percentage ("before the 2nd day").
  if (own) {
    body = own.body;
  } else if (pct || days) {
    const p = pct || 30;
    const adv = Math.round((total * p) / 100);
    const due = start && days ? new Date(new Date(start).getTime() - days * 86400000) : null;
    body = [
      `${p}% advance${total ? ` (${inr(adv)})` : ''} to confirm the booking.`,
      `Balance${total ? ` (${inr(total - adv)})` : ''} ${days ? `${days} days before travel${due ? `, by ${due.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}` : 'before travel'}.`,
    ].join('\n');
  } else {
    body = '30% advance to confirm the booking.\nBalance before travel.';
  }
  const order = own ? own.order ?? 0 : Math.max(0, ...policies.map((p) => Number(p.order) || 0)) + 1;
  const policy = { kind: 'payment', title: own?.title || 'Payment Terms', body, order, showOn: { quotation: true } };
  return { ...(org || {}), policies: [...policies.filter((p) => p !== own), policy] };
}

/**
 * The price per adult and per child, adding up exactly to the total.
 *
 * A child's share is what the quote spends on the child (extra bed / no-bed rates, child
 * tickets) marked up like the rest. With no child cost the adults carry the price and the
 * children are noted. A figure that does not divide evenly gives one traveller the odd rupees,
 * shown as its own group, so the parts always add up.
 *
 * @returns {{ groups: {label: string, count: number, each: number}[], perAdult: number,
 *   perChild: number|null, note: string, text: string }}
 */
export function priceSplit(quote) {
  const total = Math.round(Number(quote?.pricing?.total) || 0);
  const kids = (quote?.pax?.children || []).length;
  const adults = Number(quote?.pax?.adults) || (kids ? 0 : 1);
  const pkg = selected(quote);
  let childCost = 0;
  for (const h of pkg.hotels || []) {
    if (h.isAlternative) continue;
    const nights = Math.max(1, (h.nights || []).length || 1);
    childCost += ((Number(h.cwebRate) || 0) * (Number(h.cweb) || 0) + (Number(h.cnbRate) || 0) * (Number(h.cnb) || 0)) * nights;
  }
  for (const a of pkg.activities || []) {
    for (const it of a.items || []) if (/child|kid|infant/i.test(it.type || '')) childCost += Number(it.amount) || 0;
  }
  const cost = Number(pkg.costPrice) || Number(quote?.pricing?.subtotal) || 0;
  const priced = kids && adults && childCost > 0 && cost > childCost;

  // n people sharing `amount`: one or two groups whose figures add up exactly.
  const share = (amount, n, label) => {
    if (!n) return [];
    const base = Math.floor(amount / n);
    const odd = amount - base * n;
    return odd
      ? [{ label, count: odd, each: base + 1 }, { label, count: n - odd, each: base }].filter((g) => g.count)
      : [{ label, count: n, each: base }];
  };
  let groups;
  if (priced) {
    let perChild = Math.round((total * childCost) / cost / kids);
    let perAdult = Math.round((total - perChild * kids) / adults);
    const diff = total - perAdult * adults - perChild * kids;
    if (diff % kids === 0) perChild += diff / kids;
    else if (diff % adults === 0) perAdult += diff / adults;
    groups = diff % kids === 0 || diff % adults === 0
      ? [{ label: 'adult', count: adults, each: perAdult }, { label: 'child', count: kids, each: perChild }]
      : [...share(total - perChild * kids, adults, 'adult'), { label: 'child', count: kids, each: perChild }];
  } else {
    groups = share(total, adults || kids, kids && adults ? 'adult' : 'person');
  }
  const plural = (g) => (g.label === 'child' ? (g.count === 1 ? 'child' : 'children') : `${g.label}${g.count === 1 ? '' : 's'}`);
  const ages = (quote?.pax?.children || []).map((c) => Number(c?.age)).filter((n) => Number.isFinite(n) && n > 0);
  const kidWord = `${kids} child${kids === 1 ? '' : 'ren'}${ages.length ? ` (age ${ages.join(', ')})` : ''}`;
  const adultG = groups.filter((g) => g.label !== 'child');
  return {
    groups,
    perAdult: adultG.length ? Math.max(...adultG.map((g) => g.each)) : 0,
    perChild: priced ? groups.find((g) => g.label === 'child').each : null,
    note: kids && adults && !priced ? `Shared by ${adults} adult${adults === 1 ? '' : 's'}; the total also covers ${kidWord}.` : '',
    text: groups.map((g) => `${g.count} ${plural(g)} × ${inr(g.each)}`).join(' + '),
  };
}
