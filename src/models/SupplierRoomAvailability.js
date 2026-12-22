import mongoose from 'mongoose';

// Day-level exceptions to a room type's availability. A date with no row here means
// "all rooms free" (the room type's totalRooms). A row sets how many rooms are free that
// night, or closes the date (stop-sell). Platform-level (no tenantPlugin).
const availabilitySchema = new mongoose.Schema(
  {
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'SupplierHotel', required: true },
    roomType: { type: mongoose.Schema.Types.ObjectId, required: true }, // SupplierHotel.rooms._id
    date: { type: String, required: true }, // 'YYYY-MM-DD'
    freeRooms: { type: Number, min: 0 }, // unset = use totalRooms
    closed: { type: Boolean, default: false },
  },
  { timestamps: true }
);

availabilitySchema.index({ roomType: 1, date: 1 }, { unique: true });
availabilitySchema.index({ hotel: 1, date: 1 });

export const SupplierRoomAvailability = mongoose.model('SupplierRoomAvailability', availabilitySchema);
