import { Booking } from '../models/Booking.js';
import { ServiceBooking } from '../models/ServiceBooking.js';
import { Hotel } from '../models/Hotel.js';
import { Query } from '../models/Query.js';

/**
 * Joins address parts, skipping blanks and repeats, so a hotel saved as
 * ", Bari Brahmana, Jammu" prints "Bari Brahmana, Jammu".
 */
export function cleanAddress(...parts) {
  const seen = new Set();
  const out = [];
  for (const p of parts) {
    for (const bit of String(p ?? '').split(/[,\n]/)) {
      const s = bit.trim();
      if (!s || seen.has(s.toLowerCase())) continue;
      seen.add(s.toLowerCase());
      out.push(s);
    }
  }
  return out.join(', ');
}

/** Full printable address of a hotel master record. */
export function hotelAddressOf(hotel) {
  if (!hotel) return '';
  const l = hotel.location || {};
  return cleanAddress(hotel.address || l.street, l.locality, l.city, l.state, l.pin);
}

/** First phone of a hotel master record, e.g. "+91 078896 68236". */
export function hotelPhoneOf(hotel) {
  const p = (hotel?.phones || []).find((x) => x?.number);
  if (p) return `+${p.countryCode || '91'} ${p.number}`;
  return (hotel?.contacts || []).find((c) => c?.phone)?.phone || '';
}

/**
 * Everything a trip / hotels voucher needs beyond the quote itself: the booking's
 * driver and balance, each hotel stay's confirmation no., address and phone, and
 * the trip's arrival / departure details.
 */
export async function voucherExtrasFor(quote) {
  const queryId = quote?.query?._id || quote?.query;
  const [booking, stays, trip] = await Promise.all([
    Booking.findOne({ quote: quote._id }).select('driver totalAmount paidAmount currency').lean(),
    queryId ? ServiceBooking.find({ query: queryId, kind: 'hotel' }).select('hotelRef name checkIn confirmationNumber').lean() : [],
    queryId ? Query.findById(queryId).select('arrival departure').lean() : null,
  ]);
  const hotelIds = [...new Set([
    ...stays.map((s) => s.hotelRef).filter(Boolean),
    ...((quote.packages || []).flatMap((p) => p.hotels || []).map((h) => h.hotel?._id || h.hotel).filter(Boolean)),
  ].map(String))];
  const hotels = hotelIds.length ? await Hotel.find({ _id: { $in: hotelIds } }).select('name address location phones contacts').lean() : [];
  const byId = new Map(hotels.map((h) => [String(h._id), h]));
  const hotelDetails = [
    ...stays.map((s) => {
      const h = byId.get(String(s.hotelRef)) || null;
      return { hotelId: s.hotelRef ? String(s.hotelRef) : '', name: s.name || h?.name || '', checkIn: s.checkIn, confirmationNumber: s.confirmationNumber || '', address: hotelAddressOf(h), phone: hotelPhoneOf(h) };
    }),
    // Master records with no stay row yet still give the address and phone.
    ...hotels.map((h) => ({ hotelId: String(h._id), name: h.name || '', checkIn: null, confirmationNumber: '', address: hotelAddressOf(h), phone: hotelPhoneOf(h) })),
  ];
  const balance = booking
    ? { total: booking.totalAmount || 0, paid: booking.paidAmount || 0, due: Math.max(0, Math.round(((booking.totalAmount || 0) - (booking.paidAmount || 0)) * 100) / 100) }
    : null;
  return { driver: booking?.driver || null, balance, hotelDetails, arrival: trip?.arrival || null, departure: trip?.departure || null };
}
