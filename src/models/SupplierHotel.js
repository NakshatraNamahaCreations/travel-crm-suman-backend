import mongoose from 'mongoose';
import { LISTING_STATUSES, cancellationSchema } from './supplierShared.js';

// A hotel property listed by a hotel supplier on the marketplace. Platform-level (no
// tenantPlugin). Room types are embedded; day-by-day availability changes live in
// SupplierRoomAvailability so we never store one row per future date.

// Seasonal price: a date range whose prices replace the base prices. Dates are 'YYYY-MM-DD'
// strings so a season never shifts by a day across time zones.
const seasonSchema = new mongoose.Schema({
  name: { type: String, trim: true },
  from: { type: String, required: true },
  to: { type: String, required: true },
  price: { type: Number, min: 0, required: true }, // room only, per night
  cpPrice: { type: Number, min: 0 },
  mapPrice: { type: Number, min: 0 },
  apPrice: { type: Number, min: 0 },
});

const roomTypeSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    photos: [{ type: String, trim: true }],
    maxAdults: { type: Number, min: 1, default: 2 },
    maxChildren: { type: Number, min: 0, default: 0 },
    totalRooms: { type: Number, min: 0, default: 1 },
    // All prices in INR, per room per night.
    basePrice: { type: Number, min: 0, required: true }, // room only (EP)
    cpPrice: { type: Number, min: 0 }, // with breakfast
    mapPrice: { type: Number, min: 0 }, // breakfast + dinner
    apPrice: { type: Number, min: 0 }, // all meals
    extraAdult: { type: Number, min: 0 },
    childWithBed: { type: Number, min: 0 },
    childWithoutBed: { type: Number, min: 0 },
    seasons: [seasonSchema],
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
  },
  { timestamps: true }
);

const supplierHotelSchema = new mongoose.Schema(
  {
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    // Copy of "supplier is approved and not blocked", kept in step by the owner's
    // approve / reject / block actions, so a later agent search can filter on one field.
    supplierApproved: { type: Boolean, default: false },

    name: { type: String, required: true, trim: true },
    starRating: { type: Number, min: 0, max: 5, default: 0 },
    address: { type: String, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, trim: true },
    pincode: { type: String, trim: true },
    location: {
      lat: { type: Number },
      lng: { type: Number },
      mapUrl: { type: String, trim: true },
    },
    description: { type: String, trim: true },
    photos: [{ type: String, trim: true }],
    amenities: [{ type: String, trim: true }],
    checkInTime: { type: String, trim: true },
    checkOutTime: { type: String, trim: true },
    // Same as the CRM's own hotels: the child age band that takes an extra bed, and how the hotel wants paying.
    childEbAge: { from: { type: Number, min: 0, max: 17, default: 6 }, to: { type: Number, min: 0, max: 17, default: 12 } },
    paymentPreference: { type: String, trim: true },
    cancellation: { type: cancellationSchema, default: () => ({}) },
    terms: { type: String, trim: true },

    rooms: [roomTypeSchema],
    status: { type: String, enum: LISTING_STATUSES, default: 'draft' },
  },
  { timestamps: true }
);

// For the agent search in a later part: city + live listings from approved suppliers.
supplierHotelSchema.index({ city: 1, status: 1, supplierApproved: 1 });
supplierHotelSchema.index({ state: 1, status: 1 });

export const SupplierHotel = mongoose.model('SupplierHotel', supplierHotelSchema);
