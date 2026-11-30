// Address lookup, so a hotel's city, state, country and pin code come from Google rather than
// from whatever each agent types. Typed by hand they drift — "Mumbai", "mumbai", "Bombay" —
// and the filters and vouchers that match on them quietly stop matching.
//
// Google is called from here rather than from the browser. The key would otherwise ship in the
// JS bundle for anyone to lift and spend; held here it can be locked to this server's IP.

import { asyncHandler } from '../utils/asyncHandler.js';
import { ok } from '../utils/apiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';

const AUTOCOMPLETE = 'https://maps.googleapis.com/maps/api/place/autocomplete/json';
const DETAILS = 'https://maps.googleapis.com/maps/api/place/details/json';

export const placesEnabled = () => !!env.google?.mapsApiKey;

/** Google answers 200 with a status field; anything but OK or ZERO_RESULTS is a real failure. */
async function callGoogle(url, params) {
  const qs = new URLSearchParams({ ...params, key: env.google.mapsApiKey });
  const res = await fetch(`${url}?${qs}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw ApiError.badGateway(`Address lookup failed (${res.status})`);
  const body = await res.json();
  if (body.status === 'OK' || body.status === 'ZERO_RESULTS') return body;
  // The operator needs to know it is their Google project that is refusing, not the CRM.
  throw ApiError.badGateway(`Address lookup failed: ${body.error_message || body.status}`);
}

/** The first component carrying one of these types, long name. */
const comp = (components, ...types) => {
  for (const t of types) {
    const hit = (components || []).find((c) => (c.types || []).includes(t));
    if (hit) return hit.long_name;
  }
  return '';
};

// GET /api/places/search?q=taj+mumbai
// Suggestions as the agent types. Shaped { _id, name } so the existing searchable dropdown
// consumes it unchanged.
export const searchPlaces = asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim();
  // Google charges per request and answers nothing useful for one or two letters.
  if (!placesEnabled() || q.length < 3) return ok(res, []);

  const body = await callGoogle(AUTOCOMPLETE, {
    input: q,
    // Hotels, landmarks and addresses — not bare administrative regions, which cannot be
    // turned into a street address.
    types: 'geocode|establishment',
    ...(req.query.country ? { components: `country:${req.query.country}` } : {}),
  });

  return ok(res, (body.predictions || []).slice(0, 8).map((p) => ({
    _id: p.place_id,
    name: p.description,
    main: p.structured_formatting?.main_text || p.description,
    secondary: p.structured_formatting?.secondary_text || '',
  })));
});

// GET /api/places/:placeId — the parts of the address the form needs.
export const getPlace = asyncHandler(async (req, res) => {
  if (!placesEnabled()) throw ApiError.badRequest('Address lookup is not configured');

  const body = await callGoogle(DETAILS, {
    place_id: req.params.placeId,
    fields: 'name,formatted_address,address_component,geometry',
  });
  const r = body.result;
  if (!r) throw ApiError.notFound('That place could not be found');

  const c = r.address_components || [];
  return ok(res, {
    name: r.name || '',
    formattedAddress: r.formatted_address || '',
    // locality is the city proper; the administrative levels are the fallback for places that
    // sit outside a named town, which is common for resorts.
    city: comp(c, 'locality', 'postal_town', 'administrative_area_level_3', 'administrative_area_level_2'),
    state: comp(c, 'administrative_area_level_1'),
    country: comp(c, 'country'),
    pin: comp(c, 'postal_code'),
    // Street number and route are separate components; joined they read as a street address.
    street: [comp(c, 'street_number'), comp(c, 'route')].filter(Boolean).join(' '),
    locality: comp(c, 'sublocality_level_1', 'sublocality', 'neighborhood'),
    lat: r.geometry?.location?.lat ?? null,
    lng: r.geometry?.location?.lng ?? null,
  });
});
