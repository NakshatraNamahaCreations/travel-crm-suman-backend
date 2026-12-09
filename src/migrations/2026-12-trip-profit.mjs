/* One-time fix: profit on trips converted before 2026-12. Idempotent — safe to re-run.

   Converting a quote to a booking set the trip's booked amount but left its profit at 0, so the
   sales report showed revenue with no profit for every trip converted that way. This sets each
   won trip's profit from its accepted quote (markup less discount), the same figure conversion
   now stores.

   Dry run by default: it prints what it would change and changes nothing. Add --apply to write.
     npm run migrate:trip-profit            # dry run
     npm run migrate:trip-profit -- --apply # write */
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import { Query } from '../models/Query.js';
import { Quote } from '../models/Quote.js';
import { quoteProfit } from '../utils/bookingSync.js';

const APPLY = process.argv.includes('--apply');
const WON = ['converted', 'on_trip', 'past'];

async function run() {
  await connectDB();
  // No tenant context here, so the tenant plugin is inert and every organization is covered.
  const trips = await Query.find({ status: { $in: WON } }).select('_id queryNumber referenceId profit organization').lean();
  let changed = 0;
  for (const t of trips) {
    // eslint-disable-next-line no-await-in-loop
    const quote = await Quote.findOne({ query: t._id, status: 'accepted' }).sort('-updatedAt').select('pricing').lean();
    if (!quote) continue;
    const profit = quoteProfit(quote);
    if (Math.round(t.profit || 0) === profit) continue;
    changed += 1;
    console.log(`[trip-profit] ${t.referenceId || t.queryNumber}: ${t.profit || 0} -> ${profit}`);
    // eslint-disable-next-line no-await-in-loop
    if (APPLY) await Query.updateOne({ _id: t._id }, { $set: { profit } });
  }
  console.log(`[trip-profit] ${trips.length} won trips checked, ${changed} ${APPLY ? 'updated' : 'would be updated (dry run — add --apply)'}`);
  await mongoose.disconnect();
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
