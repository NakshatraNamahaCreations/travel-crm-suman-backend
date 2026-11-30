/**
 * Creates one complete demo enquiry + quotation, and fills in this organization's quotation
 * template, so the document can be looked at with real content in it rather than half empty.
 *
 * Everything goes through the app's own HTTP API, not the database directly, so the records it
 * makes are ordinary records: tenant-scoped, numbered, validated and visible in the UI exactly
 * as if an agent had typed them.
 *
 *   cd server
 *   node scripts/seed-demo-quotation.mjs
 *
 * It asks for the sign-in email and password on the terminal; the password is not echoed, so
 * it stays out of the scrollback and out of this machine's shell history. CRM_EMAIL and
 * CRM_PASSWORD answer those two prompts ahead of time when the script is run unattended.
 *
 * Options:
 *   CRM_API=http://localhost:5008/api   where the API is (this is the default)
 *   KEEP_TEMPLATE=1                     create the enquiry and quote, leave the template alone
 *   TEMPLATE_ONLY=1                     fill in the template, create nothing else
 *
 * The guest on the demo enquiry is deliberately the organization's own phone and email. Saving
 * a priced quote makes the app send the guest its "quotation sent" WhatsApp template, and a
 * demo record must not put a real message in front of someone who never asked for one.
 */

import readline from 'node:readline';

const API = (process.env.CRM_API || 'http://localhost:5008/api').replace(/\/+$/, '');

/** Asks on the terminal for anything not already supplied through the environment.
 *  `secret` keeps the typing off the screen, so a password does not end up in a
 *  scrollback buffer, a screenshot, or this machine's shell history. */
const tty = Boolean(process.stdin.isTTY);

/* Two ways in, because the two cases behave differently and both have to work.
 *
 * At a terminal: one readline interface for every question — closing one closes stdin with
 * it, so a fresh interface per question leaves the next question reading an ended stream and
 * the script stops at a prompt that can never be answered. Typing is masked here.
 *
 * Through a pipe (`echo ... | node`, CI): readline hands out every buffered line as soon as
 * it starts, so a question registered after the data arrived never sees its line. The whole
 * of stdin is read first instead and the answers are taken from it in order. */
let rl = null;
let maskUntil = null;
let pipedLines = null;

const readAllStdin = () => new Promise((resolve) => {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { buf += c; });
  process.stdin.on('end', () => resolve(buf.split(/\r?\n/)));
  process.stdin.on('error', () => resolve([]));
});

function ask(question, { secret = false } = {}) {
  if (!tty) {
    return (async () => {
      if (!pipedLines) pipedLines = await readAllStdin();
      process.stdout.write(question);
      const line = pipedLines.shift() ?? '';
      process.stdout.write((secret ? '*'.repeat(line.length) : line) + '\n');
      return line.trim();
    })();
  }
  return new Promise((resolve) => {
    if (!rl) {
      rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
      rl._writeToOutput = (s) => process.stdout.write(maskUntil && !s.includes(maskUntil) ? '*' : s);
    }
    maskUntil = secret ? question : null;
    rl.question(question, (answer) => {
      maskUntil = null;
      if (secret) process.stdout.write('\n');
      resolve(String(answer).trim());
    });
  });
}

const closePrompts = () => { if (rl) { rl.close(); rl = null; } };

let token = '';

async function call(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    throw new Error(`${method} ${path} -> ${res.status} ${json?.message || text.slice(0, 300)}`);
  }
  return json?.data ?? json;
}

const get = (p) => call('GET', p);
const post = (p, b) => call('POST', p, b);
const put = (p, b) => call('PUT', p, b);

/* ------------------------------------------------------------------ artwork */

/* Placeholder cover and review posters, drawn here as SVG and inlined as data URIs so the
 * script needs no image files and reaches no network. Replace them from the Quotation
 * template page with the agency's own photographs — these exist to show the layout working,
 * not to be sent to a guest. */
const svgUri = (svg) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

