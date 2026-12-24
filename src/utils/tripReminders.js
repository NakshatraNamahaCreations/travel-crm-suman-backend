import { Organization } from '../models/Organization.js';
import { Query } from '../models/Query.js';
import { Quote } from '../models/Quote.js';
import { Booking } from '../models/Booking.js';
import { runWithTenant } from '../tenant/context.js';
import { autoSendTemplate } from './autoWhatsapp.js';
import { whatsappEnabled } from './whatsapp.js';
import { istDayStart } from './paymentReminders.js';
import { logActivity } from '../controllers/activity.controller.js';
import { loadFullQuote } from '../controllers/quote.controller.js';

// Automatic WhatsApp messages to the guest around a converted trip, each sent once:
//
//   2 days before the start   "travel_documents"  — documents / voucher link
//   1 day before the start    "pre_departure"     — hotels, transfers, contact number
//   every morning of the trip "trip_day_plan"     — that day's plan from the itinerary (7–11 am)
//   1–3 days after the end    "post_trip_review"  — thank you + review link
//
// Rules:
//  • Only converted / on-trip / past trips whose booking is not cancelled.
//  • Messages go in the day in India: the day plan 7–11 am, the others 9 am – 8 pm. A message
//    whose day has passed is not sent late (a trip booked the day before gets no "2 days
//    before" message).
//  • Sent at most once; recorded on the trip (tripMessages) and in its activity notes.
//  • A company switches any of them off by deactivating that template on its WhatsApp
//    Templates page; TRIP_REMINDERS=false switches the whole job off.

const DAY = 86400000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const RUN_EVERY_MS = 15 * 60 * 1000;
const istHour = (now) => new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
const RETRY_LATER = new Set(['not_configured', 'not_linked', 'no_template', 'send_failed']);

async function send(query, key, context, mark) {
  const notes = [];
  const result = await autoSendTemplate(key, { query, context, onLog: async (t) => { notes.push(t); } });
  if (!result.sent && RETRY_LATER.has(result.reason)) return result; // tried again next run
  for (const t of notes) await logActivity(query._id, null, `trip reminder: ${t}`, 'note').catch(() => {});
  await Query.updateOne({ _id: query._id }, mark);
  return result;
}

/** One pass over one company. Must run inside its tenant context. */
export async function runTripRemindersForOrg({ now = new Date() } = {}) {
  const today = istDayStart(now);
  const hour = istHour(now);
  const counts = { sent: 0 };
  // Trips starting within 2 days, on the road, or ended in the last 3 days (longest trip 60 nights).
  const trips = await Query.find({
    status: { $in: ['converted', 'on_trip', 'past'] },
    startDate: { $gte: new Date(today.getTime() - 64 * DAY), $lte: new Date(today.getTime() + 3 * DAY) },
  }).populate('destinations', 'name').lean();

  for (const trip of trips) {
    try {
      const start = istDayStart(new Date(trip.startDate));
      const dayIdx = Math.round((today.getTime() - start.getTime()) / DAY); // 0 = first day
      const nights = trip.nights || 0;
      const sent = trip.tripMessages || {};
      const daytime = hour >= 9 && hour < 20;

      let job = null;
      if (dayIdx === -2 && daytime && !sent.documentsAt) job = { key: 'travel_documents', mark: { 'tripMessages.documentsAt': new Date() } };
      else if (dayIdx === -1 && daytime && !sent.preDepartureAt) job = { key: 'pre_departure', mark: { 'tripMessages.preDepartureAt': new Date() } };
      else if (dayIdx >= 0 && dayIdx <= nights && hour >= 7 && hour < 11 && !(sent.daysSent || []).includes(dayIdx + 1)) job = { key: 'trip_day_plan', dayNo: dayIdx + 1 };
      else if (dayIdx > nights && dayIdx <= nights + 3 && hour >= 10 && hour < 20 && !sent.reviewAt) job = { key: 'post_trip_review', mark: { 'tripMessages.reviewAt': new Date() } };
      if (!job) continue;

      const booking = await Booking.findOne({ query: trip._id }).sort('-createdAt').select('status bookingNumber totalAmount paidAmount quote').lean();
      if (booking?.status === 'cancelled') continue;
      const quoteId = booking?.quote || (await Quote.findOne({ query: trip._id, status: 'accepted' }).select('_id').lean())?._id;
      const quote = quoteId ? await loadFullQuote(quoteId).catch(() => null) : null;

      const context = { quote, booking };
      let mark = job.mark;
      if (job.key === 'trip_day_plan') {
        const day = (quote?.days || []).find((d) => d.dayNumber === job.dayNo);
        mark = { $addToSet: { 'tripMessages.daysSent': job.dayNo } };
        // Nothing planned for the day: record it so the trip is not checked again today.
        if (!day || !(String(day.title || '').trim() || String(day.description || '').trim())) {
          await Query.updateOne({ _id: trip._id }, mark);
          continue;
        }
        context.day = day;
      }
      const r = await send(trip, job.key, context, mark);
      if (r.sent) counts.sent += 1;
    } catch (e) {
      console.error(`[trip-reminders] trip ${trip.queryNumber}:`, e.message);
    }
  }
  return counts;
}

let running = false;

export async function runTripReminders({ now = new Date() } = {}) {
  if (running || !whatsappEnabled()) return null;
  const hour = istHour(now);
  if (hour < 7 || hour >= 20) return null;
  running = true;
  try {
    const orgs = await Organization.find({ isActive: true }).select('_id name subscription.modules').lean();
    for (const org of orgs) {
      const modules = org.subscription?.modules;
      if (Array.isArray(modules) && !modules.includes('whatsapp')) continue;
      try {
        const c = await runWithTenant(org._id, () => runTripRemindersForOrg({ now }));
        if (c.sent) console.log(`[trip-reminders] ${org.name}: ${c.sent} sent`);
      } catch (e) {
        console.error(`[trip-reminders] ${org.name}:`, e.message);
      }
    }
  } finally {
    running = false;
  }
  return true;
}

/** First pass four minutes after boot, then every fifteen minutes. */
export function startTripReminders() {
  if (process.env.TRIP_REMINDERS === 'false') return;
  setTimeout(() => runTripReminders().catch(() => {}), 4 * 60 * 1000).unref();
  setInterval(() => runTripReminders().catch(() => {}), RUN_EVERY_MS).unref();
}
