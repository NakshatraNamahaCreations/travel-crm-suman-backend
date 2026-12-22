import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { Supplier } from '../models/Supplier.js';

// Supplier Marketplace sign-in, kept apart from the CRM's `protect`.
//
// Supplier tokens are signed with a secret DERIVED from JWT_SECRET, not JWT_SECRET itself, and
// carry typ 'supplier'. So:
//   - a supplier token sent to any CRM route fails `protect`'s jwt.verify (wrong secret) → 401;
//   - a CRM or owner token sent to /api/supplier/* fails here the same way.
// Supplier tokens travel only as a Bearer header — no cookie — because `protect` also reads
// the 'token' cookie and the two must never be mixed up.
const supplierSecret = () => `${env.jwtSecret}::supplier-marketplace`;

export function signSupplierToken(supplier) {
  return jwt.sign({ sub: supplier._id.toString(), typ: 'supplier' }, supplierSecret(), {
    expiresIn: env.jwtExpires,
  });
}

/** Why a supplier who is not approved cannot sign in — shared by login and every request. */
export function supplierAccessError(supplier) {
  if (!supplier) return ApiError.unauthorized('Account not found');
  if (supplier.status === 'pending') {
    return ApiError.forbidden('Your account is waiting for approval. We will email you once it is approved.', 'SUPPLIER_PENDING');
  }
  if (supplier.status === 'rejected') {
    const err = ApiError.forbidden(
      supplier.rejectionReason
        ? `Your application was not approved. Reason: ${supplier.rejectionReason}`
        : 'Your application was not approved.',
      'SUPPLIER_REJECTED'
    );
    err.details = { reason: supplier.rejectionReason || '' };
    return err;
  }
  if (supplier.status === 'blocked') {
    return ApiError.forbidden('Your account has been blocked. Please contact support.', 'SUPPLIER_BLOCKED');
  }
  return null;
}

// Verifies the supplier Bearer token and attaches req.supplier. Approval is re-checked on
// every request, so a block by the platform owner takes effect at once.
export const protectSupplier = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization;
  const token = header && header.startsWith('Bearer ') ? header.split(' ')[1] : null;
  if (!token) throw ApiError.unauthorized('Please sign in');

  let decoded;
  try {
    decoded = jwt.verify(token, supplierSecret());
  } catch {
    throw ApiError.unauthorized('Your sign-in has expired. Please sign in again.');
  }
  if (decoded.typ !== 'supplier') throw ApiError.unauthorized('Please sign in');

  const supplier = await Supplier.findById(decoded.sub);
  if (!supplier) throw ApiError.unauthorized('Account not found');
  if (supplier.passwordChangedAt && decoded.iat * 1000 < supplier.passwordChangedAt.getTime() - 1000) {
    throw ApiError.unauthorized('Your password was changed. Please sign in again.');
  }
  const denied = supplierAccessError(supplier);
  if (denied) throw denied;

  req.supplier = supplier;
  next();
});
