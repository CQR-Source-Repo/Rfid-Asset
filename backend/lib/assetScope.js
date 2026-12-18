/**
 * User asset visibility scope (location, asset type, attribute filters).
 * Matches GET /api/assets privilege behavior.
 */

const db = require('../db');

function parsePriv(val) {
  if (!val) return null;
  if (Array.isArray(val)) return val.length ? val : null;
  try {
    const p = JSON.parse(val);
    return p && p.length ? p : null;
  } catch {
    return null;
  }
}

function parseAssetPrivileges(val) {
  if (!val) return null;
  try {
    const ap = typeof val === 'string' ? JSON.parse(val) : val;
    if (!ap || !Array.isArray(ap) || !ap.length) return null;
    return ap.map((entry) => ({
      attribute_id: entry.attribute_id,
      attribute_name: entry.attribute_name,
      value: entry.value != null ? String(entry.value).trim() : '',
    })).filter((e) => e.attribute_name); // value is optional ('' = attribute granted, any value)
  } catch {
    return null;
  }
}

/**
 * Group attribute privilege entries by attribute name.
 * Values for the same attribute are OR-ed; different attributes are AND-ed.
 * @returns {Array<{ attribute_name: string, values: string[] }>}
 */
function groupAttrFilters(attrFilters) {
  const groups = new Map();
  // Entries without a value grant the attribute for any value, so they add no value filter.
  const anyValue = new Set(
    (attrFilters || [])
      .filter((f) => f.attribute_name && !(f.value != null && String(f.value).trim()))
      .map((f) => String(f.attribute_name).trim().toLowerCase())
  );
  for (const f of attrFilters || []) {
    const name = String(f.attribute_name || '').trim();
    const value = f.value != null ? String(f.value).trim() : '';
    if (!name || !value) continue;
    const key = name.toLowerCase();
    if (anyValue.has(key)) continue;
    if (!groups.has(key)) groups.set(key, { attribute_name: name, values: [] });
    const g = groups.get(key);
    if (!g.values.some((v) => v.toLowerCase() === value.toLowerCase())) g.values.push(value);
  }
  return [...groups.values()];
}

/** One EXISTS condition per attribute (values matched with IN, case-insensitive). */
function buildAttrFilterConditions(attrFilters, alias = 'a') {
  const conditions = [];
  const params = [];
  for (const g of groupAttrFilters(attrFilters)) {
    conditions.push(`EXISTS (
        SELECT 1 FROM asset_attribute_values aav
        JOIN asset_type_attributes ata ON aav.attribute_id = ata.id
        WHERE aav.asset_id = ${alias}.id
          AND LOWER(ata.name) = LOWER(?)
          AND LOWER(aav.value) IN (${g.values.map(() => 'LOWER(?)').join(',')})
      )`);
    params.push(g.attribute_name, ...g.values);
  }
  return { conditions, params };
}

/** Names allowed when user has asset_privileges; null = no restriction. */
function getPrivilegedAttributeNameSet(authz) {
  if (!authz?.attrFilters?.length) return null;
  return new Set(
    authz.attrFilters
      .map((f) => String(f.attribute_name || '').trim().toLowerCase())
      .filter(Boolean)
  );
}

function filterAttributesByPrivilege(rows, authz) {
  const allowed = getPrivilegedAttributeNameSet(authz);
  if (!allowed) return rows;
  return (rows || []).filter((row) =>
    allowed.has(String(row.name || '').trim().toLowerCase())
  );
}

function deviceAllowsAttribute(device, name) {
  if (!device?.attributeNames) return true;
  return device.attributeNames.has(String(name || '').trim().toLowerCase());
}

/**
 * Android: keep only rows whose attribute `name` is a display field of the device
 * (Handheld Devices mapping). Empty mapping = nothing shown.
 */
function filterAttributesByDevice(rows, device) {
  if (!device?.attributeNames) return rows;
  return (rows || []).filter((row) => deviceAllowsAttribute(device, row.name));
}

/** Same as filterAttributesByDevice for assets that carry an embedded `attributes` array. */
function filterEmbeddedAttributesByDevice(assetRows, device) {
  if (!device?.attributeNames || !assetRows?.length) return;
  for (const asset of assetRows) {
    if (Array.isArray(asset.attributes)) {
      asset.attributes = filterAttributesByDevice(asset.attributes, device);
    }
  }
}

function filterEmbeddedAssetAttributes(assetRows, authz) {
  const allowed = getPrivilegedAttributeNameSet(authz);
  if (!allowed || !assetRows?.length) return;
  for (const asset of assetRows) {
    if (Array.isArray(asset.attributes)) {
      asset.attributes = asset.attributes.filter((attr) =>
        allowed.has(String(attr.name || '').trim().toLowerCase())
      );
    }
  }
}

async function expandWithSubLocations(ids) {
  if (!ids || !ids.length) return ids;
  const [all] = await db.query('SELECT id, parent_id FROM locations');
  const result = new Set(ids.map(Number));
  const addChildren = (pid) => {
    all.filter((l) => l.parent_id === pid).forEach((l) => {
      if (!result.has(l.id)) {
        result.add(l.id);
        addChildren(l.id);
      }
    });
  };
  ids.forEach((id) => addChildren(Number(id)));
  return [...result];
}

/** Include selected asset types plus all descendant types (same idea as locations). */
async function expandWithSubAssetTypes(ids) {
  if (!ids || !ids.length) return ids;
  const [all] = await db.query('SELECT id, parent_id FROM asset_types');
  const result = new Set(ids.map(Number).filter((n) => Number.isFinite(n)));
  const addChildren = (pid) => {
    all.filter((t) => t.parent_id === pid).forEach((t) => {
      if (!result.has(t.id)) {
        result.add(t.id);
        addChildren(t.id);
      }
    });
  };
  [...result].forEach((id) => addChildren(id));
  return [...result];
}

/**
 * SQL conditions on an assets row alias (default `a`).
 * @param {{ locationIds?: number[]|null, typeIds?: number[]|null, attrFilters?: object[]|null, alias?: string, skip?: Set<string> }} scope
 */
function buildAssetWhereClause(scope = {}) {
  const alias = scope.alias || 'a';
  const skip = scope.skip || new Set();
  const conditions = [];
  const params = [];

  if (!skip.has('location') && scope.locationIds?.length) {
    conditions.push(
      `${alias}.current_location_id IN (${scope.locationIds.map(() => '?').join(',')})`
    );
    params.push(...scope.locationIds);
  }
  if (!skip.has('type') && scope.typeIds?.length) {
    conditions.push(`${alias}.asset_type_id IN (${scope.typeIds.map(() => '?').join(',')})`);
    params.push(...scope.typeIds);
  }
  if (!skip.has('attr') && scope.attrFilters?.length) {
    const attr = buildAttrFilterConditions(scope.attrFilters, alias);
    conditions.push(...attr.conditions);
    params.push(...attr.params);
  }

  const sql = conditions.length ? conditions.join(' AND ') : '';
  return { sql, params, active: conditions.length > 0 };
}

module.exports = {
  parsePriv,
  parseAssetPrivileges,
  groupAttrFilters,
  buildAttrFilterConditions,
  expandWithSubLocations,
  expandWithSubAssetTypes,
  buildAssetWhereClause,
  getPrivilegedAttributeNameSet,
  filterAttributesByPrivilege,
  filterEmbeddedAssetAttributes,
  deviceAllowsAttribute,
  filterAttributesByDevice,
  filterEmbeddedAttributesByDevice,
};
