// Matching a quote day to a saved day from Settings › Destinations by the route picked for it.
//
// A day whose transport is "srinagar to gulmarg" should get the saved "Srinagar to Gulmarg"
// (or "Srinagar to Gulmarg - Day Trip", or "Srinagar - Gulmarg - Srinagar") text, whatever
// position that saved day has in its destination's plan, and even when the trip has no
// destination chosen. The same rules run in the panel (src/lib/dayMatch.js); keep them in step.

// Words that say how or when, not where.
const FILLER = new Set([
  'to', 'and', 'via', 'the', 'of', 'in', 'at', 'from', 'by', 'with', 'for', 'a', 'an',
  'day', 'trip', 'tour', 'excursion', 'visit', 'arrival', 'arrive', 'arriving', 'departure', 'depart',
  'pickup', 'pick', 'up', 'drop', 'transfer', 'transfers', 'local', 'sightseeing', 'overnight', 'stay',
  'return', 'back', 'full', 'half', 'night', 'nights', 'airport', 'railway', 'station', 'hotel',
]);

/** "Srinagar to Gulmarg - Day Trip" → ['srinagar', 'gulmarg']. */
export function placeSeq(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w));
}

const starts = (long, short) => short.every((w, i) => long[i] === w);

/**
 * How well a saved day title fits a route: 3 same places in the same order, 2 one is the other
 * plus a return leg or extra stop (needs two places to agree), 0 no match.
 */
export function routeScore(route, title) {
  const a = placeSeq(route);
  const b = placeSeq(title);
  if (!a.length || !b.length) return 0;
  if (a.length === b.length && starts(a, b)) return 3;
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  if (short.length >= 2 && starts(long, short)) return 2;
  return 0;
}

const DEPARTURE = /\b(depart\w*|drop|fly back|tour ends|return home|onward journey)\b/i;
const ARRIVAL = /\b(arriv\w*|welcome)\b/i;

/** "Departure from Srinagar" belongs on the last day only, "Arrival in Srinagar" the first only. */
export function fitsDay(title, { first = false, last = false } = {}) {
  if (!last && DEPARTURE.test(title || '')) return false;
  if (!first && ARRIVAL.test(title || '')) return false;
  return true;
}

/**
 * The best saved day for these routes (a day's transport locations and activity names), or
 * null. `library` is [{ key, title, ... }] with the trip's own destinations first, so on a tie
 * they win. `used` holds keys already given to an earlier day; they are passed over when
 * another equally good day exists.
 */
export function bestSavedDay(routes, library, used = new Set(), { first = false, last = false } = {}) {
  let best = null;
  let bestScore = 0;
  for (const route of routes) {
    for (const t of library) {
      if (!fitsDay(t.title, { first, last })) continue;
      let s = routeScore(route, t.title);
      // "srinagar pickup" on day 1 is the saved "Arrival in Srinagar and Mughal Gardens"; on the
      // last day it is "Departure from Srinagar": same first place is enough there.
      if (!s && (first || last) && (ARRIVAL.test(t.title || '') || DEPARTURE.test(t.title || ''))) {
        const r = placeSeq(route);
        const ti = placeSeq(t.title);
        if (r.length && r[0] === ti[0]) s = 2;
      }
      s -= used.has(t.key) ? 0.5 : 0;
      if (s > bestScore) { best = t; bestScore = s; }
    }
  }
  return bestScore >= 2 ? best : null;
}
