// Server-side resolution of WhatsApp template placeholder sources.
//
// The agent-driven send resolves these on the client (client/src/lib/templateSources.js),
// where a trip's query / quote / booking / instalment context is already assembled. An
// automatic send has no browser, so the subset of sources that need nothing beyond the
// query itself and the organization profile is resolved here.
//
// Only link-free sources are covered: a public document link is minted when an agent opens
// the send modal, so any template carrying `needs` still belongs to the manual path.

import { OrgProfile } from '../models/OrgProfile.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'd MMM, yyyy', matching the client's date-fns format so both paths read alike. */
const dt = (d) => {
  if (!d) return '';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getDate()} ${MONTHS[date.getMonth()]}, ${date.getFullYear()}`;
};

const guestName = (q) =>
  [q?.guest?.salutation, q?.guest?.name].filter(Boolean).join(' ') || 'Guest';

/** Indian digit grouping, as every amount in these messages is written. */
const inr = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });

const pkgOf = (quote) => quote?.packages?.[quote?.selectedPackageIndex || 0] || quote?.packages?.[0];

const packageValue = (quote) => quote?.pricing?.total || pkgOf(quote)?.sellingPrice || 0;

const hotelSummary = (quote) => {
  const names = [...new Set((pkgOf(quote)?.hotels || [])
    .filter((h) => !h.isAlternative)
    .map((h) => h.hotelName)
    .filter(Boolean))];
  return names.join(', ') || 'As per itinerary';
};

const transferSummary = (quote) => {
  const names = [...new Set((pkgOf(quote)?.activities || [])
    .filter((a) => /ferry|cruise|speed ?boat|seaplane|dhoni|transfer/i.test(`${a.name} ${a.ticketType}`))
    .map((a) => String(a.ticketType || a.name).split(':')[0].trim())
    .filter(Boolean))];
  return names.join(', ') || 'As per itinerary';
};

const travellers = (q) => {
  const a = q?.pax?.adults || 0;
  const c = q?.pax?.children?.length || 0;
  return `${a} Adult${a === 1 ? '' : 's'}${c ? `, ${c} Child${c === 1 ? '' : 'ren'}` : ''}`;
};

// `destinations` is a ref array: resolved only when the caller populated it, so an
// unpopulated query degrades to the same wording the client uses for a missing one.
const destination = (q) =>
  (q?.destinations || []).map((d) => d?.name).filter(Boolean).join(', ') || 'your holiday';

const travelDates = (q) => {
  if (!q?.startDate) return 'To be confirmed';
  const end = new Date(q.startDate);
  end.setDate(end.getDate() + (q.nights || 0));
  return `${dt(q.startDate)} – ${dt(end)}`;
};

const duration = (q) => {
  const n = q?.nights || 0;
  return `${n} Night${n === 1 ? '' : 's'} / ${n + 1} Day${n === 1 ? '' : 's'}`;
};

/** The guest's primary phone as Gallabox wants it: country code then number, digits only. */
export const guestPhone = (q) => {
  const phones = q?.guest?.phones || [];
  const primary = phones.find((p) => p.isPrimary) || phones[0];
  if (!primary) return '';
  return `${primary.countryCode || '91'}${primary.number || ''}`.replace(/\D/g, '');
};

// Keyed by the same source names the client's TEMPLATE_SOURCES uses, so a template written
// in the editor resolves identically whichever path sends it.
const RESOLVERS = {
  manual: () => '',
  guest_name: ({ query }) => guestName(query),
  guest_first_name: ({ query }) => String(query?.guest?.name || 'Guest').split(/\s+/)[0],
  guest_phone: ({ query }) => guestPhone(query),
  guest_email: ({ query }) => query?.guest?.email || '',
  traveller_count: ({ query }) => travellers(query),
  trip_no: ({ query }) => (query?.queryNumber == null ? '' : String(query.queryNumber).padStart(4, '0')),
  destination: ({ query }) => destination(query),
  travel_dates: ({ query }) => travelDates(query),
  start_date: ({ query }) => dt(query?.startDate),
  end_date: ({ query }) => {
    if (!query?.startDate) return '';
    const end = new Date(query.startDate);
    end.setDate(end.getDate() + (query.nights || 0));
    return dt(end);
  },
  duration: ({ query }) => duration(query),
  company_name: ({ org }) => org?.officialName || org?.brandName || '',
  // The company's name, never its invoice prefix code ("TRIP-27").
  company_short: ({ org }) => org?.brandName || org?.officialName || '',
  company_phone: ({ org }) => org?.supportPhones?.[0] || org?.phone || '',
  company_website: ({ org }) => org?.website || '',

  // --- quote / booking / money -------------------------------------------------
  // Mirrors client/src/lib/templateSources.js so the same template reads the same whether an
  // agent sent it from the trip screen or a flow sent it by itself.
  package_name: ({ quote }) => pkgOf(quote)?.name || 'Holiday Package',
  package_value: ({ quote }) => inr(packageValue(quote)),
  hotel_summary: ({ quote }) => hotelSummary(quote),
  transfer_summary: ({ quote }) => transferSummary(quote),

  booking_no: ({ booking }) => String(booking?.bookingNumber || ''),
  booking_total: ({ booking, quote }) => inr(booking?.totalAmount ?? packageValue(quote)),

  amount_due: ({ installment, quote }) => inr(installment?.amount ?? packageValue(quote)),
  amount_paid: ({ installment }) => inr(installment?.paidAmount ?? installment?.amount),
  balance_due: ({ installment, booking }) => {
    if (installment) return inr((installment.amount || 0) - (installment.paidAmount || 0) || installment.amount);
    return inr(Math.max(0, (booking?.totalAmount || 0) - (booking?.paidAmount || 0)));
  },
  payment_date: ({ installment }) => dt(installment?.paidOn),
  due_date: ({ installment }) => dt(installment?.dueDate),
  receipt_number: ({ installment }) => String(installment?.installmentNumber || ''),
  invoice_number: ({ invoice }) => String(invoice?.invoiceNumber || ''),
  invoice_date: ({ invoice }) => dt(invoice?.invoiceDate),
  invoice_amount: ({ invoice }) => inr(invoice?.amount),

  // --- customer-facing links ---------------------------------------------------
  // Minted by the caller (see mintLinks in autoWhatsapp.js) rather than resolved here, because
  // creating one writes a share token to the document.
  quotation_link: ({ links }) => links?.quotation_link || links?.quotation || '',
  booking_link: ({ links }) => links?.booking_link || links?.booking || '',
  receipt_link: ({ links }) => links?.receipt_link || links?.receipt || '',
  invoice_link: ({ links }) => links?.invoice_link || links?.invoice || '',
  document_link: ({ links }) => links?.document_link || links?.documents || '',
  payment_link: ({ links }) => links?.payment_link || links?.payment || '',
  // How to pay, without needing a gateway link: a payment link when the caller minted one,
  // else the company's first bank account from its Org Profile, else its phone number.
  payment_details: ({ links, org }) => {
    if (links?.payment_link) return links.payment_link;
    const bank = (org?.bankAccounts || []).find((b) => b?.accNo);
    if (bank) {
      return [
        bank.holder && `A/C Name: ${bank.holder}`,
        bank.bank && `Bank: ${bank.bank}${bank.branch ? `, ${bank.branch}` : ''}`,
        `A/C No: ${bank.accNo}`,
        bank.ifsc && `IFSC: ${bank.ifsc}`,
      ].filter(Boolean).join('\n');
    }
    const phone = org?.supportPhones?.[0] || org?.phone;
    return phone ? `Please call us on ${phone} for payment details.` : '';
  },
  review_link: ({ links, org }) => links?.review_link || links?.review || org?.website || '',

  // --- one day of the trip (the morning "today's plan" message) -----------------------
  day_number: ({ day }) => (day?.dayNumber ? String(day.dayNumber) : ''),
  day_title: ({ day }) => String(day?.title || '').trim() || (day?.dayNumber ? `Day ${day.dayNumber}` : ''),
  day_plan: ({ day }) => String(day?.description || '').trim().slice(0, 900),
};

/** The sources this module can fill — anything outside it belongs to the agent-driven send. */
export const serverResolvableSources = () => Object.keys(RESOLVERS);

/**
 * Fill a stored template's `variables` from the query, as Gallabox `bodyValues`.
 *
 * Returns the values alongside the names it could not resolve, so a caller can refuse to
 * send a half-filled first-contact message rather than deliver one with blanks in it.
 */
export function buildBodyValues(template, { query, org, quote, booking, installment, invoice, links, day } = {}) {
  const ctx = { query, org, quote, booking, installment, invoice, links, day };
  const bodyValues = {};
  const unresolved = [];
  for (const variable of template?.variables || []) {
    const resolve = RESOLVERS[variable.source];
    const value = resolve ? String(resolve(ctx) ?? '') : '';
    if (value) {
      bodyValues[variable.name] = value;
    } else if (variable.fallback) {
      bodyValues[variable.name] = variable.fallback;
    } else {
      unresolved.push(variable.name);
    }
  }
  return { bodyValues, unresolved };
}

/** The organization's profile, or null when it has none yet (tenant-scoped by the plugin). */
export const loadOrgProfile = () => OrgProfile.findOne().lean();
