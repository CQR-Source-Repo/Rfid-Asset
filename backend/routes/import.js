const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');

/** One import file / request may contain at most 1,00,000 data rows. */
const IMPORT_MAX_ROWS = 100000;

router.use((req, res, next) => {
  const rows = req.body?.rows;
  if (Array.isArray(rows) && rows.length > IMPORT_MAX_ROWS) {
    return res.status(400).json({
      message: `Import is limited to ${IMPORT_MAX_ROWS.toLocaleString('en-IN')} rows per file.`,
    });
  }
  next();
});
const { executeAssetsImport } = require('../services/assetImportExecute');
const { normalizeRfidTag, isValidRfidTag, validateOptionalRfidTag } = require('../lib/rfidMovements');
const {
  chunkArray,
  buildNameMap,
  buildIdMap,
  buildAssetCodeMap,
  buildRfidMap,
  markImportRowDuplicates,
  markAssetTypeNameDuplicatesInFile,
  normalizeImportDate,
  findInNameMap,
  resolveMasterIdFromMaps,
  slimAssetPreviewRow,
  slimLocationPreviewRow,
  slimAssetTypePreviewRow,
  withTransaction,
  parseListAttributeCell,
  listAttributeCellErrors,
  mergeListOptionValues,
  ensureAttributeListOptions,
  applyListAttributeDefault,
} = require('../lib/importHelpers');
const {
  normalizeName,
  nameKey,
  generatedName,
  stripParentPrefix,
  planLocationName,
  loadLocationRows,
  withLocationNameLock,
} = require('../services/locationNameService');
const { requireModify, requireTab, requirePermission } = require('../middleware/requireAuthz');

// Import Manager follows the role tab and import permission.
router.use(requireTab('import'));
router.use(requirePermission('import_run'));

const VALID_ASSET_STATUSES = new Set(['active', 'inactive', 'maintenance']);

function findBestMatch(name, list) {
  return findInNameMap(name, buildNameMap(list));
}

function normalizeStatus(raw) {
  const s = (raw || 'active').toString().trim().toLowerCase();
  return VALID_ASSET_STATUSES.has(s) ? s : null;
}

function trimImportCell(value) {
  if (value == null || value === '') return '';
  return String(value).trim();
}

const ASSET_SERIAL_ATTRIBUTE = 'Asset Serial';

/** A separate serial column is kept as the "Asset Serial" attribute; Asset ID is the serial. */
function foldSerialIntoAttributes(row) {
  const serial = trimImportCell(row.asset_serial);
  const { asset_serial: _drop, ...rest } = row;
  if (!serial) return rest;
  const attributes = { ...(row.attributes || {}) };
  const hasSerialAttr = Object.keys(attributes).some(
    (k) => k.trim().toLowerCase() === ASSET_SERIAL_ATTRIBUTE.toLowerCase()
  );
  if (hasSerialAttr) return rest;
  attributes[ASSET_SERIAL_ATTRIBUTE] = serial;
  return {
    ...rest,
    attributes,
    attrTypes: { ...(row.attrTypes || {}), [ASSET_SERIAL_ATTRIBUTE]: 'string' },
  };
}

function normalizeAssetImportRow(row) {
  if (!row || typeof row !== 'object') return row;
  const base = foldSerialIntoAttributes(row);
  return {
    ...base,
    asset_code: trimImportCell(row.asset_code),
    name: trimImportCell(row.name),
    rfid_tag: normalizeRfidTag(row.rfid_tag),
    asset_type: trimImportCell(row.asset_type),
    location: trimImportCell(row.location),
    tag_type: trimImportCell(row.tag_type),
    vendor: trimImportCell(row.vendor),
    status: trimImportCell(row.status),
    description: trimImportCell(row.description),
  };
}

function collectMissingNames(rows, nameKey, nameMap) {
  const missing = new Set();
  rows.forEach((row) => {
    const normalized = normalizeAssetImportRow(row);
    const name = (normalized[nameKey] || '').trim();
    if (!name) return;
    if (!findInNameMap(name, nameMap)) missing.add(name);
  });
  return [...missing];
}

/** Parent types referenced in the file but not in DB and not imported as their own row. */
function collectMissingParentTypeNames(rows, nameMap) {
  const namesInFile = new Set(
    rows.map((row) => (row.name || '').trim().toLowerCase()).filter(Boolean)
  );
  const missing = new Set();
  rows.forEach((row) => {
    const parent = (row.parent_name || '').trim();
    if (!parent) return;
    if (findInNameMap(parent, nameMap)) return;
    if (namesInFile.has(parent.toLowerCase())) return;
    missing.add(parent);
  });
  return [...missing];
}

