import mongoose from 'mongoose';

// A company that has asked to sign up and is paying for its plan.
//
// Nothing is created in the tenant tables until the money is confirmed, so an abandoned
// checkout leaves no half-built company holding a name somebody else wants. This row is the
// only record in between: it carries what the visitor typed and the payment order it belongs
// to, and it is matched back by order id when Razorpay says the payment went through.
//
// Deliberately NOT tenant-scoped — there is no tenant yet.
const pendingSignupSchema = new mongoose.Schema(
  {
    companyName: { type: String, required: true, trim: true },
    adminName: { type: String, required: true, trim: true },
    adminEmail: { type: String, required: true, trim: true, lowercase: true },
    // Hashed the moment it arrives. A plain password sitting in a row that survives an
    // abandoned checkout is a password waiting to leak.
    passwordHash: { type: String, required: true },
    // The password as typed, kept ONLY so the welcome email can repeat it back, and wiped in
    // the same save that sends that email. It exists because the product asks for the password
    // to be in the email; the cost is that between checkout and completion — seconds normally,
    // up to the 24h TTL for an abandoned attempt — one row holds a readable password. Never
    // selected by default, never serialised, and never copied onto the User.
    passwordPlain: { type: String, select: false },
    plan: { type: mongoose.Schema.Types.ObjectId, ref: 'Plan', required: true },
    planName: { type: String, trim: true },
    // In paise, as Razorpay counts. Taken from the plan on the server, never from the browser.
    amount: { type: Number, required: true },
    currency: { type: String, default: 'INR' },

    orderId: { type: String, required: true, unique: true, index: true },
    paymentId: { type: String, trim: true },
    status: {
      type: String,
      enum: ['created', 'paid', 'completed', 'failed'],
      default: 'created',
      index: true,
    },
    // Set once the company exists, so a repeated webhook and a browser callback racing each
    // other cannot build the same company twice.
    organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization' },
    // Set while one caller (browser callback or webhook) is building the company, so the other
    // waits for it instead of building a second one. Cleared when the build ends.
    completingAt: { type: Date },
    failureReason: { type: String, trim: true },
  },
  { timestamps: true }
);

// An unpaid attempt is rubbish after a day; a paid one is kept, because it is the record of
// money taken and is what a support question would be answered from.
pendingSignupSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24, partialFilterExpression: { status: 'created' } }
);

pendingSignupSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.passwordHash;
    delete ret.passwordPlain;
    return ret;
  },
});

export const PendingSignup = mongoose.model('PendingSignup', pendingSignupSchema);
