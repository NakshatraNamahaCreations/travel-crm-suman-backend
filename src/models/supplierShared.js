import mongoose from 'mongoose';

// Pieces shared by the marketplace listing models (SupplierHotel, SupplierVehicle).

export const LISTING_STATUSES = ['draft', 'active', 'inactive'];

// Cancellation rules: free until N days before the trip, then a list of charge tiers,
// e.g. "within 7 days: 50%", "within 2 days: 100%".
export const cancellationSchema = new mongoose.Schema(
  {
    freeUntilDays: { type: Number, min: 0, default: 0 },
    tiers: [
      new mongoose.Schema(
        {
          withinDays: { type: Number, min: 0, required: true },
          chargePercent: { type: Number, min: 0, max: 100, required: true },
        },
        { _id: false }
      ),
    ],
    notes: { type: String, trim: true },
  },
  { _id: false }
);