const coverArt = svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="520">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#0e5fa0"/><stop offset="1" stop-color="#36a2e0"/></linearGradient></defs>
  <rect width="1200" height="520" fill="url(#g)"/>
  <circle cx="990" cy="105" r="66" fill="#fff" opacity="0.16"/>
  <path d="M0 395 Q300 325 600 390 T1200 365 L1200 520 L0 520 Z" fill="#fff" opacity="0.13"/>
  <path d="M0 440 Q300 378 600 440 T1200 418 L1200 520 L0 520 Z" fill="#fff" opacity="0.11"/>
  <text x="60" y="300" font-family="Arial" font-size="34" fill="#fff" opacity="0.85">Replace this with your own destination photo</text>
</svg>`);

const poster = (name, text) => svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="620" height="620">
  <rect width="620" height="620" fill="#f4f7fb"/>
  <rect x="24" y="24" width="572" height="572" rx="18" fill="#fff" stroke="#dde5ef" stroke-width="2"/>
  <circle cx="310" cy="142" r="48" fill="#1577bd"/>
  <text x="310" y="159" font-family="Arial" font-size="44" font-weight="bold" fill="#fff" text-anchor="middle">${name[0]}</text>
  <text x="310" y="234" font-family="Arial" font-size="30" font-weight="bold" fill="#16212e" text-anchor="middle">${name}</text>
  <text x="310" y="284" font-family="Arial" font-size="36" fill="#f6a83b" text-anchor="middle">&#9733;&#9733;&#9733;&#9733;&#9733;</text>
  ${text.map((l, i) => `<text x="310" y="${352 + i * 36}" font-family="Arial" font-size="23" fill="#445468" text-anchor="middle">${l}</text>`).join('')}
  <text x="310" y="545" font-family="Arial" font-size="19" fill="#8aa0b8" text-anchor="middle">Sample review &#8212; replace with your own</text>
</svg>`);

/* ------------------------------------------------------------------ the data */

const START = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 10);
const plus = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const iso = (d) => d.toISOString().slice(0, 10);

const DAYS = [
  ['Arrival in Kochi', 'Arrive at Kochi airport, meet our representative and transfer to the hotel. Evening free for Fort Kochi and the Chinese fishing nets.'],
  ['Kochi to Munnar', 'Drive up through winding tea estates. Afternoon at Mattupetty Dam and the Tea Museum.'],
  ['Munnar to Thekkady', 'Morning at Eravikulam National Park, then on to Thekkady for the Periyar Lake boat ride.'],
  ['Thekkady to Alleppey', 'Board a private houseboat on the backwaters. Lunch, dinner and next morning’s breakfast on board.'],
  ['Departure', 'Disembark after breakfast and transfer to Kochi airport.'],
];

const HOTELS = [
  { nights: [1], city: 'Kochi', hotelName: 'Taj Malabar Resort & Spa', roomType: 'Deluxe Sea View', mealPlan: 'CP', ratePerNight: 11000 },
  { nights: [2], city: 'Munnar', hotelName: 'The Fog Resort & Spa', roomType: 'Premium Cottage', mealPlan: 'MAP', ratePerNight: 9500 },
  { nights: [3], city: 'Thekkady', hotelName: 'Spice Village', roomType: 'Garden Villa', mealPlan: 'MAP', ratePerNight: 9000 },
  { nights: [4], city: 'Alleppey', hotelName: 'Premium Houseboat', roomType: 'Upper Deck Suite', mealPlan: 'AP', ratePerNight: 12500 },
].map((h) => ({ ...h, rooms: 1, paxPerRoom: 2, amount: h.ratePerNight }));

const COSTS = [
  { category: 'hotel', label: 'Hotel accommodation', qty: 4, rate: 10500, amount: 42000 },
  { category: 'transport', label: 'Cab — Toyota Innova Crysta (full circuit)', qty: 1, rate: 18500, amount: 18500 },
  { label: 'Periyar Lake boat permit', qty: 3, rate: 400, amount: 1200 },
  { label: 'Houseboat cruise', qty: 1, rate: 14000, amount: 14000 },
  { label: 'Misc — water sports', qty: 1, rate: 3500, amount: 3500 },
];
const SUBTOTAL = COSTS.reduce((a, c) => a + c.amount, 0);
const MARKUP = Math.round(SUBTOTAL * 0.1);
const TAX = Math.round((SUBTOTAL + MARKUP) * 0.05);

