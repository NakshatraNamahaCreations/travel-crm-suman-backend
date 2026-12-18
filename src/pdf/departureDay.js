/**
 * The last day of a trip is the day the guest goes home. Quotes often reached the PDF with it
 * empty — the destination's saved plan was shorter than the trip, or the day was never written
 * on the Create Itinerary page — so the document ended on a bare "Day 6" or a title with nothing
 * under it.
 *
 * At print time, an empty last day takes the trip destination's own departure day (Settings ›
 * Destinations), else a standard departure line. Nothing is saved: the quote keeps whatever the
 * team wrote, and a day they did write is never touched.
 */

const DEPARTURE_RX = /depart|drop|fly back|flight back|return home|leave for home|tour ends|onward journey/i;
const GENERIC = {
  title: 'Departure',
  description: 'After breakfast, check out from the hotel and transfer to the airport / railway station for your onward journey. Tour ends with happy memories.',
};

const isPlaceholderTitle = (t) => !String(t || '').trim() || /^day\s*\d+$/i.test(String(t).trim());
const isEmpty = (d) => !String(d?.description || '').trim()
  && !String(d?.sightseeing || '').trim()
  && !(d?.extras || []).length;

/** The trip destinations' saved departure day, preferring the last day of a plan. */
function savedDepartureDay(quote) {
  const dests = (quote?.query?.destinations || []).filter((d) => d && typeof d === 'object');
  for (const dest of dests) {
    const plan = (dest.itinerary || []).filter((d) => d && (d.title || d.description));
    const last = plan[plan.length - 1];
    if (last && DEPARTURE_RX.test(`${last.title} ${last.description}`)) return last;
  }
  for (const dest of dests) {
    const hit = (dest.itinerary || []).find((d) => d && DEPARTURE_RX.test(`${d.title} ${d.description}`));
    if (hit) return hit;
  }
  return null;
}

/** @param {object} quote plain quote object @returns {object} the same quote, or a copy with the last day filled */
export function withDepartureDay(quote) {
  const days = Array.isArray(quote?.days) ? quote.days : [];
  if (!days.length) return quote;
  const lastNo = Math.max(...days.map((d, i) => Number(d.dayNumber) || i + 1));
  const idx = days.findIndex((d, i) => (Number(d.dayNumber) || i + 1) === lastNo);
  const last = days[idx];
  // Only the final day of the whole trip, and only when nobody wrote anything for it.
  if (lastNo < (Number(quote.nights) || 0) + 1 || !isEmpty(last)) return quote;

  const saved = savedDepartureDay(quote);
  const filled = {
    ...last,
    // A title the team typed ("Srinagar departure") stays; only a bare "Day 6" is replaced.
    title: isPlaceholderTitle(last.title) ? (saved?.title || GENERIC.title) : last.title,
    subtitle: last.subtitle || saved?.subtitle || '',
    description: saved?.description || GENERIC.description,
    included: (last.included || []).length ? last.included : [...(saved?.included || [])],
    extras: (saved?.extras || []).map((x) => ({ title: x.title, note: x.note })),
  };
  const out = days.slice();
  out[idx] = filled;
  return { ...quote, days: out };
}

/**
 * A day in the middle of the trip that nobody planned printed as a bare "Day 3" in every layout
 * but Classic, which already calls it a leisure day. Same wording everywhere now. A day the team
 * titled ("Gulmarg") keeps its title and is left as written.
 */
export function withLeisureDays(quote) {
  const days = Array.isArray(quote?.days) ? quote.days : [];
  // A day with a transfer or activity booked on it is not a free day, written up or not.
  const pkg = (quote?.packages || [])[quote?.selectedPackageIndex || 0] || {};
  const busy = new Set();
  for (const x of [...(pkg.transports || []), ...(pkg.activities || [])]) {
    for (const n of (Array.isArray(x.days) && x.days.length ? x.days : [x.day]).filter(Boolean)) busy.add(Number(n));
  }
  const unplanned = (d, i) => isPlaceholderTitle(d.title) && isEmpty(d) && !(d.included || []).length && !busy.has(Number(d.dayNumber) || i + 1);
  if (!days.some(unplanned)) return quote;
  return {
    ...quote,
    days: days.map((d, i) => (unplanned(d, i)
      ? { ...d, title: 'Leisure day', description: 'Free time to explore at your own pace.' }
      : d)),
  };
}
