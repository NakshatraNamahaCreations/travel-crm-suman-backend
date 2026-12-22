import mongoose from 'mongoose';
import { LISTING_STATUSES, cancellationSchema } from './supplierShared.js';

// A vehicle listed by a transport supplier on the marketplace. Platform-level (no tenantPlugin).

export const VEHICLE_TYPES = ['car', 'suv', 'tempo', 'bus', 'other'];

const routePriceSchema = new mongoose.Schema({
  from: { type: String, required: true, trim: true },
  to: { type: String, required: true, trim: true },
  price: { type: Number, min: 0, required: true },
  notes: { type: String, trim: true }, // e.g. 'one way' / 'round trip'
});

// Dates the vehicle cannot be booked. 'YYYY-MM-DD', both ends included.
const unavailableSchema = new mongoose.Schema({
  from: { type: String, required: true },
  to: { type: String, required: true },
  reason: { type: String, trim: true },
});

const supplierVehicleSchema = new mongoose.Schema(
  {
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    // See SupplierHotel.supplierApproved.
    supplierApproved: { type: Boolean, default: false },

    vehicleType: { type: String, enum: VEHICLE_TYPES, required: true },
    model: { type: String, required: true, trim: true },
    registrationNumber: { type: String, required: true, trim: true, uppercase: true },
    photos: [{ type: String, trim: true }],
    seats: { type: Number, min: 1, required: true },
    ac: { type: Boolean, default: true },
    driverName: { type: String, trim: true },
    driverPhone: { type: String, trim: true },
    rcDocument: { type: String, trim: true },

    // All prices in INR.
    pricing: {
      perDay: { type: Number, min: 0 },
      perKm: { type: Number, min: 0 },
      minKmPerDay: { type: Number, min: 0 },
    },
    routes: [routePriceSchema],
    baseCity: { type: String, trim: true },
    citiesCovered: [{ type: String, trim: true }],

    unavailable: [unavailableSchema],
    cancellation: { type: cancellationSchema, default: () => ({}) },
    terms: { type: String, trim: true },

    status: { type: String, enum: LISTING_STATUSES, default: 'draft' },
  },
  { timestamps: true }
);

supplierVehicleSchema.index({ citiesCovered: 1, vehicleType: 1, status: 1, supplierApproved: 1 });
supplierVehicleSchema.index({ baseCity: 1, status: 1 });
supplierVehicleSchema.index({ supplier: 1, registrationNumber: 1 }, { unique: true });

export const SupplierVehicle = mongoose.model('SupplierVehicle', supplierVehicleSchema);
