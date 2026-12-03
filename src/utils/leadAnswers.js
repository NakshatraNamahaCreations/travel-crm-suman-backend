// Maps the question/answer pairs a lead form returns onto the CRM's lead fields.
//
// Google Ads and Meta both return a flat list of answers keyed by a field id (FULL_NAME,
// phone_number…) for standard questions and by the question text for custom ones. Standard
// ids map exactly; custom questions are matched on keywords so a travel form asking "Where
// do you want to go?" or "How many travellers?" lands in the right field. Anything unmatched
// is kept as an extra line in the trip's comments rather than dropped.

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const EXACT = {
  full_name: 'name', name: 'name',
  first_name: 'firstName', last_name: 'lastName',
  email: 'email', work_email: 'email',
  phone_number: 'phone', phone: 'phone', mobile: 'phone', work_phone: 'phone',
  city: 'city',
};

const KEYWORDS = [
  [/destination|where.*(go|travel|visit)|place|location to visit|holiday spot/, 'destination'],
  [/travel date|start date|when.*(travel|plan)|date of travel|departure|check in/, 'startDate'],
  [/night|duration|how many days|no of days|days/, 'nights'],
  [/adult|traveller|traveler|people|pax|persons|members|guests/, 'adults'],
  [/child|kid/, 'children'],
  [/message|comment|requirement|note|query|anything else/, 'message'],
  [/city|from where|your location/, 'city'],
];

/**
 * @param {{ key: string, label?: string, value: string }[]} pairs
 * @returns {object} lead fields + `extra` (label → value of everything unmatched)
 */
export function mapAnswers(pairs) {
  const out = { extra: {} };
  for (const { key, label, value } of pairs) {
    const v = String(value ?? '').trim();
    if (!v) continue;
    const k = norm(key).replace(/ /g, '_');
    let field = EXACT[k];
    if (!field) {
      const text = norm(label || key);
      const hit = KEYWORDS.find(([rx]) => rx.test(text));
      field = hit?.[1];
    }
    if (field && !out[field]) {
      out[field] = v;
      // Keep the original answer visible too when it was free text we had to interpret.
      if (['startDate', 'nights', 'adults', 'children'].includes(field)) out.extra[label || key] = v;
    } else {
      out.extra[label || key] = v;
    }
  }
  if (!out.name && (out.firstName || out.lastName)) out.name = [out.firstName, out.lastName].filter(Boolean).join(' ');
  delete out.firstName;
  delete out.lastName;
  // Free-text numbers ("2 adults", "5N/6D") → the first number in them.
  for (const f of ['nights', 'adults', 'children']) {
    if (out[f] !== undefined) {
      const n = parseInt(String(out[f]).match(/\d+/)?.[0], 10);
      out[f] = Number.isFinite(n) ? n : undefined;
    }
  }
  return out;
}