async function bulkInsertIgnoreNames(conn, table, names, description = null) {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  if (!unique.length) return 0;
  let created = 0;
  for (const batch of chunkArray(unique, 150)) {
    if (table === 'asset_types') {
      const placeholders = batch.map(() => '(?, ?)').join(',');
      const vals = batch.flatMap((n) => [n, description || null]);
      const [r] = await conn.query(
        `INSERT IGNORE INTO asset_types (name, description) VALUES ${placeholders}`,
        vals
      );
      created += r.affectedRows || 0;
    } else if (table === 'locations') {
      const placeholders = batch.map(() => '(?)').join(',');
      const [r] = await conn.query(`INSERT IGNORE INTO locations (name) VALUES ${placeholders}`, batch);
      created += r.affectedRows || 0;
    } else if (table === 'tag_types') {
      const placeholders = batch.map(() => '(?, ?)').join(',');
      const vals = batch.flatMap((n) => [n, 'Created via import']);
      const [r] = await conn.query(
        `INSERT IGNORE INTO tag_types (name, description) VALUES ${placeholders}`,
        vals
      );
      created += r.affectedRows || 0;
    } else if (table === 'vendors') {
      const placeholders = batch.map(() => '(?)').join(',');
      const [r] = await conn.query(`INSERT IGNORE INTO vendors (name) VALUES ${placeholders}`, batch);
      created += r.affectedRows || 0;
    }
  }
  return created;
}

async function bulkEnsureTypeAttributes(conn, rows, typeNameMap) {
  const [existingAttrs] = await conn.query(
    'SELECT id, asset_type_id, name, attr_type FROM asset_type_attributes'
  );
  const existingKeys = new Set(
    existingAttrs.map((a) => `${a.asset_type_id}:${String(a.name).trim().toLowerCase()}`)
  );
  const attrIdByKey = new Map(
    existingAttrs.map((a) => [
      `${a.asset_type_id}:${String(a.name).trim().toLowerCase()}`,
      { id: a.id, attr_type: a.attr_type },
    ])
  );
  const pending = new Map();
  const listOptionsByKey = new Map();
  const listDefaultsByKey = new Map();

  for (const row of rows) {
    if (!row.asset_type?.trim() || !row.attrTypes) continue;
    const type = findInNameMap(row.asset_type, typeNameMap);
    if (!type) continue;
    for (const [attrName, attrType] of Object.entries(row.attrTypes)) {
      const key = `${type.id}:${attrName.trim().toLowerCase()}`;
      const resolvedType = attrType || 'string';
      if (!existingKeys.has(key) && !pending.has(key)) {
        pending.set(key, { typeId: type.id, attrName, attrType: resolvedType });
      }
      if (resolvedType === 'list') {
        const parsed = parseListAttributeCell(row.attributes?.[attrName]);
        if (parsed.error) continue;
        if (parsed.options.length) {
          listOptionsByKey.set(
            key,
            mergeListOptionValues(listOptionsByKey.get(key) || [], parsed.options)
          );
        }
        if (parsed.defaultValue && !listDefaultsByKey.has(key)) {
          listDefaultsByKey.set(key, parsed.defaultValue);
        }
      }
    }
  }

  const entries = [...pending.values()];
  if (entries.length) {
    for (const batch of chunkArray(entries, 100)) {
      const placeholders = batch.map(() => '(?,?,?)').join(',');
      const vals = batch.flatMap((e) => [e.typeId, e.attrName, e.attrType]);
      await conn.query(
        `INSERT IGNORE INTO asset_type_attributes (asset_type_id, name, attr_type) VALUES ${placeholders}`,
        vals
      );
    }
  }

  if (!listOptionsByKey.size && !listDefaultsByKey.size) return;

  const typeIds = [
    ...new Set(
      [...listOptionsByKey.keys(), ...listDefaultsByKey.keys()].map((k) => Number(String(k).split(':')[0])).filter(Boolean)
    ),
  ];
  if (!typeIds.length) return;
  const [fresh] = await conn.query(
    `SELECT id, asset_type_id, name, attr_type FROM asset_type_attributes WHERE asset_type_id IN (${typeIds
      .map(() => '?')
      .join(',')})`,
    typeIds
  );
  for (const a of fresh) {
    const key = `${a.asset_type_id}:${String(a.name).trim().toLowerCase()}`;
    attrIdByKey.set(key, { id: a.id, attr_type: a.attr_type });
  }
  for (const [key, options] of listOptionsByKey) {
    const meta = attrIdByKey.get(key);
    if (!meta?.id || meta.attr_type !== 'list') continue;
    await ensureAttributeListOptions(conn, meta.id, options);
  }
  for (const [key, defaultValue] of listDefaultsByKey) {
    const meta = attrIdByKey.get(key);
    if (!meta?.id || meta.attr_type !== 'list') continue;
    await applyListAttributeDefault(conn, meta.id, defaultValue);
  }
}

