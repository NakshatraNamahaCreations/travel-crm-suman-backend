import app from './app.js';
import { env } from './config/env.js';
import { connectDB } from './config/db.js';
import { startMetaAutoSync } from './utils/metaSync.js';
import { startSheetAutoSync } from './utils/sheetSync.js';
import { startPaymentReminders } from './utils/paymentReminders.js';
import { startLeadShareOut } from './controllers/leadAssignment.controller.js';
import { startFollowUpReminders } from './utils/followUpReminders.js';
import { startTripReminders } from './utils/tripReminders.js';

async function start() {
  try {
    await connectDB();
  } catch {
    // Surface clearly but keep the process up so the API can report 500s
    // (useful during local dev before the DB URI is configured).
    // eslint-disable-next-line no-console
    console.error('[server] Starting WITHOUT a database connection.');
  }

  app.listen(env.port, () => {
    // eslint-disable-next-line no-console
    console.log(`[server] API listening on http://localhost:${env.port} (${env.nodeEnv})`);
    // Every 10 minutes: pull new Meta lead-form leads for connected Pages (webhook safety net).
    startMetaAutoSync();
    startSheetAutoSync();
    // Every 5 minutes: open leads still held by admins / managers go to the sales team.
    startLeadShareOut();
    // Every 30 minutes (9 am – 8 pm IST): WhatsApp "payment due" / "payment overdue" reminders.
    startPaymentReminders();
    // Every 5 minutes (8 am – 9 pm IST): WhatsApp to the sales person when a follow-up is due.
    startFollowUpReminders();
    // Every 15 minutes: WhatsApp to the guest around the trip (documents, pre-departure,
    // today's plan each morning, review request).
    startTripReminders();
  });
}

start();

process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('[unhandledRejection]', reason);
});
