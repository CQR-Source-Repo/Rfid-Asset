const express = require('express');
const router = express.Router();
const db = require('../db');
const { runRules } = require('../ruleEngine');
const { shouldLogRfidTagMovement, insertRfidTagMovement, validateOptionalRfidTag } = require('../lib/rfidMovements');
const { assertCanCreateAssets, isTaggedRfid, taggedSlotsNeeded } = require('../lib/siteLicense');
const audit = require('../audit');
const resourceImages = require('../controllers/resourceImages');
const { uploadImageMiddleware, handleMulterImageError } = require('../helper/upload');
const { optionalImageUpload } = require('../middleware/optionalImageUpload');
const {
  resolveAssetImageOnCreate,
  resolveAssetImageOnUpdate,
  cleanupAssetImageOnDelete,
  safeUnlinkCustomAssetFile,
  truthyFormFlag,
} = require('../controllers/imageInheritance');
const {
  assertModify,
  assertDelete,
  assertAssetPayload,
  assertAssetInScope,
  scopeAssetWhere,
  filterEmbeddedAssetAttributes,
  filterAttributesByPrivilege,
} = require('../lib/userAuthz');
const { requireModify, requireDelete } = require('../middleware/requireAuthz');
const { withTransaction } = require('../lib/importHelpers');
const { attachAssetAttributeValues } = require('../services/assetQueryService');
const { buildAttrFilterConditions } = require('../lib/assetScope');
const { lastSeenSql } = require('../lib/assetLastSeen');
const fs = require('fs').promises;

const ASSET_INVENTORY_STATUSES = ['in_inventory', 'missing', 'not_in_inventory', 'pending'];

/** Remove a tag from the unassigned queue once it is assigned to an asset. */
async function consumeUnassignedTag(tagValue, queryFn = db) {
  const tag = tagValue != null ? String(tagValue).trim() : '';
  if (!tag) return;
  try {
    await queryFn.query('DELETE FROM unassigned_tags WHERE tag_value = ?', [tag]);
  } catch (e) {
    console.error('Failed to remove unassigned tag:', e.message);
  }
}

function trimField(val) {
  return val == null ? '' : String(val).trim();
}

async function isAssetCodeTaken(assetCode, excludeId = null) {
  const [rows] = await db.query(
    `SELECT id FROM assets WHERE asset_code = ?${excludeId ? ' AND id <> ?' : ''} LIMIT 1`,
    excludeId ? [assetCode, excludeId] : [assetCode]
  );
  return rows.length > 0;
}

/** @returns {string} defaultVal when val omitted; null when invalid */
function normalizeAssetInventoryStatus(val, defaultVal = 'in_inventory') {
  if (val === undefined || val === null || val === '') return defaultVal;
  const s = String(val).trim().toLowerCase().replace(/-/g, '_');
  const aliases = {
    inventory: 'in_inventory',
    in_inventory: 'in_inventory',
    missing: 'missing',
    not_in_inventory: 'not_in_inventory',
    excluded: 'not_in_inventory',
    out_of_inventory: 'not_in_inventory',
    pending: 'pending',
    unconfirmed: 'pending',
    pending_scan: 'pending',
  };
  const mapped = aliases[s] || (ASSET_INVENTORY_STATUSES.includes(s) ? s : null);
  return mapped || null;
}

function parseSinceQuery(since) {
  if (since === undefined || since === null || since === '') return null;
  const d = new Date(String(since));
  if (Number.isNaN(d.getTime())) return { error: 'Invalid since; use ISO 8601 datetime' };
  return { date: d };
}

