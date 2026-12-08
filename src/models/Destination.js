import mongoose from 'mongoose';
import { tenantPlugin } from '../tenant/tenantPlugin.js';

// A destination's own day-wise plan (Settings › Destinations). A quote for a trip to this
// destination builds its itinerary from these days, so nobody types "Arrive in Malé…" again.
const destinationDaySchema = new mongoose.Schema(
  {
    title: { type: String, trim: true, maxlength: 200 },
    // Small line under the title: "Pick-up: Srinagar Railway Station", "Est. Travel Time: 2.5 hrs".
    subtitle: { type: String, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 4000 },
    included: [{ type: String, trim: true, maxlength: 80 }],
    // "+" stops under the day: "Gurdwara Darshan - Srinagar" / "Complimentary • Free of cost".
    extras: [{ _id: false, title: { type: String, trim: true, maxlength: 200 }, note: { type: String, trim: true, maxlength: 300 } }],
  },
  { _id: false }
);

// A destination's own terms & policies. They print on quotations / vouchers for trips to this
// destination after the company's Terms & Policies; one of the same kind (e.g. a Maldives
// cancellation policy) replaces the company's general one instead of printing twice.
export const DESTINATION_POLICY_KINDS = ['terms', 'cancellation', 'payment', 'refund', 'other'];
const destinationPolicySchema = new mongoose.Schema(
  {
    kind: { type: String, enum: DESTINATION_POLICY_KINDS, default: 'other' },
    title: { type: String, trim: true, required: true, maxlength: 120 },
    body: { type: String, trim: true, maxlength: 8000 },
    showOn: {
      quotation: { type: Boolean, default: true },
      voucher: { type: Boolean, default: true },
    },
  },
  { _id: true }
);

const destinationSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    country: { type: String, trim: true, default: 'India' },
    region: { type: String, trim: true },
    isActive: { type: Boolean, default: true },
    itinerary: { type: [destinationDaySchema], default: undefined },
    policies: { type: [destinationPolicySchema], default: undefined },
  },
  { timestamps: true }
);

destinationSchema.plugin(tenantPlugin);
destinationSchema.index({ organization: 1, name: 1 }, { unique: true });
destinationSchema.index({ name: 'text' });
destinationSchema.set('toJSON', { virtuals: true });

/** Tidies a destination payload's itinerary / policies (drops empty rows, trims lines). */
export function cleanDestinationBody(body = {}) {
  const out = { ...body };
  if (Array.isArray(body.itinerary)) {
    out.itinerary = body.itinerary
      .map((d) => ({
        title: String(d?.title || '').trim().slice(0, 200),
        subtitle: String(d?.subtitle || '').trim().slice(0, 200),
        description: String(d?.description || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join('\n').slice(0, 4000),
        included: (Array.isArray(d?.included) ? d.included : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 20),
        extras: (Array.isArray(d?.extras) ? d.extras : [])
          .map((x) => ({ title: String(x?.title || '').trim().slice(0, 200), note: String(x?.note || '').trim().slice(0, 300) }))
          .filter((x) => x.title)
          .slice(0, 15),
      }))
      .filter((d) => d.title || d.subtitle || d.description || d.included.length || d.extras.length)
      .slice(0, 60);
  } else if ('itinerary' in body) delete out.itinerary;
  if (Array.isArray(body.policies)) {
    out.policies = body.policies
      .map((p) => ({
        kind: DESTINATION_POLICY_KINDS.includes(p?.kind) ? p.kind : 'other',
        title: String(p?.title || '').trim().slice(0, 120),
        body: String(p?.body || '').trim().slice(0, 8000),
        showOn: { quotation: p?.showOn?.quotation !== false, voucher: p?.showOn?.voucher !== false },
      }))
      .filter((p) => p.title && p.body)
      .slice(0, 20);
  } else if ('policies' in body) delete out.policies;
  return out;
}

export const Destination = mongoose.model('Destination', destinationSchema);
