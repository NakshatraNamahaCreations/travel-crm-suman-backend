import { Comment } from '../models/Comment.js';
import { ApiError } from './ApiError.js';
import { OPEN_LEAD_STATUSES } from './leadRules.js';

// A follow-up is an actionable comment (task) with a due date that is not resolved yet.
// Every open lead (New Query, In Conversation, In Progress) must keep one, so nobody
// forgets to call the guest back: a stage move into an open stage asks for it, and closing
// the last follow-up of an open lead asks for the next one.

export const PENDING_FOLLOW_UP = { isActionable: true, isResolved: false, dueDate: { $ne: null } };

export const isOpenLead = (query) => OPEN_LEAD_STATUSES.includes(query?.status);

/** The follow-up date sent by the panel, or a clear error. A minute of slack for clocks. */
export function parseFollowUpDate(value) {
  const d = value ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime()) || d.getTime() < Date.now() - 60 * 1000) {
    throw ApiError.badRequest('Choose the next follow-up date and time (now or later).');
  }
  return d;
}

/** True when the lead already has a follow-up waiting (optionally not counting one task). */
export async function hasPendingFollowUp(queryId, exceptId = null) {
  const filter = { query: queryId, ...PENDING_FOLLOW_UP };
  if (exceptId) filter._id = { $ne: exceptId };
  return !!(await Comment.exists(filter));
}

/** Creates the next follow-up task, assigned to the lead's sales person by default. */
export function createFollowUp({ queryId, userId, assignTo, dueDate, body }) {
  return Comment.create({
    query: queryId,
    body: String(body || '').trim() || 'Follow up with the guest',
    isActionable: true,
    dueDate,
    assignedTo: assignTo || userId,
    createdBy: userId,
  });
}