function validateAssetImportRow(row, ctx) {
  const {
    typeNameMap,
    locationNameMap,
    tagTypeNameMap,
    tagTypeIdMap,
    vendorNameMap,
    vendorIdMap,
    assetCodeMap,
    rfidMap,
    attrTypeMap,
  } = ctx;
  const errors = [];

  const assetCode = trimImportCell(row.asset_code);
  const name = trimImportCell(row.name);
  const rfidTag = normalizeRfidTag(row.rfid_tag);
  if (!assetCode) errors.push('Asset ID / Asset Serial is required');
  if (!name) errors.push('Asset Name is required');
  validateOptionalRfidTag(rfidTag, errors);

  let typeMatch = null;
  let typeFix = null;
  if (!row.asset_type?.trim()) {
    errors.push('Asset Type is required');
  } else {
    typeMatch = findInNameMap(row.asset_type, typeNameMap);
    if (!typeMatch) errors.push(`Asset type "${row.asset_type}" not found`);
    else if (typeMatch.name.toLowerCase() !== row.asset_type.trim().toLowerCase()) {
      typeFix = typeMatch.name;
    }
  }

  let locationMatch = null;
  let locationFix = null;
  if (!row.location?.trim()) {
    errors.push('Location is required');
  } else {
    locationMatch = findInNameMap(row.location, locationNameMap);
    if (!locationMatch) errors.push(`Location "${row.location}" not found`);
    else if (locationMatch.name.toLowerCase() !== row.location.trim().toLowerCase()) {
      locationFix = locationMatch.name;
    }
  }

  const tagRes = resolveMasterIdFromMaps(row, 'tag_type_id', 'tag_type', tagTypeNameMap, tagTypeIdMap, 'Tag type');
  if (tagRes.error) errors.push(tagRes.error);

  const vendorRes = resolveMasterIdFromMaps(row, 'vendor_id', 'vendor', vendorNameMap, vendorIdMap, 'Vendor');
  if (vendorRes.error) errors.push(vendorRes.error);

  let status = row.status;
  if (row.status != null && String(row.status).trim() !== '') {
    const normalized = normalizeStatus(row.status);
    if (!normalized) errors.push('Status must be active, inactive, or maintenance');
    else status = normalized;
  }

  let attributes = row.attributes;
  if (attributes && typeof attributes === 'object') {
    attributes = { ...attributes };
    for (const [attrName, rawVal] of Object.entries(attributes)) {
      if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') continue;
      const dbType = typeMatch && attrTypeMap
        ? attrTypeMap.get(`${typeMatch.id}:${attrName.trim().toLowerCase()}`)
        : null;
      const attrType = dbType || row.attrTypes?.[attrName];
      if (attrType === 'list') {
        const parsed = parseListAttributeCell(rawVal);
        if (parsed.error) errors.push(`${attrName}: ${parsed.error}`);
        continue;
      }
      if (attrType !== 'date') continue;
      const normalized = normalizeImportDate(rawVal);
      if (normalized) attributes[attrName] = normalized;
      else errors.push(`Invalid date "${rawVal}" for attribute "${attrName}" (use YYYY-MM-DD)`);
    }
  }

  const existingMatch = assetCode ? assetCodeMap.get(assetCode.toLowerCase()) || null : null;

  if (rfidTag && isValidRfidTag(rfidTag)) {
    const rfidOwner = rfidMap.get(rfidTag);
    if (rfidOwner) {
      const assetId = existingMatch ? existingMatch.id : null;
      if (assetId !== rfidOwner.id) {
        const ref = rfidOwner.asset_code ? ` (Asset ID: ${rfidOwner.asset_code})` : '';
        errors.push(`RFID tag is already assigned to another asset${ref}`);
      }
    }
  }

  return slimAssetPreviewRow({
    asset_code: assetCode || row.asset_code,
    name: name || row.name,
    rfid_tag: rfidTag || row.rfid_tag,
    asset_type: row.asset_type,
    location: row.location,
    tag_type: row.tag_type,
    vendor: row.vendor,
    status,
    description: row.description,
    attributes,
    attrTypes: row.attrTypes,
    tag_type_id: tagRes.id,
    vendor_id: vendorRes.id,
    _status: errors.length ? 'error' : existingMatch ? 'update' : 'insert',
    _errors: errors,
    _typeFix: typeFix,
    _locationFix: locationFix,
    _tagTypeFix: tagRes.fix,
    _vendorFix: vendorRes.fix,
    _typeId: typeMatch ? typeMatch.id : null,
    _locationId: locationMatch ? locationMatch.id : null,
    _existingId: existingMatch ? existingMatch.id : null,
  });
}