const TEMPLATE = {
  template: 'classic',
  tagline: 'Where Every Moment Feels Like Magic',
  defaultBanner: coverArt,
  banners: [{ label: 'Kerala', match: 'kerala|kochi|munnar|thekkady|alleppey', image: coverArt, order: 0 }],
  whyUsHeadline: 'We believe in quality tours and warm hospitality.',
  reviewImages: [
    poster('Anita R.', ['Every transfer was on time and', 'the houseboat was spotless.', 'Booking again next year.']),
    poster('Vikram S.', ['The Munnar upgrade was a lovely', 'surprise, and the driver knew every', 'viewpoint worth stopping at.']),
    poster('Fathima K.', ['Travelled with a six year old.', 'They planned the pace around her,', 'not the other way round.']),
    poster('Joseph M.', ['The quote was clear, with no costs', 'appearing at the end. Rare.', 'Thekkady was the highlight.']),
  ],
  reviewLinks: [
    { label: 'Google', url: 'g.page/your-agency/reviews' },
    { label: 'Tripadvisor', url: 'tripadvisor.in/your-agency' },
  ],
  whyUs: [
    { title: 'Curated Getaways', text: 'Every itinerary is built around the pace you actually want to travel at.' },
    { title: 'On-ground Support', text: 'A local coordinator on call for the whole trip, not a ticket queue.' },
  ],
  bookingTerms: 'A 30% advance confirms the booking. The balance is due 15 days before travel.',
  terms: [
    {
      heading: '1. Booking Policy',
      intro: 'Bookings are confirmed only against the advance below.',
      items: [
        '30% of the package value at the time of booking',
        'Balance payable 15 days before the travel date',
        'Peak-season bookings may require full payment upfront',
      ],
      order: 0,
    },
    {
      heading: '2. Cancellation Policy',
      boxTitle: 'Charges by notice period',
      table: {
        headers: ['Days before travel', 'Cancellation charge'],
        rows: [['30 days or more', '10% of package value'], ['15 – 29 days', '30% of package value'],
          ['7 – 14 days', '50% of package value'], ['Under 7 days', '100% of package value']],
      },
      items: [],
      order: 1,
    },
    {
      heading: '3. General',
      items: [
        'Rooms are subject to availability at the time of confirmation',
        'Prices may be revised if supplier rates change before confirmation',
        'The itinerary may be reordered for weather or local conditions',
        'Check-in is from 14:00 and check-out by 11:00 unless stated otherwise',
      ],
      order: 2,
    },
  ],
};

/* ------------------------------------------------------------------ the run */

