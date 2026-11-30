// GSTIN validation.
//
// A GSTIN is not free text: it is 15 characters with a fixed internal structure and a
// check digit computed from the first fourteen. Validating it here means a typo is caught
// at the moment it is typed rather than on a tax invoice a guest has already been sent —
// and an invoice carrying a wrong GSTIN is a filing problem, not a cosmetic one.
//
//   27  AAPFU0939F  1  Z  V
//   │   │           │  │  └─ check digit, derived from the other fourteen
//   │   │           │  └──── always 'Z' for a normal registration
//   │   │           └─────── registration count for that PAN in that state (1-9, A-Z)
//   │   └─────────────────── the holder's PAN
//   └─────────────────────── state code
//
// The client has its own copy of this logic (client/src/lib/gstin.js) so the form can
// object before a round trip. This copy is the authoritative one — the API must not trust
// a value merely because the browser accepted it.

const CODES = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// Letters and digits only, upper-cased: people paste GSTINs with spaces and hyphens in them.
export const normalizeGstin = (raw) => String(raw ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');

const SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

// 01-38 are the states and union territories; 97 is "other territory" and 99 is the
// centre's own jurisdiction (UN bodies, embassies).
const validState = (code) => {
  const n = Number(code);
  return (n >= 1 && n <= 38) || n === 97 || n === 99;
};

/** The fifteenth character, derived from the first fourteen. */
export function gstinCheckDigit(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const value = CODES.indexOf(first14[i]);
    if (value < 0) return null;
    // Alternating weights 1, 2 — the same scheme as a Luhn check, in base 36.
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CODES[(36 - (sum % 36)) % 36];
}

/**
 * Checks one GSTIN.
 * @param raw     the value as typed
 * @param label   how the message names the field — "GSTIN" on the profile, "Address 2 GSTIN"
 *                on one of the billing rows, so the agent knows which box to fix
 * @returns {{ ok: true, value: string } | { ok: false, error: string }}
 *          `value` is the normalized form the caller should store.
 */
export function checkGstin(raw, { label = 'GSTIN' } = {}) {
  const value = normalizeGstin(raw);
  if (!value) return { ok: false, error: `${label} is required` };
  if (value.length !== 15) {
    return { ok: false, error: `${label} must be 15 characters — this one has ${value.length}` };
  }
  if (!validState(value.slice(0, 2))) {
    return { ok: false, error: `${label}: "${value.slice(0, 2)}" is not a valid state code — a GSTIN starts with 01-38, 97 or 99` };
  }
  if (!SHAPE.test(value)) {
    return { ok: false, error: `That is not a valid ${label} — it should look like 27AAPFU0939F1ZV` };
  }
  if (value[14] !== gstinCheckDigit(value.slice(0, 14))) {
    return { ok: false, error: `That ${label}’s check digit does not match — please re-check the number` };
  }
  return { ok: true, value };
}

export const isValidGstin = (raw) => checkGstin(raw).ok;
