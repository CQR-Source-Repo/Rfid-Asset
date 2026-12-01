const db = require('../db');

/** Location ids the user may see (already includes sub-locations); null = unrestricted. */
function allowedLocationIds(authz) {
  if (!authz || authz.isSuperAdmin || !authz.locationIds?.length) return null;
  return authz.locationIds;
}

/**
 * Flat location list with parent and type names.
 * Restricted to the user's location privileges when `authz` carries them.
 */
async function getLocationList(authz = null) {
  const allowedIds = allowedLocationIds(authz);
  let sql = `SELECT l.*, p.name AS parent_name, lt.name AS location_type_name
     FROM locations l
     LEFT JOIN locations p ON l.parent_id = p.id
     LEFT JOIN location_types lt ON l.location_type_id = lt.id`;
  const params = [];
  if (allowedIds) {
    sql += ` WHERE l.id IN (${allowedIds.map(() => '?').join(',')})`;
    params.push(...allowedIds);
  }
  sql += ' ORDER BY l.parent_id, l.name';
  const [rows] = await db.query(sql, params);
  return rows;
}

/**
 * Build nested tree from flat location rows.
 * A row whose parent is not in `items` (e.g. parent not allowed for the user) becomes a root.
 */
function buildLocationTree(items) {
  const ids = new Set(items.map((i) => i.id));
  const childrenOf = new Map();
  const roots = [];
  for (const item of items) {
    if (item.parent_id && ids.has(item.parent_id)) {
      if (!childrenOf.has(item.parent_id)) childrenOf.set(item.parent_id, []);
      childrenOf.get(item.parent_id).push(item);
    } else {
      roots.push(item);
    }
  }
  const build = (item) => ({
    ...item,
    children: (childrenOf.get(item.id) || []).map(build),
  });
  return roots.map(build);
}

/**
 * Single location with parent and type names.
 */
async function getLocationById(id) {
  const [rows] = await db.query(
    `SELECT l.*, p.name AS parent_name, lt.name AS location_type_name
     FROM locations l
     LEFT JOIN locations p ON l.parent_id = p.id
     LEFT JOIN location_types lt ON l.location_type_id = lt.id
     WHERE l.id = ?
     LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

/**
 * Locations as nested tree, restricted to the user's location privileges when `authz` has them.
 */
async function getLocationTree(authz = null) {
  const allowedIds = allowedLocationIds(authz);
  let sql = 'SELECT * FROM locations';
  const params = [];
  if (allowedIds) {
    sql += ` WHERE id IN (${allowedIds.map(() => '?').join(',')})`;
    params.push(...allowedIds);
  }
  sql += ' ORDER BY parent_id, name';
  const [rows] = await db.query(sql, params);
  return buildLocationTree(rows);
}

module.exports = {
  allowedLocationIds,
  getLocationList,
  getLocationTree,
  getLocationById,
  buildLocationTree,
};
