// File names for the documents the CRM produces, led by the trip's reference ID (e.g. GA002),
// so every download, email attachment and WhatsApp file of one trip sorts and reads together:
//   GA002-Quotation.pdf · GA002-Voucher.pdf · GA002-GST-Invoice-INV-0007.pdf
// Trips without a reference ID fall back to their trip number (TRIP-0002).

const safe = (s) => String(s).replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

/** The trip's reference for file names: its reference ID, else TRIP-<number>. */
export function tripRef(query) {
  if (query?.referenceId) return safe(query.referenceId);
  if (query?.queryNumber != null) return `TRIP-${String(query.queryNumber).padStart(4, '0')}`;
  return '';
}

/** `<ref>-<kind>[-<extra>].pdf`, e.g. docFileName(trip, 'Quotation') → "GA002-Quotation.pdf". */
export function docFileName(query, kind, extra, ext = 'pdf') {
  const name = [tripRef(query), kind, extra].filter((p) => p != null && p !== '').map(safe).filter(Boolean).join('-');
  return `${name || 'Document'}.${ext}`;
}