async function executeLocationsBatch(rows) {
  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let errors = 0;

  const valid = rows.filter((r) => r._status !== 'error');
  errors += rows.length - valid.length;
  const updates = valid.filter((r) => r._status === 'update');
  const inserts = valid.filter((r) => r._status === 'insert');

  for (const batch of chunkArray(updates, 500)) {
    await withTransaction(db, async (conn) => {
      const placeholders = batch.map(() => '(?,?,?,?)').join(',');
      const vals = batch.flatMap((row) => [
        row._existingId,
        row.name,
        row.description || null,
        row._parentId || null,
      ]);
      await conn.query(
        `INSERT INTO locations (id, name, description, parent_id) VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
           description = VALUES(description),
           parent_id = VALUES(parent_id)`,
        vals
      );
      updated += batch.length;
    });
  }

  if (inserts.length) {
    await withLocationNameLock(db, async (conn) => {
      const existing = await loadLocationRows(conn);
      const byId = new Map(existing.map((r) => [Number(r.id), r]));
      for (const row of inserts) {
        const parent = row._parentId ? byId.get(Number(row._parentId)) || null : null;
        if (row._parentId && !parent) {
          errors++;
          continue;
        }
        const plan = planLocationName(existing, { name: row.name, parent });
        if (plan.error) {
          errors++;
          continue;
        }
        const [result] = await conn.query(
          'INSERT INTO locations (name, description, parent_id) VALUES (?, ?, ?)',
          [plan.name, row.description || null, parent ? parent.id : null]
        );
        const created = { id: result.insertId, name: plan.name, parent_id: parent ? parent.id : null };
        existing.push(created);
        byId.set(Number(created.id), created);
        inserted++;
      }
    });
  }

  return { inserted, updated, skipped, errors };
}

function coerceAttrDefaultValue(raw, attrType) {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (attrType === 'date') return normalizeImportDate(trimmed) || trimmed;
  return trimmed;
}

/** Normalize asset-type import attrs to [{ name, type, default_value, list_options }] (UI sends object + attrTypes). */
function normalizeAssetTypeAttributeDefs(row) {
  if (!row) return [];
  const attrs = row.attributes;
  if (Array.isArray(attrs)) {
    return attrs
      .map((attr) => {
        const name = String(attr?.name || '').trim();
        if (!name) return null;
        const type = attr?.type || attr?.attr_type || 'string';
        const rawDefault = attr?.default_value ?? attr?.value ?? null;
        const explicitOptions = Array.isArray(attr?.list_options)
          ? mergeListOptionValues(attr.list_options)
          : [];
        const listCell = attr?.value != null && String(attr.value).trim() !== ''
          ? attr.value
          : (explicitOptions.length ? '' : rawDefault);
        const parsedList = type === 'list' ? parseListAttributeCell(listCell) : null;
        const list_options =
          type === 'list'
            ? mergeListOptionValues(explicitOptions, parsedList.options)
            : [];
        let listDefault = null;
        if (type === 'list') {
          const explicitDefault = attr?.default_value != null ? String(attr.default_value).trim() : '';
          const wanted = explicitDefault || parsedList.defaultValue;
          if (wanted) {
            listDefault = list_options.find((option) => option.toLowerCase() === wanted.toLowerCase()) || null;
          }
        }
        return {
          name,
          type,
          default_value:
            type === 'list' ? listDefault : coerceAttrDefaultValue(rawDefault, type),
          list_options,
          list_error: type === 'list' ? parsedList.error : null,
        };
      })
      .filter(Boolean);
  }

  const types = row.attrTypes && typeof row.attrTypes === 'object' ? row.attrTypes : {};
  const values = attrs && typeof attrs === 'object' ? attrs : {};
  const names = new Set([...Object.keys(types), ...Object.keys(values)]);
  return [...names]
    .map((name) => {
      const trimmed = String(name || '').trim();
      if (!trimmed) return null;
      const type = types[name] || 'string';
      const rawDefault = values[name];
      const parsedList = type === 'list' ? parseListAttributeCell(rawDefault) : null;
      return {
        name: trimmed,
        type,
        default_value:
          type === 'list' ? parsedList.defaultValue : coerceAttrDefaultValue(rawDefault, type),
        list_options: type === 'list' ? parsedList.options : [],
        list_error: type === 'list' ? parsedList.error : null,
      };
    })
    .filter(Boolean);
}

/** One UPDATE for many rows: SET col = CASE id WHEN ? THEN ? ... END */
async function bulkCaseUpdate(conn, table, idColumn, updates, columns) {
  if (!updates.length) return;
  for (const batch of chunkArray(updates, 150)) {
    const ids = batch.map((u) => u.id);
    const sets = [];
    const params = [];
    columns.forEach((col) => {
      const whens = batch.map(() => 'WHEN ? THEN ?').join(' ');
      sets.push(`${col} = CASE ${idColumn} ${whens} END`);
      batch.forEach((u) => {
        params.push(u.id, u[col]);
      });
    });
    params.push(...ids);
    await conn.query(
      `UPDATE ${table} SET ${sets.join(', ')} WHERE ${idColumn} IN (${ids.map(() => '?').join(',')})`,
      params
    );
  }
}