async function main() {
  const email = process.env.CRM_EMAIL || await ask('CRM email: ');
  const password = process.env.CRM_PASSWORD || await ask('Password (hidden): ', { secret: true });
  closePrompts();
  if (!email || !password) { console.error('Need an email and a password to sign in.'); process.exit(1); }

  const auth = await post('/auth/login', { email, password });
  token = auth.token;
  const org = auth.user?.organization?.name || 'your organization';
  console.log(`signed in as ${auth.user?.name || EMAIL} (${org})`);

  if (process.env.TEMPLATE_ONLY !== '1') {
    // Reuse the destination if it is already there; two rows named Kerala help nobody.
    const found = await get('/destinations?search=Kerala&limit=5');
    const list = found?.items || found?.data || (Array.isArray(found) ? found : []);
    const existing = list.find((d) => String(d.name).toLowerCase() === 'kerala');
    const dest = existing || await post('/destinations', { name: 'Kerala' });
    console.log(existing ? 'destination: Kerala (already there)' : 'destination: Kerala (created)');

    const profile = await get('/org-profile');
    const ownPhone = (profile?.supportPhones || [])[0] || '';
    const ownEmail = (profile?.emails || [])[0] || EMAIL;

    const query = await post('/queries', {
      destinations: [dest._id],
      startDate: iso(START),
      nights: 4,
      pax: { adults: 2, children: [{ age: 8 }] },
      guest: {
        salutation: 'Mr',
        name: 'Demo Guest',
        email: ownEmail,
        location: 'Bangalore',
        phones: ownPhone ? [{ countryCode: '91', number: ownPhone.replace(/\D/g, '').slice(-10) }] : [],
      },
      comments: 'Demo enquiry created by scripts/seed-demo-quotation.mjs so the quotation PDF can be reviewed with real content. Safe to delete.',
    });
    console.log(`enquiry: #${query.queryNumber ?? query._id} created`);

    const quote = await post('/quotes', {
      query: query._id,
      title: 'Kerala — Deluxe',
      startDate: iso(START),
      nights: 4,
      pax: { adults: 2, children: [{ age: 8 }] },
      selectedPackageIndex: 0,
      packages: [{
        name: 'Deluxe',
        hotels: HOTELS,
        transports: [
          { days: [1], serviceType: 'Airport Pickup', serviceLocation: 'Kochi Airport to Hotel', items: [{ type: 'Toyota Innova Crysta', qty: 1 }] },
          { days: [2, 3, 4], serviceType: 'Sightseeing Cab', serviceLocation: 'Kochi > Munnar > Thekkady > Alleppey', items: [{ type: 'Toyota Innova Crysta', qty: 1 }] },
          { days: [5], serviceType: 'Airport Drop', serviceLocation: 'Alleppey to Kochi Airport', items: [{ type: 'Toyota Innova Crysta', qty: 1 }] },
        ],
        activities: [
          { days: [1], name: 'Fort Kochi Heritage Walk', ticketType: 'Guided' },
          { days: [2], name: 'Tea Museum', ticketType: 'Entry Ticket' },
          { days: [3], name: 'Periyar Lake Boating', ticketType: 'Upper Deck' },
          { days: [4], name: 'Backwater Houseboat Cruise', ticketType: 'Private' },
        ],
        extras: [{ label: 'Welcome drink on arrival' }, { label: 'Complimentary cake for the anniversary' }],
        taxPercent: 5,
      }],
      days: DAYS.map(([title, description], i) => ({
        dayNumber: i + 1, date: iso(plus(START, i)), title, description,
      })),
      costItems: COSTS,
      markupType: 'percent',
      markupValue: 10,
      taxPercent: 5,
      pricing: { subtotal: SUBTOTAL, markup: MARKUP, discount: 0, tax: TAX, total: SUBTOTAL + MARKUP + TAX },
      inclusions: [
        '4 nights accommodation on twin-sharing basis',
        'Daily breakfast; MAP at Munnar and Thekkady; all meals on the houseboat',
        'Private air-conditioned Innova Crysta for the full circuit',
        'All toll, parking, driver allowance and fuel',
        'Entry tickets as listed in the itinerary',
        'Airport pickup and drop',
      ],
      exclusions: [
        'Airfare and visa charges',
        'Anything not mentioned under Inclusions',
        'Personal expenses — laundry, telephone, tips',
        'Travel insurance',
        'Early check-in and late check-out charges',
      ],
    });
    console.log(`quote: #${quote.quoteNumber ?? quote._id} created, total ₹${(quote.pricing?.total || 0).toLocaleString('en-IN')}`);
    console.log(`\nopen it:  ${API.replace(/\/api$/, '').replace(':5008', ':5173')}/quotes/${quote._id}/quotation`);
  }

  if (process.env.KEEP_TEMPLATE !== '1') {
    await put('/org-profile', { quotation: TEMPLATE });
    console.log('\nquotation template filled in: cover banner, WHY US headline, 4 review posters,');
    console.log('2 review links, 2 selling points, booking terms and 3 terms sections.');
    console.log('The artwork is placeholder — swap it under Settings → Quotation template.');
  }
}

main().catch((err) => { console.error('\n' + err.message); process.exit(1); });
