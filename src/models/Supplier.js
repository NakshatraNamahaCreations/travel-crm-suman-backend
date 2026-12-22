import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

// A hotel owner or transport operator on the shared Supplier Marketplace.
//
// PLATFORM-LEVEL, deliberately NOT tenant-scoped (no tenantPlugin): a supplier signs up once
// and every agency on the platform will be able to book them. The platform owner approves
// them from the owner panel. Suppliers sign in on their own page with their own token
// (middleware/supplierAuth.js) and never reach the tenant CRM.

export const SUPPLIER_TYPES = ['hotel', 'transport'];
export const SUPPLIER_STATUSES = ['pending', 'approved', 'rejected', 'blocked'];
export const TRANSPORT_KINDS = ['cab', 'tempo', 'bus'];

const historySchema = new mongoose.Schema(
  {
    status: { type: String, enum: SUPPLIER_STATUSES },
    reason: { type: String, trim: true },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const supplierSchema = new mongoose.Schema(
  {
    type: { type: String, enum: SUPPLIER_TYPES, required: true, index: true },
    // Transport only: what they run (cab / tempo / bus).
    transportKinds: [{ type: String, enum: TRANSPORT_KINDS }],

    businessName: { type: String, required: true, trim: true },
    contactName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, select: false },

    address: { type: String, trim: true },
    city: { type: String, trim: true, index: true },
    state: { type: String, trim: true },
    pincode: { type: String, trim: true },

    gstin: { type: String, trim: true, uppercase: true },
    pan: { type: String, trim: true, uppercase: true },

    bank: {
      accountHolder: { type: String, trim: true },
      accountNumber: { type: String, trim: true },
      ifsc: { type: String, trim: true, uppercase: true },
      bankName: { type: String, trim: true },
    },
    // Set whenever the supplier changes bank details after signing up, so the owner can see a
    // recent change before money is sent to the new account.
    bankUpdatedAt: { type: Date },

    // Uploaded document links (Cloudinary URLs).
    documents: {
      gstCertificate: { type: String, trim: true },
      panCard: { type: String, trim: true },
      tradeLicence: { type: String, trim: true },
      vehicleRc: { type: String, trim: true },
    },
    documentsUpdatedAt: { type: Date },

    status: { type: String, enum: SUPPLIER_STATUSES, default: 'pending', index: true },
    rejectionReason: { type: String, trim: true },
    blockReason: { type: String, trim: true },
    approvedAt: { type: Date },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    statusHistory: [historySchema],

    lastLoginAt: { type: Date },
    // Tokens issued before this moment stop working (set on password change).
    passwordChangedAt: { type: Date },
  },
  { timestamps: true }
);

supplierSchema.index({ status: 1, type: 1, createdAt: -1 });

supplierSchema.pre('save', async function hashPassword(next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

supplierSchema.methods.comparePassword = function comparePassword(plain) {
  return bcrypt.compare(plain, this.password);
};

supplierSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.password;
    delete ret.__v;
    return ret;
  },
});

export const Supplier = mongoose.model('Supplier', supplierSchema);