/** Bulk upsert attribute defs for many types (1 read + few writes). */
async function bulkUpsertTypeAttributes(conn, jobs) {
  if (!jobs.length) return;

  const typeIds = [...new Set(jobs.map((j) => Number(j.typeId)).filter(Boolean))];
  const existingByKey = new Map();
  if (typeIds.length) {
    const [existing] = await conn.query(
      `SELECT id, asset_type_id, name FROM asset_type_attributes WHERE asset_type_id IN (${typeIds.map(() => '?').join(',')})`,
      typeIds
    );
    existing.forEach((a) => {
      existingByKey.set(
        `${Number(a.asset_type_id)}|${String(a.name || '').trim().toLowerCase()}`,
        a.id
      );
    });
  }

  const toInsert = [];
  const toUpdate = [];
  const listOptionsByKey = new Map();

  for (const { typeId, row } of jobs) {
    const tid = Number(typeId);
    for (const attr of normalizeAssetTypeAttributeDefs(row)) {
      const key = `${tid}|${attr.name.toLowerCase()}`;
      const existingId = existingByKey.get(key);
      const attrType = attr.type || 'string';
      if (attrType === 'list' && attr.list_options?.length) {
        listOptionsByKey.set(
          key,
          mergeListOptionValues(listOptionsByKey.get(key) || [], attr.list_options)
        );
      }
      if (existingId && existingId !== true) {
        toUpdate.push({
          id: existingId,
          attr_type: attrType,
          default_value: attr.default_value,
          hasDefault: attr.default_value != null,
        });
      } else if (!existingId) {
        toInsert.push([tid, attr.name, attrType, attr.default_value]);
        existingByKey.set(key, true);
      }
    }
  }

  for (const batch of chunkArray(toInsert, 150)) {
    const placeholders = batch.map(() => '(?,?,?,?)').join(',');
    await conn.query(
      `INSERT INTO asset_type_attributes (asset_type_id, name, attr_type, default_value) VALUES ${placeholders}`,
      batch.flat()
    );
  }

  const withDefault = toUpdate.filter((u) => u.hasDefault);
  const typeOnly = toUpdate.filter((u) => !u.hasDefault);
  if (withDefault.length) {
    await bulkCaseUpdate(conn, 'asset_type_attributes', 'id', withDefault, [
      'attr_type',
      'default_value',
    ]);
  }
  if (typeOnly.length) {
    await bulkCaseUpdate(conn, 'asset_type_attributes', 'id', typeOnly, ['attr_type']);
  }

  if (!listOptionsByKey.size || !typeIds.length) return;

  const [fresh] = await conn.query(
    `SELECT id, asset_type_id, name, attr_type FROM asset_type_attributes WHERE asset_type_id IN (${typeIds
      .map(() => '?')
      .join(',')})`,
    typeIds
  );
  for (const a of fresh) {
    const key = `${Number(a.asset_type_id)}|${String(a.name || '').trim().toLowerCase()}`;
    existingByKey.set(key, a.id);
  }
  for (const [key, options] of listOptionsByKey) {
    const attrId = existingByKey.get(key);
    if (!attrId || attrId === true) continue;
    await ensureAttributeListOptions(conn, attrId, options);
  }
}

function buildAssetTypePreviewRows(rows, existing) {
  const nameMap = buildNameMap(existing);
  const namesInFile = new Set(
    rows.map((row) => (row.name || '').trim().toLowerCase()).filter(Boolean)
  );

  const result = rows.map((row) => {
    const name = (row.name || '').trim();
    const errors = [];
    if (!name) errors.push('Asset type name is required');

    const existingMatch = findInNameMap(name, nameMap);
    errors.push(...listAttributeCellErrors(row.attributes, row.attrTypes));

    let parentMatch = null;
    let parentFix = null;
    if (row.parent_name && row.parent_name.trim()) {
      const parentName = row.parent_name.trim();
      parentMatch = findInNameMap(parentName, nameMap);
      if (!parentMatch) {
        if (!namesInFile.has(parentName.toLowerCase())) {
          errors.push(`Parent type "${row.parent_name}" not found`);
        }
      } else if (parentMatch.name.toLowerCase() !== parentName.toLowerCase()) {
        parentFix = parentMatch.name;
      }
    }

    return slimAssetTypePreviewRow({
      name: row.name,
      parent_name: row.parent_name,
      description: row.description,
      attributes: row.attributes,
      attrTypes: row.attrTypes,
      _status: errors.length ? 'error' : existingMatch ? 'update' : 'insert',
      _errors: errors,
      _parentFix: parentFix,
      _parentId: parentMatch ? parentMatch.id : null,
      _existingId: existingMatch ? existingMatch.id : null,
    });
  });

  markAssetTypeNameDuplicatesInFile(result);
  return result;
}

