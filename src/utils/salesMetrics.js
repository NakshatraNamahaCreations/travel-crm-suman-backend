import mongoose from 'mongoose';
import { Quote } from '../models/Quote.js';
import { Booking } from '../models/Booking.js';
import { ServiceBooking } from '../models/ServiceBooking.js';

/*
 * One definition of a trip's profit, shared by the Sales Report, Dashboard, Lead Sources,
 * Trip Check-in/out report and the trip's own Accounting > Profit Report (the panel mirrors
 * the same sum in ProfitSection):
 *
 *   profit = package price (converted quote total)
 *          − booking costs (every service booking line not dropped: hotels, cab, activities, extras)
 *          − estimated tax (the quote's tax)
 *
 * Lines still pending count at their price, so an unfinished trip shows an estimate, not a
 * profit inflated by the bookings nobody has made yet. A trip with no service booking lines
 * yet falls back to the cost sheet on its quote (or booking).
 */

/*
 * One definition of conversion: trips that became sales (converted, on trip or past) ÷ leads
 * created in the same period, with the same filters. Sales Report, Dashboard and Lead Sources
 * all count it this way.
 */
export const WON = ['converted', 'on_trip', 'past'];
export const conversionPct = (won, leads) => (leads ? Math.round((won / leads) * 100) : 0);

const sum = (items, key = 'amount') => (items || []).reduce((s, it) => s + (Number(it[key]) || 0), 0);

/** The figures for one trip from plain numbers. */
export function profitFigures({ pkg = 0, tax = 0, costs = 0 }) {
  const p = Math.round(Number(pkg) || 0);
  const t = Math.round(Number(tax) || 0);
  const c = Math.round(Number(costs) || 0);
  const profit = p - c - t;
  return { pkg: p, tax: t, bookings: c, profit, profitPct: p ? Math.round((profit / p) * 1000) / 10 : 0 };
}

/**
 * Profit figures for many trips at once.
 * @param {Array} queryIds trip (query) ids
 * @returns {Promise<Map<string, {pkg,tax,bookings,profit,profitPct}>>} keyed by trip id
 */
export async function tripProfits(queryIds) {
  const ids = [...new Set((queryIds || []).map(String))]
    .filter((s) => mongoose.isValidObjectId(s))
    .map((s) => new mongoose.Types.ObjectId(s));
  const out = new Map();
  if (!ids.length) return out;

  const [accepted, lines, bookings] = await Promise.all([
    Quote.find({ query: { $in: ids }, status: 'accepted' }).select('query pricing costItems updatedAt').sort('-updatedAt').lean(),
    ServiceBooking.find({ query: { $in: ids }, status: { $ne: 'cancelled' } }).select('query price').lean(),
    Booking.find({ query: { $in: ids } }).select('query quote totalAmount costItems').sort('-createdAt').lean(),
  ]);

  const quoteByTrip = new Map();
  for (const q of accepted) if (!quoteByTrip.has(String(q.query))) quoteByTrip.set(String(q.query), q);
  const bookingByTrip = new Map();
  for (const b of bookings) if (!bookingByTrip.has(String(b.query))) bookingByTrip.set(String(b.query), b);

  // A trip whose quote is no longer marked accepted still has the one its booking was made from.
  const missing = [...bookingByTrip.values()].filter((b) => !quoteByTrip.has(String(b.query)) && b.quote).map((b) => b.quote);
  if (missing.length) {
    const extra = await Quote.find({ _id: { $in: missing } }).select('query pricing costItems').lean();
    for (const q of extra) quoteByTrip.set(String(q.query), q);
  }

  const lineCost = new Map();
  const hasLines = new Set();
  for (const l of lines) {
    const k = String(l.query);
    hasLines.add(k);
    lineCost.set(k, (lineCost.get(k) || 0) + (Number(l.price) || 0));
  }

  for (const id of ids) {
    const k = String(id);
    const quote = quoteByTrip.get(k);
    const booking = bookingByTrip.get(k);
    const pkg = quote?.pricing?.total ?? booking?.totalAmount ?? 0;
    const tax = quote?.pricing?.tax || 0;
    const costs = hasLines.has(k) ? lineCost.get(k) : sum(quote?.costItems?.length ? quote.costItems : booking?.costItems);
    out.set(k, profitFigures({ pkg, tax, costs }));
  }
  return out;
}

/** Sum of profit over many trips. */
export async function totalProfit(queryIds) {
  const m = await tripProfits(queryIds);
  let total = 0;
  for (const v of m.values()) total += v.profit;
  return total;
}
