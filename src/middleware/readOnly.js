import { ApiError } from '../utils/ApiError.js';

// A read-only login ('viewer' role) can open every page it is given and read the whole team's
// data, but may not change anything: every request other than a read is refused here, before
// any controller runs. Its own sign-in and password change live under /auth, outside this guard.
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function readOnlyGuard(req, res, next) {
  if (req.user?.role === 'viewer' && !READS.has(req.method)) {
    return next(ApiError.forbidden('This is a read-only login: you can view everything but cannot make changes.'));
  }
  return next();
}