async function executeAssetTypesBatch(rows) {
  return withTransaction(db, async (conn) => {
    let inserted = 0;
    let updated = 0;
    let errors = 0;

    const nameToId = {};
    const [existingTypes] = await conn.query('SELECT id, name FROM asset_types');
    existingTypes.forEach((t) => {
      nameToId[String(t.name).toLowerCase()] = t.id;
    });

    const valid = rows.filter((r) => r._status !== 'error');
    errors += rows.length - valid.length;

    const resolveParentId = (row) => {
      const parentName = (row.parent_name || '').trim();
      if (!parentName) return { ok: true, parentId: null };
      const parentId = nameToId[parentName.toLowerCase()];
      if (parentId && parentId !== 'pending') return { ok: true, parentId };
      return { ok: false, parentId: null };
    };

    const attrJobs = [];
    let pendingInserts = valid.filter((r) => r._status !== 'update');
    const updateRows = valid.filter((r) => r._status === 'update');

    // Level-order multi-row inserts (parents before children; 1 query per level).
    let guard = pendingInserts.length + 1;
    while (pendingInserts.length && guard-- > 0) {
      const ready = [];
      const deferred = [];
      for (const row of pendingInserts) {
        const { ok, parentId } = resolveParentId(row);
        if (ok) ready.push({ row, parentId });
        else deferred.push(row);
      }
      if (!ready.length) {
        errors += deferred.length;
        break;
      }

      const insertable = [];
      for (const item of ready) {
        const typeName = (item.row.name || '').trim();
        const key = typeName.toLowerCase();
        if (!typeName || nameToId[key]) {
          errors++;
          continue;
        }
        nameToId[key] = 'pending';
        insertable.push({ ...item, typeName, key });
      }

      if (insertable.length) {
        const [result] = await conn.query(
          `INSERT INTO asset_types (name, description, parent_id) VALUES ${insertable
            .map(() => '(?,?,?)')
            .join(',')}`,
          insertable.flatMap((i) => [i.typeName, i.row.description || null, i.parentId])
        );
        let nextId = Number(result.insertId);
        for (const item of insertable) {
          nameToId[item.key] = nextId;
          attrJobs.push({ typeId: nextId, row: item.row });
          inserted++;
          nextId += 1;
        }
      }

      pendingInserts = deferred;
    }

    const typeUpdates = [];
    for (const row of updateRows) {
      const { ok, parentId } = resolveParentId(row);
      if (!ok || !row._existingId) {
        errors++;
        continue;
      }
      typeUpdates.push({
        id: row._existingId,
        description: row.description || null,
        parent_id: parentId,
      });
      attrJobs.push({ typeId: row._existingId, row });
      updated++;
    }
    if (typeUpdates.length) {
      await bulkCaseUpdate(conn, 'asset_types', 'id', typeUpdates, [
        'description',
        'parent_id',
      ]);
    }

    await bulkUpsertTypeAttributes(conn, attrJobs);
    return { inserted, updated, errors };
  });
}

// ── Locations ──────────────────────────────────────────────────

router.post('/locations/preview', requireModify('location'), async (req, res) => {
  const { rows } = req.body;
  const existing = await loadLocationRows(db);
  const nameMap = buildNameMap(existing);
  const planned = [...existing];
  const seenInFile = new Set();

  const result = rows.map((row) => {
    const name = normalizeName(row.name);
    const parentName = normalizeName(row.parent_name);
    const errors = [];

    if (!name) errors.push('Location name is required');

    let parentMatch = null;
    let parentFix = null;
    if (parentName) {
      parentMatch = findInNameMap(parentName, nameMap);
      if (!parentMatch) errors.push(`Parent location "${parentName}" not found`);
      else if (parentMatch.name.toLowerCase() !== parentName.toLowerCase()) parentFix = parentMatch.name;
    }

    let existingMatch = null;
    let nameFix = null;
    if (name && !errors.length) {
      const parentId = parentMatch ? Number(parentMatch.id) : null;
      const base = stripParentPrefix(name, parentMatch?.name);
      const fileKey = `${parentId ?? ''}|${nameKey(base)}`;
      if (seenInFile.has(fileKey)) {
        errors.push('Duplicate location under the same parent in import file');
      } else {
        seenInFile.add(fileKey);
        const generated = parentMatch ? generatedName(parentMatch.name, base) : null;
        existingMatch = existing.find(
          (l) => (l.parent_id == null ? null : Number(l.parent_id)) === parentId
            && (nameKey(l.name) === nameKey(base) || nameKey(l.name) === generated)
        ) || null;
        if (!existingMatch) {
          const plan = planLocationName(planned, { name, parent: parentMatch });
          if (plan.error) {
            errors.push(plan.error);
          } else {
            planned.push({ id: null, name: plan.name, parent_id: parentId });
            if (plan.generated) nameFix = plan.name;
          }
        }
      }
    }

    return slimLocationPreviewRow({
      name: row.name,
      parent_name: row.parent_name,
      description: row.description,
      _status: errors.length ? 'error' : existingMatch ? 'update' : 'insert',
      _errors: errors,
      _parentFix: parentFix,
      _nameFix: nameFix,
      _notes: nameFix ? [`"${name}" already exists. Will be saved as "${nameFix}".`] : [],
      _existingId: existingMatch ? existingMatch.id : null,
      _parentId: parentMatch ? parentMatch.id : null,
    });
  });

  res.json(result);
});

