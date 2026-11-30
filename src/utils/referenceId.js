// The agency's own running reference for a trip — "ER001", "ER002", …
//
// It used to be a free-text box the agent filled in by hand, so in practice it was either left
// empty or filled with whatever someone typed that day, and two trips could easily carry the
// same reference. It is now issued by the company: a short code for the agency, then a number
// that counts up per tenant.
//
// An agent who types their own reference keeps it. The point is to stop the box being empty,
// not to take the field away from someone who has their own numbering to match.

import { Counter } from '../models/Counter.js';
import { OrgProfile } from '../models/OrgProfile.js';

/** Digits in the running part: ER001 … ER999, then ER1000 rather than wrapping back to 001. */
const PAD = 3;

/**
 * The letters a tenant's references start with.
 *
 * The Brand Prefix Code from Settings wins — the field is labelled "used in document numbers"
 * and this is one of them, so an agency that set "ATC" gets ATC001. Without one, the first two
 * letters of the brand name stand in, which is what an agency reads as its own initials
 * (Ershad Travels → ER, Suman Holidays → SU).
 */
export function referencePrefix(org) {
  const coded = String(org?.brandPrefixCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (coded) return coded.slice(0, 5);

  const name = String(org?.brandName || org?.officialName || '').replace(/[^A-Za-z]/g, '');
  // Nothing to go on — a brand-new tenant that has not named itself yet. "RF" keeps the
  // reference readable and still unique, and it changes to the real letters once they fill
  // the profile in; references already issued keep the form they were issued under.
  return (name.slice(0, 2) || 'RF').toUpperCase();
}

/** The reference a sequence number spells for this tenant. */
const format = (prefix, seq) => `${prefix}${String(seq).padStart(PAD, '0')}`;

/** Matches a reference this tenant's own series would have issued, so its number can be read
 *  back off one an agent typed. */
const seriesNumber = (prefix, value) => {
  const m = new RegExp(`^${prefix}(\\d+)$`).exec(String(value || '').trim().toUpperCase());
  return m ? Number(m[1]) : null;
};

/**
 * What the next reference WOULD be, without taking it.
 *
 * The New Query form fills the box with this so the agent sees their reference before saving
 * rather than an empty field. It must not consume a number: a form someone opens and abandons
 * would otherwise punch a hole in the series.
 */
export async function peekReferenceId(orgId, org = null) {
  if (!orgId) return '';
  const profile = org || (await OrgProfile.findOne({ organization: orgId })
    .select('brandPrefixCode brandName officialName')
    .lean());
  const prefix = referencePrefix(profile);

  const counter = await Counter.findById(`${orgId}:reference`).lean();
  const { Query } = await import('../models/Query.js');
  let seq = Math.max(Number(counter?.seq) || 0, 0) + 1;
  // Step over anything already carrying that reference — an agent may have typed it by hand,
  // and two trips sharing a reference is the thing this is meant to prevent.
  for (let guard = 0; guard < 50; guard += 1) {
    // eslint-disable-next-line no-await-in-loop
    const taken = await Query.exists({ organization: orgId, referenceId: format(prefix, seq) })
      .setOptions({ skipTenant: true });
    if (!taken) return format(prefix, seq);
    seq += 1;
  }
  return '';
}

/**
 * Keep the sequence ahead of a reference that arrived on the request.
 *
 * The form sends back the number it was shown, so without this the counter would still read
 * zero and the next agent would be offered the same one.
 */
export async function reserveReferenceId(orgId, value, org = null) {
  if (!orgId || !value) return;
  const profile = org || (await OrgProfile.findOne({ organization: orgId })
    .select('brandPrefixCode brandName officialName')
    .lean());
  const seq = seriesNumber(referencePrefix(profile), value);
  // A reference of the agency's own shape advances the series; anything else is their own
  // numbering and has nothing to do with it.
  if (seq !== null) await Counter.syncFloor(orgId, 'reference', seq);
}

/**
 * The next reference for this tenant.
 *
 * @param orgId   the tenant
 * @param org     its profile, when the caller already has it (saves a lookup)
 * @returns e.g. 'ER007' — or '' if the organization is unknown, so the caller leaves the
 *          field blank rather than inventing a reference under no company.
 */
export async function nextReferenceId(orgId, org = null) {
  if (!orgId) return '';
  const profile = org || (await OrgProfile.findOne({ organization: orgId })
    .select('brandPrefixCode brandName officialName')
    .lean());
  const prefix = referencePrefix(profile);

  // The counter alone cannot guarantee the result is free: an agent may have typed "ER004" by
  // hand last week, and the sequence knows nothing about that. So take a number, and if a trip
  // is already carrying it, take the next one. A handful of attempts is plenty — each one
  // advances the sequence, so this cannot spin.
  const { Query } = await import('../models/Query.js');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const seq = await Counter.nextFor(orgId, 'reference', 1);
    const candidate = format(prefix, seq);
    // eslint-disable-next-line no-await-in-loop
    const taken = await Query.exists({ organization: orgId, referenceId: candidate }).setOptions({ skipTenant: true });
    if (!taken) return candidate;
  }
  return '';
}
