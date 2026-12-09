import app from './app.js';
import { env } from './config/env.js';
import { connectDB } from './config/db.js';
import { startMetaAutoSync } from './utils/metaSync.js';
import { startSheetAutoSync } from './utils/sheetSync.js';
import { startPaymentReminders } from './utils/paymentReminders.js';
import { startLeadShareOut } from './controllers/leadAssignment.controller.js';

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
  });
}

start();

process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('[unhandledRejection]', reason);
});