router.post('/locations/execute', requireModify('location'), async (req, res) => {
  const { rows } = req.body;
  const stats = await executeLocationsBatch(rows);
  await audit.log(
    'Import',
    'Import',
    `Locations imported: ${stats.inserted} inserted, ${stats.updated} updated, ${stats.errors} errors`,
    req.auditUser,
    req.auditUserId
  );
  res.json(stats);
});

// ── Asset types ────────────────────────────────────────────────

router.post('/asset-types/check', requireModify('asset_type'), async (req, res) => {
  const rows = req.body.rows || [];
  const [existing] = await db.query('SELECT id, name FROM asset_types');
  res.json({
    missingParents: collectMissingParentTypeNames(rows, buildNameMap(existing)),
  });
});

router.post('/asset-types/smartfix', requireModify('asset_type'), async (req, res) => {
  const rows = req.body.rows || [];
  let createdParents = [];
  let previewRows = [];

  await withTransaction(db, async (conn) => {
    const [existing] = await conn.query('SELECT id, name FROM asset_types');
    const nameMap = buildNameMap(existing);
    const missing = collectMissingParentTypeNames(rows, nameMap);
    if (missing.length) {
      await bulkInsertIgnoreNames(conn, 'asset_types', missing);
      createdParents = missing;
    }
    const [after] = missing.length
      ? await conn.query('SELECT id, name FROM asset_types')
      : [existing];
    previewRows = buildAssetTypePreviewRows(rows, after);
  });

  res.json({ createdParents, rows: previewRows, missingParents: [] });
});

router.post('/asset-types/preview', requireModify('asset_type'), async (req, res) => {
  const rows = req.body.rows || [];
  const [existing] = await db.query('SELECT id, name FROM asset_types');
  const nameMap = buildNameMap(existing);
  const missingParents = collectMissingParentTypeNames(rows, nameMap);
  // Skip building full preview when Smart Fix is needed — saves work + payload.
  if (missingParents.length) {
    return res.json({ rows: [], missingParents });
  }
  res.json({
    rows: buildAssetTypePreviewRows(rows, existing),
    missingParents: [],
  });
});

router.post('/asset-types/execute', requireModify('asset_type'), async (req, res) => {
  const { rows } = req.body;
  const stats = await executeAssetTypesBatch(rows);
  res.json(stats);
  // Don't hold the client on audit write latency.
  audit.log(
    'Import',
    'Import',
    `Asset types imported: ${stats.inserted} inserted, ${stats.updated} updated, ${stats.errors} errors`,
    req.auditUser,
    req.auditUserId
  );
});

// ── Assets: check / smartfix / preview / execute ───────────────

router.post('/assets/check', requireModify('asset'), async (req, res) => {
  const rows = (req.body.rows || []).map(normalizeAssetImportRow);
  const [assetTypes] = await db.query('SELECT id, name FROM asset_types');
  const [locations] = await db.query('SELECT id, name FROM locations');
  const [tagTypes] = await db.query('SELECT id, name FROM tag_types');
  const [vendors] = await db.query('SELECT id, name FROM vendors');

  res.json({
    missingTypes: collectMissingNames(rows, 'asset_type', buildNameMap(assetTypes)),
    missingLocations: collectMissingNames(rows, 'location', buildNameMap(locations)),
    missingTagTypes: collectMissingNames(rows, 'tag_type', buildNameMap(tagTypes)),
    missingVendors: collectMissingNames(rows, 'vendor', buildNameMap(vendors)),
  });
});

