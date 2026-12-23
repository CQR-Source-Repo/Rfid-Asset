const {
  canModify,
  canDelete,
  canManageUsers,
  canManageRoles,
  hasPermission,
  hasTab,
  loadUserAuthz,
  deny,
} = require('../lib/userAuthz');

async function ensureAuthz(req) {
  if (req.authz) return req.authz;
  const userId = req.user?.id || req.auditUserId;
  if (!userId) return null;
  req.authz = await loadUserAuthz(userId);
  return req.authz;
}

function requireAuthzLoaded(req, res) {
  if (!req.authz) return deny(res, 'Authentication required', 401);
  return null;
}

/** Require asset|location|asset_type|location_type modify permission. */
function requireModify(resource) {
  return (req, res, next) => {
    const err = requireAuthzLoaded(req, res);
    if (err) return err;
    if (!canModify(req.authz, resource)) {
      return deny(res, `You do not have permission to modify ${resource.replace(/_/g, ' ')}s`);
    }
    return next();
  };
}

/** Require asset|location|asset_type|location_type delete permission. */
function requireDelete(resource) {
  return (req, res, next) => {
    const err = requireAuthzLoaded(req, res);
    if (err) return err;
    if (!canDelete(req.authz, resource)) {
      return deny(res, `You do not have permission to delete ${resource.replace(/_/g, ' ')}s`);
    }
    return next();
  };
}

/** User management follows the role permission, not a fixed profile type. */
function requireUserAdmin(req, res, next) {
  const err = requireAuthzLoaded(req, res);
  if (err) return err;
  if (!canManageUsers(req.authz)) {
    return deny(res, 'You do not have permission to manage users');
  }
  return next();
}

function requirePermission(permission) {
  return async (req, res, next) => {
    try {
      await ensureAuthz(req);
      const err = requireAuthzLoaded(req, res);
      if (err) return err;
      if (!hasPermission(req.authz, permission)) {
        return deny(res, 'You do not have permission for this action');
      }
      return next();
    } catch (e) {
      return next(e);
    }
  };
}

function requireTab(...tabs) {
  return async (req, res, next) => {
    try {
      await ensureAuthz(req);
      const err = requireAuthzLoaded(req, res);
      if (err) return err;
      if (tabs.some((tab) => hasTab(req.authz, tab))) return next();
      return deny(res, 'You do not have access to this page');
    } catch (e) {
      return next(e);
    }
  };
}

function requireRolesManage(req, res, next) {
  const err = requireAuthzLoaded(req, res);
  if (err) return err;
  if (!canManageRoles(req.authz)) {
    return deny(res, 'You do not have permission to manage roles');
  }
  return next();
}

module.exports = {
  requireModify,
  requireDelete,
  requireUserAdmin,
  requirePermission,
  requireTab,
  requireRolesManage,
};
