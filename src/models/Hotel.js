import mongoose from 'mongoose';
import { tenantPlugin } from '../tenant/tenantPlugin.js';

// A room type and how many extra beds of each kind it allows.
const roomTypeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    eb: { type: Number, default: 0 }, // allowed extra beds
    aweb: { type: Number, default: 0 }, // adult with extra bed
    cweb: { type: Number, default: 0 }, // child with extra bed
    cnb: { type: Number, default: 0 }, // child no bed
    rooms: { type: Number, default: 0 }, // no. of rooms
  },
  { _id: false }
);

const contactSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true },
    designation: { type: String, trim: true },
    phone: { type: String, trim: true },
    email: { type: String, trim: true },
  },
  { _id: false }
);

const phoneSchema = new mongoose.Schema(
  { countryCode: { type: String, default: '91' }, number: { type: String, trim: true } },
  { _id: false }
);

const intervalSchema = new mongoose.Schema(
  { start: { type: Date }, end: { type: Date } },
  { _id: false }
);

// `cityRef` / `stateRef` are the optional link to a City or State row. The name itself always
// travels beside them in `city` / `state`, so a name with no row behind it — Google's spelling
// for a town nobody has added yet, a bulk import, a hotel from before these refs existed — is
// simply not linked. Without this setter such a value reached the cast and the whole save
// failed with: Cast to ObjectId failed for value Bengaluru — losing the hotel over a
// field that was never required.
const refOrNone = (v) => (/^[0-9a-fA-F]{24}$/.test(String(v ?? '')) ? v : undefined);

const hotelSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    groupName: { type: String, trim: true },
    location: {
      label: { type: String, trim: true }, // "city location" used for matching/filters
      city: { type: String, trim: true },   // plain string (kept for search/display)
      cityRef: { type: mongoose.Schema.Types.ObjectId, ref: 'City', set: refOrNone },
      state: { type: String, trim: true },  // plain string (kept for search/display)
      stateRef: { type: mongoose.Schema.Types.ObjectId, ref: 'State', set: refOrNone },
      country: { type: String, trim: true, default: 'India' },
      pin: { type: String, trim: true },
      street: { type: String, trim: true },
      locality: { type: String, trim: true },
      landmark: { type: String, trim: true },
    },
    stars: { type: Number, min: 1, max: 5, default: 3 },
    mealPlans: [{ type: String, trim: true }],
    roomTypes: [roomTypeSchema],

    // Stop sale / blackout / soldout
    applyRestrictionsToAll: { type: Boolean, default: true },
    restrictionRoomTypes: [{ type: String, trim: true }], // when not applying to all
    soldoutDates: [intervalSchema],
    blackoutDates: [intervalSchema],

    checkIn: { type: String, default: '12:00' },
    checkOut: { type: String, default: '11:59' },
    childEbAge: { from: { type: Number, default: 6 }, to: { type: Number, default: 12 } },

    paymentPreference: { type: String, trim: true },

    destinations: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Destination' }],
    address: { type: String, trim: true },
    imageUrl: { type: String },
    imageUrl2: { type: String }, // second photo (room, pool, view…), shown beside the first
    detailsLink: { type: String, trim: true },
    notes: { type: String, trim: true },

    phones: [phoneSchema],
    email: { type: String, trim: true },
    contacts: [contactSchema],

    isActive: { type: Boolean, default: true, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

hotelSchema.virtual('locationLabel').get(function () {
  return (
    this.location?.label ||
    [this.location?.city, this.location?.state, this.location?.country].filter(Boolean).join(', ')
  );
});

hotelSchema.index({ name: 'text', 'location.city': 'text' });
hotelSchema.set('toJSON', { virtuals: true });
hotelSchema.set('toObject', { virtuals: true });

hotelSchema.plugin(tenantPlugin);

export const Hotel = mongoose.model('Hotel', hotelSchema);
