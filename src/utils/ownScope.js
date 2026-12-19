import { SUPER_ROLES, userCan } from '../config/permissions.js';

// Data visibility: admins/managers (and the platform owner) see the whole
// organization; every other role sees only records they own or created.
const runsCompany = (user) => !user || user.role === 'owner' || SUPER_ROLES.includes(user.role);
// The company's saved role lists, put on the user by the auth middleware.
const policyOf = (user) => user?.$locals?.rolePermissions || null;

// Admins/managers, and anyone given "Whole team data" (marketing by default), read everything.
export const seesAll = (user) => runsCompany(user) || userCan(user, 'data.view_all', policyOf(user));

/**
 * May this person change this lead (status, quality, messages)? Their own leads always; other
 * people's leads only with Trips › Edit — so a read-only viewer of the whole team cannot.
 */
export function canChangeLead(user, lead) {
  if (runsCompany(user)) return true;
  const mine = [lead?.owner, lead?.createdBy].some((v) => v && String(v._id || v) === String(user._id));
  return mine || userCan(user, 'trips.edit', policyOf(user));
}

// Mongo filter limiting a collection to the caller's own records.
// Returns {} for privileged roles. `fields` lists the ownership fields the
// collection actually has.
export function ownScope(user, fields = ['owner', 'createdBy']) {
  if (seesAll(user)) return {};
  const or = fields.map((f) => ({ [f]: user._id }));
  return or.length === 1 ? or[0] : { $or: or };
}

// Merges the scope into an existing filter without clobbering a $or the
// filter already uses (e.g. for search).
export function applyScope(filter, scope) {
  if (!scope || !Object.keys(scope).length) return filter;
  return { $and: [filter, scope] };
}
