export function isSuperAdmin(user) {
  return Boolean(user?.is_super_admin || user?.profile_type === 'super_admin');
}

const LEGACY_ADMIN_TABS = [
  'dashboard', 'assets', 'asset_types', 'locations', 'unassigned_tags', 'users',
  'movements', 'rules_alerts', 'import', 'handheld_devices', 'reports', 'audit_log', 'depreciation',
];
const LEGACY_NORMAL_TABS = LEGACY_ADMIN_TABS.filter(
  (key) => !['import', 'handheld_devices', 'audit_log'].includes(key)
);

export function canTab(user, tab) {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;
  if (Array.isArray(user.visible_tabs)) return user.visible_tabs.includes(tab);
  const legacy = user.profile_type === 'admin' ? LEGACY_ADMIN_TABS : LEGACY_NORMAL_TABS;
  return legacy.includes(tab);
}

export function canPerm(user, permission) {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;
  return Boolean(user.permissions?.[permission]);
}

export function canManageUsers(user) {
  return isSuperAdmin(user) || canPerm(user, 'users_manage');
}

export function canAnySettings(user) {
  return ['settings_profile', 'settings_license', 'settings_tag_types', 'settings_vendors']
    .some((tab) => canTab(user, tab));
}

export const TAB_PATHS = [
  ['dashboard', '/'],
  ['assets', '/assets'],
  ['asset_types', '/asset-types'],
  ['locations', '/locations'],
  ['unassigned_tags', '/unassigned-tags'],
  ['users', '/users'],
  ['roles', '/roles'],
  ['movements', '/movements'],
  ['rules_alerts', '/rules-alerts'],
  ['import', '/import'],
  ['handheld_devices', '/handheld-devices'],
  ['reports', '/reports'],
  ['audit_log', '/audit-log'],
  ['depreciation', '/depreciation'],
  ['settings_profile', '/settings/profile'],
  ['settings_license', '/settings/license'],
  ['settings_tag_types', '/settings'],
  ['settings_vendors', '/settings/vendors'],
];

export function firstAllowedPath(user) {
  const hit = TAB_PATHS.find(([tab]) => canTab(user, tab));
  return hit ? hit[1] : '/users';
}
