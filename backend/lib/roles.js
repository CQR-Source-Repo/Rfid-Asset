const db = require('../db');
const {
  TAB_KEYS,
  PERMISSION_KEYS,
  allPermissions,
  normalizeTabs,
  normalizePermissions,
  parseJson,
  profileTypeForRole,
} = require('./roleCatalog');

function fullAccess() {
  return {
    visibleTabs: [...TAB_KEYS],
    permissions: allPermissions(true),
  };
}

function accessFromRole(role) {
  if (!role) {
    return { visibleTabs: [], permissions: allPermissions(false) };
  }
  if (role.is_super_admin || role.role_key === 'super_admin') return fullAccess();
  return {
    visibleTabs: normalizeTabs(parseJson(role.visible_tabs, [])),
    permissions: normalizePermissions(parseJson(role.permissions, {})),
  };
}

function serializeRole(row) {
  if (!row) return null;
  const access = accessFromRole(row);
  return {
    id: row.id,
    name: row.name,
    role_key: row.role_key,
    is_system: Boolean(row.is_system),
    is_super_admin: Boolean(row.is_super_admin),
    permissions: access.permissions,
    visible_tabs: access.visibleTabs,
    user_count: row.user_count != null ? Number(row.user_count) : undefined,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function getRoleById(roleId, conn = db) {
  if (!roleId) return null;
  try {
    const [rows] = await conn.query('SELECT * FROM roles WHERE id = ? LIMIT 1', [roleId]);
    return rows[0] || null;
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return null;
    throw err;
  }
}

async function getRoleByKey(roleKey, conn = db) {
  try {
    const [rows] = await conn.query('SELECT * FROM roles WHERE role_key = ? LIMIT 1', [roleKey]);
    return rows[0] || null;
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return null;
    throw err;
  }
}

async function resolveRoleForUser(user, conn = db) {
  if (user?.role_id) {
    const role = await getRoleById(user.role_id, conn);
    if (role) return role;
  }
  const key = user?.profile_type === 'super_admin'
    ? 'super_admin'
    : user?.profile_type === 'admin'
      ? 'admin'
      : 'normal';
  try {
    return await getRoleByKey(key, conn);
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return null;
    throw err;
  }
}

function flagsFromPermissions(permissions, isSuperAdmin) {
  const p = isSuperAdmin ? allPermissions(true) : permissions;
  return {
    location_can_modify: Boolean(p.locations_modify),
    location_can_delete: Boolean(p.locations_delete),
    location_type_can_modify: Boolean(p.location_types_modify),
    location_type_can_delete: Boolean(p.location_types_delete),
    asset_type_can_modify: Boolean(p.asset_types_modify),
    asset_type_can_delete: Boolean(p.asset_types_delete),
    asset_can_modify: Boolean(p.assets_modify),
    asset_can_delete: Boolean(p.assets_delete),
  };
}

function hasPermission(authz, key) {
  if (!authz) return false;
  if (authz.isSuperAdmin) return true;
  return Boolean(authz.permissions?.[key]);
}

function hasTab(authz, key) {
  if (!authz) return false;
  if (authz.isSuperAdmin) return true;
  return Array.isArray(authz.visibleTabs) && authz.visibleTabs.includes(key);
}

module.exports = {
  fullAccess,
  accessFromRole,
  serializeRole,
  getRoleById,
  getRoleByKey,
  resolveRoleForUser,
  flagsFromPermissions,
  hasPermission,
  hasTab,
  profileTypeForRole,
  PERMISSION_KEYS,
};
