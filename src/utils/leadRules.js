import { ApiError } from './ApiError.js';
import { Comment } from '../models/Comment.js';

// Stages where a lead is still being worked, before it is converted.
export const OPEN_LEAD_STATUSES = ['new_query', 'in_progress', 'in_conversation'];

/**
 * A lead may not move to another stage (by hand, by a quote, or by a booking) until its
 * lead quality is marked: Qualified, Not Qualified or Not Answered. Converted trips and
 * closed leads are not checked.
 */
export function assertLeadQuality(query) {
  if (OPEN_LEAD_STATUSES.includes(query?.status) && !query?.leadQuality?.status) {
    throw ApiError.badRequest('Mark the lead quality first (Qualified, Not Qualified or Not Answered), then move this lead.');
  }
}

/** Every stage move needs a written comment, so the notes show who moved the lead and why. */
export function requireComment(text, what = 'move this lead') {
  const note = String(text || '').trim();
  if (note.length < 3) throw ApiError.badRequest(`Write a comment to ${what}.`);
  return note;
}

/** Saves the move and its comment in the lead's notes. */
export function noteOnLead(queryId, userId, body) {
  return Comment.create({ query: queryId, body, createdBy: userId });
}
