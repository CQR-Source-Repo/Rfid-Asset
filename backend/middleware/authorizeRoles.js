const { loadUserAuthz } = require('../lib/userAuthz');

/**
 * Role guard. Use after verifyToken.
 * super_admin matches the Super Administrator role. admin matches Administrator
 * and any custom role whose saved profile type is admin.
 */
function authorizeRoles(...allowedRoles) {
  const allowed = new Set(allowedRoles);

  return async function roleGuard(req, res, next) {
    try {
      if (!req.user) {
        return res.status(401).json({
          status: false,
          message: 'Authentication required',
        });
      }

      if (!req.authz && req.user.id) {
        req.authz = await loadUserAuthz(req.user.id);
      }

      const isSuper = Boolean(req.authz?.isSuperAdmin);
      const profileType = req.authz?.profileType || req.user.profile_type;
      const ok = (allowed.has('super_admin') && isSuper)
        || (allowed.has('admin') && (isSuper || profileType === 'admin'))
        || (allowed.has('normal') && profileType === 'normal')
        || allowed.has(profileType);

      if (!ok) {
        return res.status(403).json({
          status: false,
          message: 'Insufficient permissions for this resource',
        });
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = authorizeRoles;