router.post('/assets/smartfix', requireModify('asset'), async (req, res) => {
  const rows = (req.body.rows || []).map(normalizeAssetImportRow);

  const typeNames = new Set();
  const locationNames = new Set();
  const tagNames = new Set();
  const vendorNames = new Set();

  rows.forEach((row) => {
    if (row.asset_type?.trim()) typeNames.add(row.asset_type.trim());
    if (row.location?.trim()) locationNames.add(row.location.trim());
    if (row.tag_type?.trim()) tagNames.add(row.tag_type.trim());
    if (row.vendor?.trim()) vendorNames.add(row.vendor.trim());
  });

  const createdTypes = [];
  const createdLocations = [];
  const createdTagTypeNames = [];
  const createdVendorNames = [];

  await withTransaction(db, async (conn) => {
    const [assetTypes] = await conn.query('SELECT id, name FROM asset_types');
    const [locations] = await conn.query('SELECT id, name FROM locations');
    const [tagTypes] = await conn.query('SELECT id, name FROM tag_types');
    const [vendors] = await conn.query('SELECT id, name FROM vendors');

    const typeMap = buildNameMap(assetTypes);
    const locMap = buildNameMap(locations);
    const tagMap = buildNameMap(tagTypes);
    const vendorMap = buildNameMap(vendors);

    const newTypes = [...typeNames].filter((n) => !findInNameMap(n, typeMap));
    const newLocs = [...locationNames].filter((n) => !findInNameMap(n, locMap));
    const newTags = [...tagNames].filter((n) => !findInNameMap(n, tagMap));
    const newVendors = [...vendorNames].filter((n) => !findInNameMap(n, vendorMap));

    if (newTypes.length) {
      await bulkInsertIgnoreNames(conn, 'asset_types', newTypes);
      createdTypes.push(...newTypes);
    }
    if (newLocs.length) {
      await bulkInsertIgnoreNames(conn, 'locations', newLocs);
      createdLocations.push(...newLocs);
    }
    if (newTags.length) {
      await bulkInsertIgnoreNames(conn, 'tag_types', newTags);
      createdTagTypeNames.push(...newTags);
    }
    if (newVendors.length) {
      await bulkInsertIgnoreNames(conn, 'vendors', newVendors);
      createdVendorNames.push(...newVendors);
    }

    const [assetTypesAfter] = await conn.query('SELECT id, name FROM asset_types');
    await bulkEnsureTypeAttributes(conn, rows, buildNameMap(assetTypesAfter));
  });

  res.json({
    createdTypes,
    createdLocations,
    createdTagTypes: createdTagTypeNames,
    createdVendors: createdVendorNames,
  });
});

router.post('/assets/preview', requireModify('asset'), async (req, res) => {
  const rows = (req.body.rows || []).map(normalizeAssetImportRow);
  const ctx = await buildAssetImportContext();
  const result = rows.map((row) => validateAssetImportRow(row, ctx));
  markImportRowDuplicates(result);
  res.json(result);
});

async function buildAssetImportContext() {
  const [existingAssets] = await db.query('SELECT id, asset_code, rfid_tag FROM assets');
  const [assetTypes] = await db.query('SELECT id, name FROM asset_types');
  const [locations] = await db.query('SELECT id, name FROM locations');
  const [tagTypes] = await db.query('SELECT id, name FROM tag_types');
  const [vendors] = await db.query('SELECT id, name FROM vendors');
  const [typeAttrs] = await db.query('SELECT asset_type_id, name, attr_type FROM asset_type_attributes');
  const attrTypeMap = new Map();
  typeAttrs.forEach((a) => {
    if (a.name) attrTypeMap.set(`${a.asset_type_id}:${String(a.name).trim().toLowerCase()}`, a.attr_type);
  });
  return {
    attrTypeMap,
    typeNameMap: buildNameMap(assetTypes),
    locationNameMap: buildNameMap(locations),
    tagTypeNameMap: buildNameMap(tagTypes),
    tagTypeIdMap: buildIdMap(tagTypes),
    vendorNameMap: buildNameMap(vendors),
    vendorIdMap: buildIdMap(vendors),
    assetCodeMap: buildAssetCodeMap(existingAssets),
    rfidMap: buildRfidMap(existingAssets),
  };
}

router.post('/assets/execute', requireModify('asset'), async (req, res) => {
  const rows = (req.body.rows || []).map(normalizeAssetImportRow);
  const ctx = await buildAssetImportContext();
  const validated = rows.map((row) => validateAssetImportRow(row, ctx));
  markImportRowDuplicates(validated);
  let stats;
  try {
    stats = await executeAssetsImport(db, validated);
  } catch (err) {
    if (err.body && err.code === 'ASSET_LICENSE_LIMIT') {
      return res.status(err.status || 403).json(err.body);
    }
    throw err;
  }
  await audit.log(
    'Import',
    'Import',
    `Assets imported: ${stats.inserted} inserted, ${stats.updated} updated, ${stats.errors} errors`,
    req.auditUser,
    req.auditUserId
  );
  res.json(stats);
});

module.exports = router;
