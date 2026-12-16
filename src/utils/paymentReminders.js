import { Organization } from '../models/Organization.js';
import { Installment } from '../models/Installment.js';
import { Query } from '../models/Query.js';
import { Booking } from '../models/Booking.js';
import { runWithTenant } from '../tenant/context.js';
import { autoSendTemplate } from './autoWhatsapp.js';
import { whatsappEnabled } from './whatsapp.js';
import { logActivity } from '../controllers/activity.controller.js';

// Automatic WhatsApp payment reminders for incoming instalments.
//
//  • "payment_due"     — on the due date (or PAYMENT_REMINDER_DAYS_BEFORE days earlier)
//  • "payment_overdue" — once, the day after the due date, if still unpaid
//
// Rules:
//  • Each reminder goes at most once per due date. Moving the due date re-arms it.
//  • Only during the day in India (9 am – 8 pm IST), so nobody is messaged at night.
//  • Old data is left alone: overdue reminders only for instalments that fell due in the last
//    OVERDUE_WINDOW_DAYS days, so switching this on never messages every guest who ever owed
//    money.
//  • Skipped for paid / fully-settled instalments, cancelled bookings and cancelled or dropped
//    trips, and for companies without the WhatsApp module.
//  • A company switches either reminder off by deactivating that template on its WhatsApp
//    Templates page; PAYMENT_REMINDERS=false switches the whole job off.

const DAY = 86400000;
const IST_OFFSET_MS = 330 * 60 * 1000;
const RUN_EVERY_MS = 30 * 60 * 1000;
const OVERDUE_WINDOW_DAYS = 7;
const FIRST_HOUR_IST = 9;
const LAST_HOUR_IST = 20;

const daysBefore = () => Math.min(14, Math.max(0, Number(process.env.PAYMENT_REMINDER_DAYS_BEFORE ?? 0) || 0));

/** Midnight IST of the day containing `now`, as a UTC Date. */
export function istDayStart(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS);
}
const istHour = (now = new Date()) => new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();

// Outcomes that should be retried on a later run instead of being recorded as done: WhatsApp
// not set up / not linked yet, or the template switched off (in which case it never sends).
// A failed send (gateway down, phone offline) is also retried rather than written off.
const RETRY_LATER = new Set(['not_configured', 'not_linked', 'no_template', 'send_failed']);

const sameDay = (a, b) => a && b && new Date(a).getTime() === new Date(b).getTime();

async function remind(inst, key) {
  const [query, booking] = await Promise.all([
    inst.query ? Query.findById(inst.query).populate('destinations', 'name').lean() : null,
    inst.booking ? Booking.findById(inst.booking).select('status bookingNumber totalAmount paidAmount').lean() : null,
  ]);
  if (!query || ['canceled', 'dropped', 'dead'].includes(query.status)) return { skipped: 'trip_closed' };
  if (booking?.status === 'cancelled') return { skipped: 'booking_cancelled' };

  // Notes are held back until the outcome is final, so a reminder that is retried every
  // half hour does not write the same "failed" line to the trip each time.
  const notes = [];
  const result = await autoSendTemplate(key, {
    query,
    context: { installment: inst.toObject ? inst.toObject() : inst, booking },
    onLog: async (text) => { notes.push(text); },
  });
  if (!result.sent && RETRY_LATER.has(result.reason)) return result;
  for (const text of notes) await logActivity(inst.query, null, `payment reminder: ${text}`, 'note').catch(() => {});

  const field = key === 'payment_due' ? 'due' : 'overdue';
  await Installment.updateOne(
    { _id: inst._id },
    {
      $set: {
        [`reminders.${field}SentAt`]: new Date(),
        [`reminders.${field}SentFor`]: inst.dueDate,
        'reminders.lastResult': result.sent ? `${key}: sent` : `${key}: ${result.reason}`,
      },
    }
  );
  return result;
}

/** One pass over one company. Must run inside its tenant context. */
export async function runRemindersForOrg({ now = new Date() } = {}) {
  const today = istDayStart(now);
  const counts = { due: 0, overdue: 0, skipped: 0, failed: 0 };
  const unpaid = { direction: 'incoming', paid: { $ne: true }, dueDate: { $ne: null } };

  const dueSoon = await Installment.find({
    ...unpaid,
    dueDate: { $gte: today, $lt: new Date(today.getTime() + (daysBefore() + 1) * DAY) },
  });
  const overdue = await Installment.find({
    ...unpaid,
    dueDate: { $gte: new Date(today.getTime() - OVERDUE_WINDOW_DAYS * DAY), $lt: today },
  });

  const owes = (i) => (i.amount || 0) - (i.paidAmount || 0) > 0;
  for (const [list, key, field] of [[dueSoon, 'payment_due', 'due'], [overdue, 'payment_overdue', 'overdue']]) {
    for (const inst of list) {
      if (!owes(inst) || sameDay(inst.reminders?.[`${field}SentFor`], inst.dueDate)) continue;
      try {
        const r = await remind(inst, key);
        if (r.sent) counts[field] += 1;
        else if (r.skipped || RETRY_LATER.has(r.reason)) counts.skipped += 1;
        else counts.failed += 1;
      } catch {
        counts.failed += 1;
      }
    }
  }
  return counts;
}

let running = false;

export async function runPaymentReminders({ now = new Date(), force = false } = {}) {
  if (running) return null;
  if (!whatsappEnabled()) return null;
  const hour = istHour(now);
  if (!force && (hour < FIRST_HOUR_IST || hour >= LAST_HOUR_IST)) return null;
  running = true;
  const total = { due: 0, overdue: 0, skipped: 0, failed: 0 };
  try {
    const orgs = await Organization.find({ isActive: true }).select('_id name subscription.modules').lean();
    for (const org of orgs) {
      const modules = org.subscription?.modules;
      if (Array.isArray(modules) && !modules.includes('whatsapp')) continue;
      try {
        const c = await runWithTenant(org._id, () => runRemindersForOrg({ now }));
        for (const k of Object.keys(total)) total[k] += c[k];
        if (c.due || c.overdue) console.log(`[payment-reminders] ${org.name}: ${c.due} due, ${c.overdue} overdue sent`);
      } catch (e) {
        console.error(`[payment-reminders] ${org.name}:`, e.message);
      }
    }
    return total;
  } finally {
    running = false;
  }
}

/** Starts the job: first pass two minutes after boot, then every 30 minutes. */
export function startPaymentReminders() {
  if (process.env.PAYMENT_REMINDERS === 'false') return;
  setTimeout(() => runPaymentReminders().catch(() => {}), 2 * 60 * 1000).unref();
  setInterval(() => runPaymentReminders().catch(() => {}), RUN_EVERY_MS).unref();
}
