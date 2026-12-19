import mongoose from 'mongoose';

// Shared rules for "money still to collect", so the dashboard tiles and the
// Incoming Payments page always agree:
//  • days are India days (the server may run on UTC)
//  • an instalment is open when it is not paid
//  • instalments of cancelled bookings / cancelled trips are left out

const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 86400000;

/** Midnight IST of today (+ offsetDays), as a UTC Date. */
export function istDayStart(offsetDays = 0, now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const midnight = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS;
  return new Date(midnight + offsetDays * DAY_MS);
}

/** Last millisecond of the IST day (today + offsetDays). */
export function istDayEnd(offsetDays = 0, now = new Date()) {
  return new Date(istDayStart(offsetDays + 1, now).getTime() - 1);
}

/**
 * Filter clause that drops unpaid instalments of cancelled bookings or
 * cancelled trips. Paid ones stay (the money was really received).
 * Returns {} when nothing is cancelled.
 */
export async function notCancelledClause() {
  const Booking = mongoose.model('Booking');
  const Query = mongoose.model('Query');
  const [bookings, queries] = await Promise.all([
    Booking.distinct('_id', { status: 'cancelled' }),
    Query.distinct('_id', { status: { $in: ['canceled', 'dropped', 'dead'] } }),
  ]);
  const or = [];
  if (bookings.length) or.push({ booking: { $in: bookings } });
  if (queries.length) or.push({ query: { $in: queries } });
  if (!or.length) return {};
  return { $nor: [{ paid: { $ne: true }, $or: or }] };
}

/** Joins filter parts with $and, skipping empty ones. */
export function allOf(...parts) {
  const list = parts.filter((p) => p && Object.keys(p).length);
  if (!list.length) return {};
  return list.length === 1 ? list[0] : { $and: list };
}
