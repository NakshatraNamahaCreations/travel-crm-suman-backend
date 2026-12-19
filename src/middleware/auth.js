import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { User } from '../models/User.js';
import { Organization } from '../models/Organization.js';
import { userCan } from '../config/permissions.js';
import { orgHasModule } from '../config/modules.js';

// Throws when a tenant organization must not be served. Shared by `protect`
// and the login flow so lockout applies to existing sessions and new logins
// alike.
//
// Lockout is deliberately MANUAL: a lapsed subscription does NOT cut access on
// its own. An expired client keeps working and keeps seeing the renewal banner
// until the platform owner suspends the company (isActive) or switches off its
// modules from the owner panel — so nobody is locked out of a live operation by
// a date rolling over.
export function assertOrgAccess(org) {
  if (!org || !org.isActive) {
    throw ApiError.forbidden('Your organization is suspended. Contact support.', 'ORG_SUSPENDED');
  }
}

// Verifies the Bearer token (or auth cookie) and attaches req.user.
// For tenant users the organization is loaded and verified (active +
// subscription not expired) on every request, so owner-side suspension takes
// effect immediately.
export const protect = asyncHandler(async (req, res, next) => {
  let token;
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    token = header.split(' ')[1];
  } else if (req.cookies?.token) {
    token = req.cookies.token;
  }

  if (!token) throw ApiError.unauthorized('Not authenticated');

  let decoded;
  try {
    decoded = jwt.verify(token, env.jwtSecret);
  } catch {
    throw ApiError.unauthorized('Invalid or expired token');
  }

  // No tenant context exists yet at this point, so this lookup is unscoped by
  // design; the _id filter is sufficient.
  const user = await User.findById(decoded.sub).select('+isActive');
  if (!user || !user.isActive) throw ApiError.unauthorized('Account not found or disabled');

  if (user.role !== 'owner') {
    // rolePermissions rides along: the 'can' guard below resolves every permission against
    // this company's own role policy, so it must be on the request already.
    const org = await Organization.findById(user.organization).select('isActive subscription rolePermissions');
    assertOrgAccess(org);
    req.organization = org;
    user.$locals.rolePermissions = org?.rolePermissions || null;
    req.organizationId = user.organization;
  }

  req.user = user;
  touchLastSeen(user);
  next();
});

// How stale lastSeenAt may get before a request refreshes it: one write per user per few
// minutes, not one per API call.
const SEEN_EVERY_MS = 3 * 60 * 1000;

/** Fire-and-forget: a failed stamp must never fail the request it rides on. */
function touchLastSeen(user) {
  const now = Date.now();
  if (user.lastSeenAt && now - new Date(user.lastSeenAt).getTime() < SEEN_EVERY_MS) return;
  user.lastSeenAt = new Date(now);
  User.updateOne({ _id: user._id }, { $set: { lastSeenAt: user.lastSeenAt } })
    .setOptions({ skipTenant: true })
    .catch(() => {});
}

// Restricts a route to one or more roles. Usage: authorize('admin', 'manager')
// Each check carries what it checks (_roles / _perm), so the approval gate can tell ahead of
// time that a request will be refused anyway and not ask an admin for a code for nothing.
export const authorize = (...roles) => {
  const check = (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(ApiError.forbidden(`Requires role: ${roles.join(' or ')}`));
    }
    next();
  };
  check._roles = roles;
  return check;
};

// Restricts a route to users holding a fine-grained permission key.
// Usage: can('payments.cancel'). Resolves role defaults + per-user overrides.
export const can = (key) => {
  const check = (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    if (!userCan(req.user, key, req.organization?.rolePermissions)) {
      return next(ApiError.forbidden(`You don't have permission to perform this action (${key})`));
    }
    next();
  };
  check._perm = key;
  return check;
};

// Lets a route through for the named roles, or for anyone else who has been given one of the
// permission keys (Users & Roles › tick). Without this, ticking "Lead Sources… Edit" for a sales
// user saved fine but every page behind it still said "Requires role: admin or manager".
// Usage: roleOrCan(['admin', 'manager'], 'leads.edit', 'leads.assign')
export const roleOrCan = (roles, ...keys) => {
  const check = (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    if (roles.includes(req.user.role)) return next();
    if (keys.some((k) => userCan(req.user, k, req.organization?.rolePermissions))) return next();
    return next(ApiError.forbidden("You don't have permission to open this"));
  };
  check._roles = roles;
  check._perm = keys.join('|');
  return check;
};

// Refuses a route when the caller's organization holds none of the modules
// that own it. Pass several keys for a route shared by modules (e.g. reports,
// served to both Trips and Bookings subscribers) — any one of them lets it
// through. The platform owner has no organization and is exempt.
// Usage: requireModule('accounting') / requireModule('trips', 'bookings')
export const requireModule =
  (...keys) =>
  (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    if (req.user.role === 'owner') return next();
    if (!keys.some((k) => orgHasModule(req.organization, k))) {
      return next(
        ApiError.forbidden(
          'This module is not included in your subscription plan. Contact support to upgrade.',
          'MODULE_NOT_IN_PLAN'
        )
      );
    }
    next();
  };