router.get('/', async (req, res, next) => {
  try {
  const {
    user_id, search, location_id, asset_type_id, page, limit, since,
    asset_inventory_status, rfid_status, sort: sortField, sort_dir,
  } = req.query;

  // Pagination only applies when both page and limit are explicitly provided
  const paginate = page !== undefined && limit !== undefined;
  const pageNum  = Math.max(1, parseInt(page) || 1);
  const pageSize = Math.min(500, Math.max(1, parseInt(limit)));
  const offset   = (pageNum - 1) * pageSize;

  const authz = req.authz;
  const allowedTypeIds = authz?.typeIds ?? null;
  const allowedLocationIds = authz?.locationIds ?? null;
  const assetAttrFilters = authz?.attrFilters ?? null;

  const baseJoin = `FROM assets a
    LEFT JOIN asset_types at ON a.asset_type_id = at.id
    LEFT JOIN locations l ON a.current_location_id = l.id
    LEFT JOIN tag_types tt ON a.tag_type_id = tt.id
    LEFT JOIN vendors v ON a.vendor_id = v.id`;

  const lastSeenSubquery = lastSeenSql('a');

  let query = `SELECT a.*, at.name AS asset_type_name, l.name AS location_name, tt.name AS tag_type_name, v.name AS vendor_name,
    ${lastSeenSubquery} AS lastseen ${baseJoin}`;
  const conditions = [];
  const params = [];

  if (allowedTypeIds) {
    conditions.push(`a.asset_type_id IN (${allowedTypeIds.map(() => '?').join(',')})`);
    params.push(...allowedTypeIds);
  }
  if (allowedLocationIds) {
    conditions.push(`a.current_location_id IN (${allowedLocationIds.map(() => '?').join(',')})`);
    params.push(...allowedLocationIds);
  }

  // Attribute-based filter: asset must have ALL specified attribute=value pairs
  // Match by attribute NAME (case-insensitive) not ID, since same-named attrs have different IDs per asset type
  if (assetAttrFilters && assetAttrFilters.length) {
    const attr = buildAttrFilterConditions(assetAttrFilters, 'a');
    conditions.push(...attr.conditions);
    params.push(...attr.params);
  }

  // Filter by specific location
  if (location_id) {
    conditions.push('a.current_location_id = ?');
    params.push(location_id);
  }

  // Filter by specific asset type
  if (asset_type_id) {
    conditions.push('a.asset_type_id = ?');
    params.push(asset_type_id);
  }

  if (since !== undefined && since !== null && since !== '') {
    const parsed = parseSinceQuery(since);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    conditions.push('a.updated_at > ?');
    params.push(parsed.date);
  }

  if (asset_inventory_status !== undefined && asset_inventory_status !== null && asset_inventory_status !== '') {
    const st = normalizeAssetInventoryStatus(asset_inventory_status, 'in_inventory');
    if (!st) return res.status(400).json({
      message: `Invalid asset_inventory_status; use one of: ${ASSET_INVENTORY_STATUSES.join(', ')}`,
    });
    conditions.push('a.asset_inventory_status = ?');
    params.push(st);
  }

  const rfidStatus = String(rfid_status || '').trim().toLowerCase();
  if (rfidStatus === 'tagged') {
    conditions.push("(a.rfid_tag IS NOT NULL AND TRIM(a.rfid_tag) <> '')");
  } else if (rfidStatus === 'untagged') {
    conditions.push("(a.rfid_tag IS NULL OR TRIM(a.rfid_tag) = '')");
  } else if (rfidStatus) {
    return res.status(400).json({ message: 'rfid_status must be tagged or untagged' });
  }

  // Search across asset ID / serial, name, rfid, tag type, asset type name, location name, attribute values
  if (search && search.trim().length >= 2) {
    const s = `%${search.trim()}%`;
    conditions.push(`(
      a.asset_code LIKE ? OR
      a.name LIKE ? OR
      a.rfid_tag LIKE ? OR
      tt.name LIKE ? OR
      at.name LIKE ? OR
      l.name LIKE ? OR
      EXISTS (
        SELECT 1 FROM asset_attribute_values aav2
        WHERE aav2.asset_id = a.id AND aav2.value LIKE ?
      )
    )`);
    params.push(s, s, s, s, s, s, s);
  }

  const whereClause = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';

  const SORT_MAP = {
    name: 'a.name',
    asset_code: 'a.asset_code',
    asset_type_name: 'at.name',
    location_name: 'l.name',
    created_at: 'a.created_at',
    asset_inventory_status: 'a.asset_inventory_status',
    lastseen: lastSeenSubquery,
  };
  const sortCol = SORT_MAP[String(sortField || '').trim()] || 'a.created_at';
  const sortDirection = String(sort_dir || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  query += whereClause + ` ORDER BY ${sortCol} ${sortDirection}, a.id DESC`;

  if (paginate) {
    // Total count (same filters, no LIMIT)
    const [[{ total }]] = await db.query(
      `SELECT COUNT(*) AS total ${baseJoin}${whereClause}`,
      params
    );

    query += ' LIMIT ? OFFSET ?';
    const [rows] = await db.query(query, [...params, pageSize, offset]);

    await attachAssetAttributeValues(rows);
    filterEmbeddedAssetAttributes(rows, authz);

    return res.json({
      data: rows,
      pagination: {
        total,
        page:       pageNum,
        limit:      pageSize,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  }

  // No pagination — return all records as a plain array
  const [rows] = await db.query(query, params);
  await attachAssetAttributeValues(rows);
  filterEmbeddedAssetAttributes(rows, authz);
  res.json(rows);
  } catch (err) { next(err); }
});

/** Lightweight list for dropdowns: id, name, rfid_tag (respects user asset scope). */
router.get('/dropdown', async (req, res, next) => {
  try {
    const { search, location_id, asset_type_id, limit, no_rfid } = req.query;
    const maxLimit = Math.min(2000, Math.max(1, parseInt(limit, 10) || 500));

    const extraConditions = [];
    const extraParams = [];

    if (no_rfid === '1' || no_rfid === 'true') {
      extraConditions.push("(a.rfid_tag IS NULL OR TRIM(a.rfid_tag) = '')");
    }

    if (location_id !== undefined && location_id !== '') {
      const locId = parseInt(location_id, 10);
      if (Number.isNaN(locId)) {
        return res.status(400).json({ message: 'Invalid location_id' });
      }
      extraConditions.push('a.current_location_id = ?');
      extraParams.push(locId);
    }

    if (asset_type_id !== undefined && asset_type_id !== '') {
      const typeId = parseInt(asset_type_id, 10);
      if (Number.isNaN(typeId)) {
        return res.status(400).json({ message: 'Invalid asset_type_id' });
      }
      extraConditions.push('a.asset_type_id = ?');
      extraParams.push(typeId);
    }

    const searchTerm = search != null ? String(search).trim() : '';
    if (searchTerm) {
      const s = `%${searchTerm}%`;
      extraConditions.push(
        '(a.name LIKE ? OR a.asset_code LIKE ? OR a.rfid_tag LIKE ?)'
      );
      extraParams.push(s, s, s);
    }

    const scoped = scopeAssetWhere(req.authz, 'a', extraConditions, extraParams);
    const whereSql = scoped.sql || 'WHERE 1=1';

    const [rows] = await db.query(
      `SELECT a.id, a.asset_code, a.name, a.rfid_tag, l.name AS location_name
       FROM assets a
       LEFT JOIN locations l ON l.id = a.current_location_id
       ${whereSql}
       ORDER BY a.name ASC, a.id ASC
       LIMIT ?`,
      [...scoped.params, maxLimit]
    );

    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// --- Image: multipart field "image" (jpg, jpeg, png, webp; max 5MB) ---
router.post(
  '/:id/image',
  requireModify('asset'),
  uploadImageMiddleware('assets'),
  handleMulterImageError,
  resourceImages.upload('assets')
);
router.delete('/:id/image', requireModify('asset'), resourceImages.remove('assets'));

router.get('/:id', async (req, res, next) => {
  try {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ message: 'Invalid asset ID' });

  const scopeErr = await assertAssetInScope(req.authz, res, id);
  if (scopeErr) return scopeErr;

  const [rows] = await db.query(`
    SELECT a.*, at.name AS asset_type_name, l.name AS location_name, tt.name AS tag_type_name, v.name AS vendor_name,
      ${lastSeenSql('a')} AS lastseen
    FROM assets a
    LEFT JOIN asset_types at ON a.asset_type_id = at.id
    LEFT JOIN locations l ON a.current_location_id = l.id
    LEFT JOIN tag_types tt ON a.tag_type_id = tt.id
    LEFT JOIN vendors v ON a.vendor_id = v.id
    WHERE a.id = ?
  `, [id]);
  if (!rows.length) return res.status(404).json({ message: 'Not found' });
  await attachAssetAttributeValues(rows);
  filterEmbeddedAssetAttributes(rows, req.authz);
  res.json(rows[0]);
  } catch (err) { next(err); }
});

// Get attribute values for an asset
router.get('/:id/attributes', async (req, res, next) => {
  try {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ message: 'Invalid asset ID' });

  const scopeErr = await assertAssetInScope(req.authz, res, id);
  if (scopeErr) return scopeErr;

  // All attributes for the asset's type (left-join values) so list attrs created
  // during import still appear even before a selection is saved.
  const [rows] = await db.query(
    `
    SELECT
      ata.id AS attribute_id,
      a.id AS asset_id,
      aav.id,
      aav.value,
      aav.updated_at,
      ata.name,
      ata.attr_type,
      ata.default_value
    FROM assets a
    INNER JOIN asset_type_attributes ata ON ata.asset_type_id = a.asset_type_id
    LEFT JOIN asset_attribute_values aav
      ON aav.attribute_id = ata.id AND aav.asset_id = a.id
    WHERE a.id = ?
    ORDER BY ata.sort_order, ata.id
  `,
    [id]
  );

  // Attach list options
  for (const row of rows) {
    if (row.value == null && row.default_value != null) {
      row.value = row.default_value;
    }
    if (row.attr_type === 'list') {
      const [opts] = await db.query(
        'SELECT * FROM attribute_list_options WHERE attribute_id = ? ORDER BY sort_order',
        [row.attribute_id]
      );
      row.list_options = opts;
    } else {
      row.list_options = [];
    }
  }
  res.json(filterAttributesByPrivilege(rows, req.authz));
  } catch (err) { next(err); }
});

// Save/update attribute values for an asset
router.put('/:id/attributes', requireModify('asset'), async (req, res, next) => {
  try {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ message: 'Invalid asset ID' });

  const scopeErr = await assertAssetInScope(req.authz, res, id);
  if (scopeErr) return scopeErr;

  const { values } = req.body; // [{ attribute_id, value }]
  for (const v of values) {
    await db.query(
      `INSERT INTO asset_attribute_values (asset_id, attribute_id, value)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE value = ?`,
      [id, v.attribute_id, v.value, v.value]
    );
  }
  // Trigger attribute/maintenance rules immediately
  setImmediate(() => runRules().catch(e => console.error('Rule engine error:', e.message)));
  await db.query('UPDATE assets SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);
  await audit.log('Asset', 'Modified', `Attributes updated for asset ID ${id}`, req.auditUser, req.auditUserId);
  res.json({ message: 'Saved' });
  } catch (err) { next(err); }
});

router.post('/', requireModify('asset'), optionalImageUpload('assets'), async (req, res, next) => {
  try {
  const { rfid_tag, tag_type_id, vendor_id, name, asset_type_id, current_location_id, status, description, asset_inventory_status } = req.body;
  const assetCode = trimField(req.body.asset_code);

  const payloadErr = assertAssetPayload(req.authz, res, { asset_type_id, current_location_id });
  if (payloadErr) return payloadErr;

  // --- Mandatory field validation ---
  const errors = [];
  if (!assetCode) errors.push('Asset ID / Asset Serial is required');
  if (!name || !name.toString().trim()) errors.push('Asset name is required');
  if (!asset_type_id) errors.push('Asset type is required');
  if (!current_location_id) errors.push('Location is required');
  if (!status || !status.toString().trim()) errors.push('Status is required');
  if (assetCode && (await isAssetCodeTaken(assetCode))) errors.push(`Asset ID / Asset Serial "${assetCode}" is already used by another asset`);
  // Web create only registers the asset. Inventory is confirmed later by a reader scan.
  const requestedInv = normalizeAssetInventoryStatus(asset_inventory_status, 'pending');
  if (asset_inventory_status !== undefined && asset_inventory_status !== null && asset_inventory_status !== '' && !requestedInv)
    errors.push(`asset_inventory_status must be one of: ${ASSET_INVENTORY_STATUSES.join(', ')}`);
  const invStatus = requestedInv === 'not_in_inventory' ? 'not_in_inventory' : 'pending';
  validateOptionalRfidTag(rfid_tag, errors);
  if (errors.length) {
    if (req.file?.path) {
      try { await require('fs').promises.unlink(req.file.path); } catch {}
    }
    return res.status(400).json({ message: errors.join('; ') });
  }

  const locationId = current_location_id;

  let imageUrl;
  let isCustom;
  try {
    const resolved = await resolveAssetImageOnCreate(asset_type_id, req.file || null);
    imageUrl = resolved.imageUrl;
    isCustom = resolved.isCustom;
  } catch (imgErr) {
    if (req.file?.path) {
      try { await require('fs').promises.unlink(req.file.path); } catch {}
    }
    return next(imgErr);
  }

  let assetId;
  try {
    assetId = await withTransaction(db, async (conn) => {
      if (isTaggedRfid(rfid_tag)) {
        const licenseErr = await assertCanCreateAssets(1, conn);
        if (licenseErr) {
          const e = new Error(licenseErr.body?.message || 'Asset license limit');
          e.licenseErr = licenseErr;
          throw e;
        }
      }
      const [result] = await conn.query(
        `INSERT INTO assets (asset_code, rfid_tag, tag_type_id, vendor_id, name, asset_type_id,
          current_location_id, status, description, asset_inventory_status, image_url, is_custom_image)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          assetCode, rfid_tag || null, tag_type_id || null, vendor_id || null, name, asset_type_id,
          locationId, status || 'active', description || null, invStatus, imageUrl, isCustom,
        ]
      );
      const id = result.insertId;

      if (asset_type_id) {
        const [attrs] = await conn.query(
          'SELECT id FROM asset_type_attributes WHERE asset_type_id = ?',
          [asset_type_id]
        );
        for (const attr of attrs) {
          await conn.query(
            'INSERT IGNORE INTO asset_attribute_values (asset_id, attribute_id, value) VALUES (?, ?, NULL)',
            [id, attr.id]
          );
        }
      }

      // Single history row on create: RFID tagged when a tag is set, else Initial placement.
      if (shouldLogRfidTagMovement(null, rfid_tag)) {
        await insertRfidTagMovement(conn, id, locationId);
      } else {
        await conn.query(
          'INSERT INTO movement_history (asset_id, from_location_id, to_location_id, notes) VALUES (?, NULL, ?, ?)',
          [id, locationId, 'Initial placement']
        );
      }

      await consumeUnassignedTag(rfid_tag, conn);

      return id;
    });
  } catch (txErr) {
    if (req.file?.path) {
      try { await fs.unlink(req.file.path); } catch {}
    }
    if (txErr.licenseErr) {
      return res.status(txErr.licenseErr.status).json(txErr.licenseErr.body);
    }
    throw txErr;
  }

  setImmediate(() => runRules().catch(e => console.error('Rule engine error:', e.message)));
  await audit.log('Asset', 'Added', `Asset "${name}" (Asset ID / Serial: ${assetCode}) was added`, req.auditUser, req.auditUserId);
  res.status(201).json({ id: assetId, image_url: imageUrl, is_custom_image: isCustom });
  } catch (err) { next(err); }
});

router.put('/:id', requireModify('asset'), optionalImageUpload('assets'), async (req, res, next) => {
  try {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ message: 'Invalid asset ID' });

  const scopeErr = await assertAssetInScope(req.authz, res, id);
  if (scopeErr) return scopeErr;

  const { rfid_tag, tag_type_id, vendor_id, name, asset_type_id, current_location_id, status, description, asset_inventory_status } = req.body;
  const assetCodeProvided = req.body.asset_code !== undefined;
  const assetCode = trimField(req.body.asset_code);

  const payloadErr = assertAssetPayload(req.authz, res, { asset_type_id, current_location_id });
  if (payloadErr) return payloadErr;

  // --- Mandatory field validation ---
  const editErrors = [];
  if (assetCodeProvided && !assetCode) editErrors.push('Asset ID / Asset Serial is required');
  if (!name || !name.toString().trim()) editErrors.push('Asset name is required');
  if (!asset_type_id) editErrors.push('Asset type is required');
  if (!current_location_id) editErrors.push('Location is required');
  if (!status || !status.toString().trim()) editErrors.push('Status is required');
  if (assetCode && (await isAssetCodeTaken(assetCode, id))) editErrors.push(`Asset ID / Asset Serial "${assetCode}" is already used by another asset`);
  if (asset_inventory_status !== undefined && asset_inventory_status !== null && asset_inventory_status !== '') {
    const st = normalizeAssetInventoryStatus(asset_inventory_status, 'in_inventory');
    if (!st) editErrors.push(`asset_inventory_status must be one of: ${ASSET_INVENTORY_STATUSES.join(', ')}`);
  }
  validateOptionalRfidTag(rfid_tag, editErrors);
  if (editErrors.length) return res.status(400).json({ message: editErrors.join('; ') });

  const [existing] = await db.query(
    'SELECT asset_code, current_location_id, rfid_tag, asset_inventory_status, image_url, is_custom_image, asset_type_id FROM assets WHERE id = ?',
    [id]
  );
  if (!existing.length) return res.status(404).json({ message: 'Not found' });

  const nextRfid = rfid_tag || null;
  const needsTagSlot = taggedSlotsNeeded(existing[0].rfid_tag, nextRfid) > 0;

  let invStatus =
    asset_inventory_status !== undefined && asset_inventory_status !== null && asset_inventory_status !== ''
      ? normalizeAssetInventoryStatus(asset_inventory_status, existing[0].asset_inventory_status || 'pending')
      : existing[0].asset_inventory_status || 'pending';
  // A reader scan is what confirms inventory. Saving the asset on the web does not.
  if (existing[0].asset_inventory_status === 'pending' && invStatus === 'in_inventory') {
    invStatus = 'pending';
  }

  const imagePatch = await resolveAssetImageOnUpdate({
    existing: existing[0],
    file: req.file || null,
    removeCustomImage: truthyFormFlag(req.body.remove_custom_image),
    newAssetTypeId: asset_type_id,
  });

  const updateSql = `UPDATE assets SET asset_code = ?, rfid_tag = ?, tag_type_id = ?, vendor_id = ?, name = ?,
      asset_type_id = ?, current_location_id = ?, status = ?, description = ?, asset_inventory_status = ?,
      image_url = ?, is_custom_image = ? WHERE id = ?`;
  const updateParams = [
    assetCode || existing[0].asset_code, nextRfid, tag_type_id || null, vendor_id || null, name, asset_type_id,
    current_location_id || null, status, description || null, invStatus,
    imagePatch.imageUrl, imagePatch.isCustom, id,
  ];

  const oldLocation = existing[0].current_location_id;
  const locId = current_location_id || oldLocation;

  const applyUpdate = async (executor) => {
    await executor.query(updateSql, updateParams);
    if (current_location_id && current_location_id != oldLocation) {
      await executor.query(
        'INSERT INTO movement_history (asset_id, from_location_id, to_location_id, notes) VALUES (?, ?, ?, ?)',
        [id, oldLocation, current_location_id, req.body.notes || null]
      );
    }
    if (shouldLogRfidTagMovement(existing[0].rfid_tag, nextRfid) && locId) {
      await insertRfidTagMovement(executor, id, locId);
    }
    await consumeUnassignedTag(nextRfid, executor);
  };

  try {
    if (needsTagSlot) {
      await withTransaction(db, async (conn) => {
        const licenseErr = await assertCanCreateAssets(1, conn);
        if (licenseErr) {
          const e = new Error(licenseErr.body?.message || 'Asset license limit');
          e.licenseErr = licenseErr;
          throw e;
        }
        await applyUpdate(conn);
      });
    } else {
      await applyUpdate(db);
    }
  } catch (txErr) {
    if (txErr.licenseErr) {
      return res.status(txErr.licenseErr.status).json(txErr.licenseErr.body);
    }
    throw txErr;
  }

  if (current_location_id && current_location_id != oldLocation) {
    setImmediate(() => runRules().catch(e => console.error('Rule engine error:', e.message)));
  }
  await audit.log('Asset', 'Modified', `Asset ID ${id} was updated`, req.auditUser, req.auditUserId);
  res.json({
    message: 'Updated',
    image_url: imagePatch.imageUrl,
    is_custom_image: imagePatch.isCustom,
  });
  } catch (err) { next(err); }
});

router.delete('/bulk', requireDelete('asset'), async (req, res, next) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || !ids.length)
      return res.status(400).json({ message: 'ids array is required' });

    for (const rawId of ids) {
      const scopeErr = await assertAssetInScope(req.authz, res, rawId);
      if (scopeErr) return scopeErr;
    }

    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await db.query(`SELECT name, asset_code FROM assets WHERE id IN (${placeholders})`, ids);
    await db.query(`DELETE FROM assets WHERE id IN (${placeholders})`, ids);

    for (const row of rows)
      await audit.log('Asset', 'Deleted', `Asset "${row.name}" (Asset ID / Serial: ${row.asset_code}) was deleted`, req.auditUser, req.auditUserId);

    res.json({ message: `${rows.length} asset(s) deleted` });
  } catch (err) { next(err); }
});

router.delete('/:id', requireDelete('asset'), async (req, res, next) => {
  try {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ message: 'Invalid asset ID' });

  const scopeErr = await assertAssetInScope(req.authz, res, id);
  if (scopeErr) return scopeErr;

  const [rows] = await db.query(
    'SELECT name, asset_code, image_url, is_custom_image FROM assets WHERE id = ?',
    [id]
  );
  if (!rows.length) return res.status(404).json({ message: 'Asset not found' });

  await cleanupAssetImageOnDelete(rows[0]);
  await db.query('DELETE FROM assets WHERE id = ?', [id]);
  await audit.log('Asset', 'Deleted', `Asset "${rows[0].name}" (Asset ID / Serial: ${rows[0].asset_code}) was deleted`, req.auditUser, req.auditUserId);
  res.json({ message: 'Deleted' });
  } catch (err) { next(err); }
});

module.exports = router;
