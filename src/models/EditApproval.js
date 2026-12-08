import mongoose from 'mongoose';
import { tenantPlugin } from '../tenant/tenantPlugin.js';

/**
 * Admin approval for a non-admin's edit or delete (see middleware/approvalGate.js).
 *
 * A staff member asks; the company's admins get a 6-digit code in the CRM bell and by email;
 * the staff member types the code the admin tells them. A correct code turns the row into a
 * grant: that person may edit (or delete) that one record for 15 minutes.
 */
const editApprovalSchema = new mongoose.Schema(
  {
    requester: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    action: { type: String, enum: ['edit', 'delete'], required: true },
    // What is being changed, e.g. "quotes/6650…" — the API path's collection and record id.
    resource: { type: String, required: true, trim: true, maxlength: 200 },
    label: { type: String, trim: true, maxlength: 200 }, // "Quote #5100004", for the admin
    codeHash: { type: String, select: false },
    attempts: { type: Number, default: 0 },
    status: { type: String, enum: ['pending', 'granted', 'expired'], default: 'pending', index: true },
    codeExpiresAt: { type: Date, required: true },
    grantedAt: { type: Date },
    grantUntil: { type: Date, index: true },
    // Housekeeping: Mongo removes rows a day after they stop mattering.
    purgeAt: { type: Date, required: true },
  },
  { timestamps: true }
);

editApprovalSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
editApprovalSchema.index({ organization: 1, requester: 1, resource: 1, action: 1, status: 1 });
editApprovalSchema.plugin(tenantPlugin);

export const EditApproval = mongoose.model('EditApproval', editApprovalSchema);
