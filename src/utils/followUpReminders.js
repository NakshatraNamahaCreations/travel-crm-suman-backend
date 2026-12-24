import { Organization } from '../models/Organization.js';
import { Comment } from '../models/Comment.js';
import { Query } from '../models/Query.js';
import { User } from '../models/User.js';
import { runWithTenant } from '../tenant/context.js';
import { sendWhatsAppText, whatsappEnabled } from './whatsapp.js';
import { resolveSessionId } from '../controllers/whatsappConnection.controller.js';
import { env } from '../config/env.js';
import { OPEN_LEAD_STATUSES } from './leadRules.js';

// WhatsApp reminders to the sales person for their follow-ups.
//
//  • First message when the follow-up falls due; a second one if it is still not done two
//    hours later. Each goes once; changing the due date re-arms both.
//  • To the person the follow-up is assigned to (else its creator, else the lead's owner),
//    on the phone number saved for them in Settings › Users, from the company's own linked
//    WhatsApp number.
//  • Only 8 am – 9 pm IST: a follow-up that falls due at night is reminded in the morning.
//  • Only follow-ups that fell due in the last 2 days, so switching this on does not send a
//    message for every old task; only for leads still open.
//  • FOLLOWUP_REMINDERS=false switches the job off.

const IST_OFFSET_MS = 330 * 60 * 1000;
const RUN_EVERY_MS = 5 * 60 * 1000;
const AGAIN_AFTER_MS = 2 * 60 * 60 * 1000;
const WINDOW_MS = 2 * 24 * 60 * 60 * 1000;
const FIRST_HOUR_IST = 8;
const LAST_HOUR_IST = 21;
const istHour = (now) => new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
const istTime = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const appUrl = () => String(env.clientUrl || '').split(',')[0].trim().replace(/\/$/, '');

function messageFor(task, query, again) {
  const guest = [query.guest?.salutation, query.guest?.name].filter(Boolean).join(' ') || 'Guest';
  const dest = (query.destinations || []).map((d) => d.name).filter(Boolean).join(', ');
  const trip = query.queryNumber == null ? '' : `Trip ${String(query.queryNumber).padStart(4, '0')}`;
  const phone = (query.guest?.phones || []).find((p) => p.isPrimary) || query.guest?.phones?.[0];
  return [
    again ? '⏰ *Follow-up still pending*' : '⏰ *Follow-up due now*',
    [guest, trip, dest].filter(Boolean).join(' · '),
    phone?.number ? `Guest phone: +${phone.countryCode || '91'} ${phone.number}` : '',
    `Task: ${String(task.body || '').slice(0, 300)}`,
    `Due: ${istTime(task.dueDate)}`,
    appUrl() ? `Open: ${appUrl()}/trips/${query._id}` : '',
  ].filter(Boolean).join('\n');
}

async function remindOne(task, again, sessionId) {
  const field = again ? 'remindedAgainAt' : 'remindedAt';
  const done = (result) => Comment.updateOne({ _id: task._id }, { $set: { [field]: new Date(), reminderResult: result } });

  const query = await Query.findById(task.query).select('queryNumber guest destinations status owner').populate('destinations', 'name').lean();
  if (!query || !OPEN_LEAD_STATUSES.includes(query.status)) return done('lead_closed');
  const userId = task.assignedTo || task.createdBy || query.owner;
  const user = userId ? await User.findById(userId).select('name phone isActive').lean() : null;
  if (!user?.phone || user.isActive === false) return done('no_phone');

  try {
    await sendWhatsAppText({ phone: user.phone, name: user.name, text: messageFor(task, query, again), sessionId });
    return done(again ? 'sent_again' : 'sent');
  } catch (e) {
    // Gateway down or phone offline: tried again on the next run.
    return null;
  }
}

/** One pass over one company. Must run inside its tenant context. */
export async function runFollowUpRemindersForOrg({ now = new Date() } = {}) {
  const sessionId = env.whatsapp.provider === 'openwa' ? await resolveSessionId() : undefined;
  if (env.whatsapp.provider === 'openwa' && !sessionId) return 0; // no number linked yet
  const base = { isActionable: true, isResolved: false };
  const first = await Comment.find({ ...base, remindedAt: null, dueDate: { $lte: now, $gte: new Date(now.getTime() - WINDOW_MS) } }).limit(200).lean();
  const again = await Comment.find({ ...base, remindedAt: { $ne: null }, remindedAgainAt: null, dueDate: { $lte: new Date(now.getTime() - AGAIN_AFTER_MS), $gte: new Date(now.getTime() - WINDOW_MS) } }).limit(200).lean();
  let sent = 0;
  for (const t of first) if (await remindOne(t, false, sessionId)) sent += 1;
  for (const t of again) if (await remindOne(t, true, sessionId)) sent += 1;
  return sent;
}

let running = false;

export async function runFollowUpReminders({ now = new Date(), force = false } = {}) {
  if (running || !whatsappEnabled()) return null;
  const hour = istHour(now);
  if (!force && (hour < FIRST_HOUR_IST || hour >= LAST_HOUR_IST)) return null;
  running = true;
  try {
    const orgs = await Organization.find({ isActive: true }).select('_id name subscription.modules').lean();
    for (const org of orgs) {
      const modules = org.subscription?.modules;
      if (Array.isArray(modules) && !modules.includes('whatsapp')) continue;
      try {
        await runWithTenant(org._id, () => runFollowUpRemindersForOrg({ now }));
      } catch (e) {
        console.error(`[followup-reminders] ${org.name}:`, e.message);
      }
    }
  } finally {
    running = false;
  }
  return true;
}

/** First pass three minutes after boot, then every five minutes. */
export function startFollowUpReminders() {
  if (process.env.FOLLOWUP_REMINDERS === 'false') return;
  setTimeout(() => runFollowUpReminders().catch(() => {}), 3 * 60 * 1000).unref();
  setInterval(() => runFollowUpReminders().catch(() => {}), RUN_EVERY_MS).unref();
}
