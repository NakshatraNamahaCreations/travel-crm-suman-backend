// What each staff role may do in THIS company.
//
// The permission lists used to be fixed in code, so every agency got the same idea of what
// "sales" means. One wants its sales staff raising invoices; another wants operations kept out
// of master data. The lists are now the company's to set, and the built-in ones are only the
// starting point.

import { Router } from 'express';
import { protect, can } from '../middleware/auth.js';
import { Organization } from '../models/Organization.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { ok } from '../utils/apiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import {
  ALL_PERMISSIONS,
  ROLE_DEFAULTS,
  SUPER_ROLES,
  roleDefaults,
} from '../config/permissions.js';

const router = Router();
router.use(protect);

// Admin and manager are always everything. They are still listed — leaving them out of the
// screen only raises the question of where they went — but locked, with every box ticked and
// nothing to save.
const EDITABLE_ROLES = Object.keys(ROLE_DEFAULTS);
const ALL_ROLES = [...SUPER_ROLES, ...EDITABLE_ROLES];

const readPolicy = (org) => {
  const m = org?.rolePermissions;
  if (!m) return {};
  return typeof m.get === 'function' ? Object.fromEntries(m) : { ...m };
};

// GET /api/role-permissions — the effective list per role, plus what the built-ins say, so the
// screen can show "Reset to default" honestly.
router.get('/', asyncHandler(async (req, res) => {
  const org = await Organization.findById(req.organizationId).select('rolePermissions').lean();
  const saved = readPolicy(org);

  return ok(res, {
    roles: ALL_ROLES.map((role) => {
      const locked = SUPER_ROLES.includes(role);
      return {
        role,
        permissions: roleDefaults(role, saved),
        // True once this company has saved its own list — the screen says "customised" rather
        // than leaving an agency guessing whether it ever changed anything.
        customised: !locked && Array.isArray(saved[role]),
        builtIn: locked ? ALL_PERMISSIONS : (ROLE_DEFAULTS[role] || []),
        // Shown but not editable: a policy that can take Settings away from an admin can lock
        // the whole company out of its own account.
        locked,
      };
    }),
    superRoles: SUPER_ROLES,
    allPermissions: ALL_PERMISSIONS,
  });
}));

// PUT /api/role-permissions — save one role's list, or clear it back to the built-in.
router.put('/', can('users.edit'), asyncHandler(async (req, res) => {
  const { role, permissions } = req.body || {};

  if (!EDITABLE_ROLES.includes(role)) {
    throw ApiError.badRequest(
      SUPER_ROLES.includes(role)
        ? `${role} always has every permission and cannot be restricted — that is what keeps a company from locking itself out.`
        : `Unknown role: ${role}`
    );
  }

  const org = await Organization.findById(req.organizationId).select('rolePermissions');
  if (!org) throw ApiError.notFound('Organization not found');
  if (!org.rolePermissions) org.rolePermissions = new Map();

  if (permissions === null) {
    // Back to the built-in list rather than an empty one: a role with nothing at all is almost
    // never what "reset" means to the person clicking it.
    org.rolePermissions.delete(role);
  } else {
    if (!Array.isArray(permissions)) throw ApiError.badRequest('permissions must be a list');
    // Unknown keys are dropped rather than rejected: a browser left open across a deploy that
    // removed a permission should still be able to save the rest.
    org.rolePermissions.set(role, [...new Set(permissions.filter((k) => ALL_PERMISSIONS.includes(k)))]);
  }
  org.markModified('rolePermissions');
  await org.save();

  const saved = readPolicy(org);
  return ok(res, { role, permissions: roleDefaults(role, saved), customised: Array.isArray(saved[role]) });
}));

export default router;
