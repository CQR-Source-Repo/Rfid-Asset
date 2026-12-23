/** Tabs and action permissions that a role can grant. Super Admin always receives every item. */

const TABS = [
  { key: 'dashboard', label: 'Dashboard', group: 'Main' },
  { key: 'assets', label: 'Assets', group: 'Manage' },
  { key: 'asset_types', label: 'Asset Types', group: 'Manage' },
  { key: 'locations', label: 'Locations', group: 'Manage' },
  { key: 'unassigned_tags', label: 'Unassigned Tags', group: 'Manage' },
  { key: 'users', label: 'Users', group: 'Manage' },
  { key: 'roles', label: 'Roles', group: 'Manage' },
  { key: 'movements', label: 'Trace History', group: 'Tracking' },
  { key: 'rules_alerts', label: 'Rules & Alerts', group: 'Tracking' },
  { key: 'import', label: 'Import', group: 'Import Manager' },
  { key: 'handheld_devices', label: 'Reader Setup', group: 'Mobile Readers' },
  { key: 'reports', label: 'Reports', group: 'Reports' },
  { key: 'audit_log', label: 'User Audit Log', group: 'Reports' },
  { key: 'depreciation', label: 'Depreciation', group: 'Finance' },
  { key: 'settings_profile', label: 'Settings · Profile', group: 'Settings' },
  { key: 'settings_license', label: 'Settings · License', group: 'Settings' },
  { key: 'settings_tag_types', label: 'Settings · Tag Management', group: 'Settings' },
  { key: 'settings_vendors', label: 'Settings · Vendors', group: 'Settings' },
];

const PERMISSIONS = [
  { key: 'assets_modify', label: 'Modify assets', group: 'Assets' },
  { key: 'assets_delete', label: 'Delete assets', group: 'Assets' },
  { key: 'asset_types_modify', label: 'Modify asset types', group: 'Asset Types' },
  { key: 'asset_types_delete', label: 'Delete asset types', group: 'Asset Types' },
  { key: 'locations_modify', label: 'Modify locations', group: 'Locations' },
  { key: 'locations_delete', label: 'Delete locations', group: 'Locations' },
  { key: 'location_types_modify', label: 'Modify location types', group: 'Locations' },
  { key: 'location_types_delete', label: 'Delete location types', group: 'Locations' },
  { key: 'users_manage', label: 'Manage users', group: 'Administration' },
  { key: 'roles_manage', label: 'Manage roles', group: 'Administration' },
  { key: 'import_run', label: 'Run import', group: 'Import' },
  { key: 'readers_manage', label: 'Manage reader setup', group: 'Readers' },
  { key: 'license_issue', label: 'Issue or revoke reader licenses', group: 'Readers' },
  { key: 'rules_manage', label: 'Manage rules and alerts', group: 'Tracking' },
  { key: 'depreciation_manage', label: 'Manage depreciation', group: 'Finance' },
  { key: 'settings_manage', label: 'Change profile, idle time, and license limits', group: 'Settings' },
  { key: 'tag_types_manage', label: 'Manage tag types', group: 'Settings' },
  { key: 'vendors_manage', label: 'Manage vendors', group: 'Settings' },
];

const TAB_KEYS = TABS.map((t) => t.key);
const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

const ADMIN_TABS = TAB_KEYS.filter((key) => key !== 'roles' && !key.startsWith('settings_'));
const NORMAL_TABS = ADMIN_TABS.filter((key) => !['import', 'handheld_devices', 'audit_log'].includes(key));

const ADMIN_PERMISSIONS = [
  'assets_modify', 'assets_delete',
  'asset_types_modify', 'asset_types_delete',
  'locations_modify', 'locations_delete',
  'location_types_modify', 'location_types_delete',
  'import_run', 'readers_manage', 'rules_manage', 'depreciation_manage',
];

function allPermissions(enabled) {
  const out = {};
  for (const key of PERMISSION_KEYS) out[key] = Boolean(enabled);
  return out;
}

function permissionsFromList(keys) {
  const set = new Set(keys || []);
  const out = {};
  for (const key of PERMISSION_KEYS) out[key] = set.has(key);
  return out;
}

function normalizeTabs(input) {
  const allowed = new Set(TAB_KEYS);
  const list = Array.isArray(input) ? input : [];
  return TAB_KEYS.filter((key) => list.includes(key) && allowed.has(key));
}

function normalizePermissions(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const out = {};
  for (const key of PERMISSION_KEYS) out[key] = src[key] === true || src[key] === 1 || src[key] === '1';
  return out;
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

const SYSTEM_ROLES = [
  {
    role_key: 'super_admin',
    name: 'Super Administrator',
    is_system: 1,
    is_super_admin: 1,
    visible_tabs: TAB_KEYS,
    permissions: allPermissions(true),
  },
  {
    role_key: 'admin',
    name: 'Administrator',
    is_system: 1,
    is_super_admin: 0,
    visible_tabs: ADMIN_TABS,
    permissions: permissionsFromList(ADMIN_PERMISSIONS),
  },
  {
    role_key: 'normal',
    name: 'Normal',
    is_system: 1,
    is_super_admin: 0,
    visible_tabs: NORMAL_TABS,
    permissions: allPermissions(false),
  },
];

function profileTypeForRole(role) {
  if (!role) return 'normal';
  if (role.is_super_admin || role.role_key === 'super_admin') return 'super_admin';
  if (role.role_key === 'admin') return 'admin';
  if (role.role_key === 'normal') return 'normal';
  const perms = normalizePermissions(parseJson(role.permissions, {}));
  const writes = [
    'assets_modify', 'asset_types_modify', 'locations_modify', 'location_types_modify',
    'users_manage', 'roles_manage', 'import_run', 'readers_manage', 'rules_manage',
    'depreciation_manage', 'settings_manage', 'tag_types_manage', 'vendors_manage',
  ];
  return writes.some((key) => perms[key]) ? 'admin' : 'normal';
}

module.exports = {
  TABS,
  PERMISSIONS,
  TAB_KEYS,
  PERMISSION_KEYS,
  SYSTEM_ROLES,
  allPermissions,
  permissionsFromList,
  normalizeTabs,
  normalizePermissions,
  parseJson,
  profileTypeForRole,
};
