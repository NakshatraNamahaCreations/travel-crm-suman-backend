import mongoose from 'mongoose';
import { tenantPlugin } from '../tenant/tenantPlugin.js';

const tagSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, lowercase: true },
    color: { type: String, default: '#64748b' },
  },
  { timestamps: true }
);

tagSchema.plugin(tenantPlugin);
tagSchema.index({ organization: 1, name: 1 }, { unique: true });

// Stored lower-case, shown with a capital.
//
// The lower-casing above is not cosmetic: it is what makes the unique index a real guard, so
// one agency cannot end up with "Budget", "budget" and "BUDGET" as three separate tags nobody
// can filter by. But a tag column reading "budget family honeymoon" looks like a mistake, so
// the capital goes on here, at the point the tag leaves the server — once, rather than at
// every chip, dropdown and export that has to draw one.
const capitalise = (doc, ret) => {
  if (typeof ret.name === 'string' && ret.name) ret.name = ret.name[0].toUpperCase() + ret.name.slice(1);
  return ret;
};
tagSchema.set('toJSON', { virtuals: true, transform: capitalise });
// toObject as well: a created query answers with `populated.toObject()`, and a tag that
// arrives capitalised from the list but lower-case from the save reads as a bug.
tagSchema.set('toObject', { virtuals: true, transform: capitalise });

export const Tag = mongoose.model('Tag', tagSchema);
