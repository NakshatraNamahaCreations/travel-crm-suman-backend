// Pipeline stages — order + labels mirror the Trips sidebar tabs.
export const QUERY_STATUSES = [
  { value: 'new_query', label: 'New Query' },
  // The team talked to the guest but they stopped replying. The lead is still being worked
  // (calls, WhatsApp) before anyone gives up on it as a Dead Lead. In and out with a comment.
  { value: 'in_conversation', label: 'In Conversation' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'converted', label: 'Converted' },
  { value: 'on_trip', label: 'On Trip' },
  { value: 'past', label: 'Past Trips' },
  { value: 'canceled', label: 'Canceled' },
  { value: 'dropped', label: 'Dropped' },
  // Leads whose guest never answered or is not interested. Kept out of New Query so the team
  // sees only live leads; moved here (and back) only from inside the lead, with a comment.
  { value: 'dead', label: 'Dead Leads' },
];

export const QUERY_STATUS_VALUES = QUERY_STATUSES.map((s) => s.value);

// Why a lead was moved to Dead Leads.
export const DEAD_REASONS = [
  { value: 'not_answered', label: 'Not Answered' },
  { value: 'not_interested', label: 'Not Interested' },
];
export const DEAD_REASON_VALUES = DEAD_REASONS.map((r) => r.value);

// Stages a query is considered "open/active" in (used for default list + counts).
export const ACTIVE_STATUSES = ['new_query', 'in_progress'];
