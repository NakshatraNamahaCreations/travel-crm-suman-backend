import mongoose from 'mongoose';

// Stops the same person becoming two leads when two copies arrive at the same moment: Meta
// re-delivering a webhook while the auto-sync reads the same form, a guest double-clicking
// "Submit", a sheet row read twice. Each copy checks "is this person already here?" and then
// saves; without a lock both checks run before either save, so both pass.
//
// The lock is a row in MongoDB (works across pm2 processes). It is held only while one lead
// is checked and saved, and expires by itself after 2 minutes if a process dies holding it.
// Not tenant-scoped on purpose: the key already carries the organization id.

const schema = new mongoose.Schema(
  { _id: { type: String }, at: { type: Date, default: Date.now, expires: 120 } },
  { versionKey: false }
);
const IngestLock = mongoose.models.IngestLock || mongoose.model('IngestLock', schema);

const WAIT_MS = 20000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function acquire(id) {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    try {
      await IngestLock.create({ _id: id });
      return true;
    } catch (e) {
      if (e?.code !== 11000) throw e;
      // Taking too long: carry on unlocked rather than lose the lead.
      if (Date.now() > until) return false;
      await sleep(150);
    }
  }
}

/**
 * Runs fn while holding a lock on every key (phone number, email, platform lead id…), so
 * another copy of the same person waits, then finds the lead this one saved and merges.
 */
export async function withLeadLock(orgId, keys, fn) {
  const ids = [...new Set((keys || []).filter(Boolean).map((k) => `${orgId}:${String(k).toLowerCase()}`))].sort();
  const held = [];
  try {
    // Sorted so two callers sharing several keys always take them in the same order.
    for (const id of ids) {
      if (await acquire(id)) held.push(id);
    }
    return await fn();
  } finally {
    if (held.length) await IngestLock.deleteMany({ _id: { $in: held } }).catch(() => {});
  }
}

/**
 * Non-blocking: runs fn only if nobody else (any pm2 process) holds `id`, else returns
 * { skipped: true }. Used so one background job is not run twice at once.
 */
export async function runIfFree(id, fn) {
  try {
    await IngestLock.create({ _id: id });
  } catch (e) {
    if (e?.code === 11000) return { skipped: true };
    throw e;
  }
  try {
    return await fn();
  } finally {
    await IngestLock.deleteOne({ _id: id }).catch(() => {});
  }
}
