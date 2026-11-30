import dotenv from 'dotenv';

dotenv.config();

const required = ['MONGODB_URI', 'JWT_SECRET'];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
  // eslint-disable-next-line no-console
  console.warn(`[env] Missing variables: ${missing.join(', ')} — check server/.env`);
}

// CLIENT_URL may hold one or many comma-separated origins. Entries without a
// scheme are assumed https (so "site.netlify.app" → "https://site.netlify.app").
const clientUrls = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => (/^https?:\/\//i.test(s) ? s : `https://${s}`))
  .map((s) => s.replace(/\/+$/, ''));

export const env = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/travel_crm',
  jwtSecret: process.env.JWT_SECRET || 'insecure-dev-secret',
  jwtExpires: process.env.JWT_EXPIRES || '7d',
  clientUrls,
  clientUrl: clientUrls[0],
  // Absolute origin of THIS API, used to build customer-facing document
  // links (quotation / receipt / GST invoice) that get sent over WhatsApp.
  // Must be publicly reachable in production — localhost links won't open on
  // a guest's phone.
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || `http://localhost:${Number(process.env.PORT) || 5000}`).replace(/\/+$/, ''),
  isProd: (process.env.NODE_ENV || 'development') === 'production',
  chromePath: process.env.CHROME_PATH || '',
  cloudinary: {
    // Either set CLOUDINARY_URL (cloudinary://key:secret@cloud) or the trio below.
    url: process.env.CLOUDINARY_URL || '',
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
  },
  // Gallabox WhatsApp Business API (https://server.gallabox.com/devapi).
  // All three must be set to enable in-app WhatsApp sending.
  gallabox: {
    apiKey: process.env.GALLABOX_API_KEY || '',
    apiSecret: process.env.GALLABOX_API_SECRET || '',
    channelId: process.env.GALLABOX_CHANNEL_ID || '',
  },
  whatsapp: {
    // Which transport carries WhatsApp messages: 'gallabox' (Meta's official Business API
    // through Gallabox — every template needs their approval) or 'openwa' (a self-hosted
    // gateway driving an ordinary WhatsApp account — no approval, no per-message fee, and
    // no delivery guarantee from Meta either).
    provider: process.env.WHATSAPP_PROVIDER === 'openwa' ? 'openwa' : 'gallabox',
    // Message the guest the 'enquiry_received' acknowledgement the moment a query is created.
    // OFF unless explicitly turned on: switching it on starts messaging real guests without
    // an agent reviewing anything, so that has to be a deliberate choice per deployment.
    autoEnquiry: process.env.WHATSAPP_AUTO_ENQUIRY === 'true',
  },
  // Self-hosted OpenWA gateway (https://github.com/rmyndharis/OpenWA). Used only when
  // WHATSAPP_PROVIDER=openwa. The session must already be linked to a phone and 'ready'.
  // There is deliberately no OPENWA_SESSION_ID here. Each organization links its own number
  // in the owner panel and its session id is stored against that organization; a single id in
  // the environment cannot belong to more than one of them, and reading one sent a company's
  // guests a message from a different company's WhatsApp number.
  openwa: {
    baseUrl: (process.env.OPENWA_BASE_URL || '').replace(/\/+$/, ''),
    apiKey: process.env.OPENWA_API_KEY || '',
  },
  // Google Maps — address lookup on the hotel form (city / state / country / pin come back
  // from Google instead of being typed). Held here rather than in the browser bundle so the
  // key can be restricted to this server's IP; left blank, the lookup is simply off and the
  // fields stay hand-typed.
  google: {
    mapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '',
  },
  // Self-serve signup.
  //
  // demoMode skips the payment entirely and creates the company on the spot — for trying the
  // flow and showing it to a client before the Razorpay account is ready. It is deliberately
  // its own opt-in rather than "on when there are no keys": an endpoint that mints a paid
  // company for free must be switched on by someone who meant to, not by a missing value.
  // The boot logs a warning while it is on, because leaving it on in front of real customers
  // means giving the product away.
  signup: {
    demoMode: process.env.SIGNUP_DEMO_MODE === 'true',
  },
  // Razorpay — the plan payment a company makes when it signs itself up. Left blank, public
  // signup is off and companies are created from the owner panel as before. The secret is
  // never sent to the browser: the checkout widget needs only the key id and an order id.
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    // Set in the Razorpay dashboard when adding the webhook. Without it the webhook is
    // refused, because an unverified webhook is an open door to free companies.
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  },
  // Platform owner bootstrap (npm run bootstrap:owner / migration script).
  owner: {
    email: process.env.OWNER_EMAIL || '',
    password: process.env.OWNER_PASSWORD || '',
    name: process.env.OWNER_NAME || 'Platform Owner',
  },
  // SMTP settings — EMAIL_* preferred, SMTP_* accepted as aliases (both
  // conventions appear in deployed .env files).
  email: {
    // Which transport carries ordinary mail: 'emailjs' or 'smtp'. Unset, it follows whatever
    // is configured, preferring EmailJS. Mail with an attachment always goes over SMTP
    // whatever this says — the EmailJS REST API cannot carry one.
    provider: (process.env.EMAIL_PROVIDER || '').toLowerCase(),
    host: process.env.EMAIL_HOST || process.env.SMTP_HOST || '',
    port: Number(process.env.EMAIL_PORT || process.env.SMTP_PORT) || 587,
    secure: process.env.EMAIL_SECURE === 'true',
    user: process.env.EMAIL_USER || process.env.SMTP_USER || '',
    pass: process.env.EMAIL_PASS || process.env.SMTP_PASS || '',
    from: process.env.EMAIL_FROM || process.env.SMTP_FROM || process.env.EMAIL_USER || process.env.SMTP_USER || 'no-reply@irshadtravels.com',
  },
  // EmailJS (https://dashboard.emailjs.com) — an alternative to SMTP for plain mail.
  //
  // All four are needed. The PRIVATE key is a sending credential for the whole account: it
  // belongs here and must never reach the browser bundle, because anything in client code
  // ships to every visitor. The public key alone is not enough to send from a server.
  //
  // Also requires, in the dashboard: Account → Security → "Allow EmailJS API for non-browser
  // applications" turned on, and a template whose To / Subject / Content use {{to_email}},
  // {{subject}} and {{{message_html}}}.
  emailjs: {
    serviceId: process.env.EMAILJS_SERVICE_ID || '',
    templateId: process.env.EMAILJS_TEMPLATE_ID || '',
    publicKey: process.env.EMAILJS_PUBLIC_KEY || '',
    privateKey: process.env.EMAILJS_PRIVATE_KEY || '',
  },
};
