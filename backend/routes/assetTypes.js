const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const { trimAttrName } = require('../attributeNameUtil');
const resourceImages = require('../controllers/resourceImages');
const { uploadImageMiddleware, handleMulterImageError } = require('../helper/upload');
const { optionalImageUpload } = require('../middleware/optionalImageUpload');
const {
  applyAssetTypeImageUpdate,
  cleanupAssetTypeImageOnDelete,
  parseAttributesField,
  truthyFormFlag,
  safeUnlinkImageUrl,
  propagateTypeImageToInheritedAssets,
} = require('../controllers/imageInheritance');
const { publicUrlForStoredFile, ENTITY_UPLOAD_SUBDIR } = require('../helper/upload');
const { assertAssetTypeAccess } = require('../lib/userAuthz');
const { filterAttributesByPrivilege } = require('../lib/assetScope');
const { requireModify, requireDelete } = require('../middleware/requireAuthz');
const {
  normalizeAssetTypeName,
  findAssetTypeNameConflict,
} = require('../lib/assetTypeName');

function blankToNull(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

/** List defaults must be one of the attribute options. Returns the option spelling. */
function canonicalListDefault(attrType, defaultValue, listOptions) {
  const def = blankToNull(defaultValue);
  if (attrType !== 'list' || !def) return { value: def, error: null };
  const hit = (listOptions || [])
    .map((option) => String(option || '').trim())
    .find((option) => option && option.toLowerCase() === def.toLowerCase());
  if (!hit) return { value: null, error: `List default "${def}" must match one of the options` };
  return { value: hit, error: null };
}

async function loadAttributeSnapshot(attrId) {
  const [[row]] = await db.query(
    'SELECT attr_type, default_value FROM asset_type_attributes WHERE id = ?',
    [attrId]
  );
  if (!row) return null;
  const [opts] = await db.query(
    'SELECT option_value FROM attribute_list_options WHERE attribute_id = ? ORDER BY sort_order, id',
    [attrId]
  );
  return {
    attr_type: row.attr_type,
    default_value: blankToNull(row.default_value),
    options: opts.map((o) => String(o.option_value).trim()),
  };
}

/** Give every asset of the type a value row for this attribute (pre-filled with the default). */
async function ensureAttributeValueRows(typeId, attrId, defaultValue) {
  await db.query(
    `INSERT IGNORE INTO asset_attribute_values (asset_id, attribute_id, value)
     SELECT a.id, ?, ? FROM assets a WHERE a.asset_type_id = ?`,
    [attrId, blankToNull(defaultValue), typeId]
  );
}

/**
 * Push an attribute definition change onto existing assets of the type:
 * - renamed list options are renamed in stored values (matched by position; reorders are ignored)
 * - a new default fills assets whose value is empty or still the previous default
 */
async function propagateAttributeUpdate(typeId, attrId, before) {
  const after = await loadAttributeSnapshot(attrId);
  if (!after) return;

  if (before && before.attr_type === 'list' && after.attr_type === 'list') {
    const oldSet = new Set(before.options.map((o) => o.toLowerCase()));
    const newSet = new Set(after.options.map((o) => o.toLowerCase()));
    const n = Math.min(before.options.length, after.options.length);
    for (let i = 0; i < n; i++) {
      const oldOpt = before.options[i];
      const newOpt = after.options[i];
      if (oldOpt === newOpt) continue;
      if (newSet.has(oldOpt.toLowerCase()) || oldSet.has(newOpt.toLowerCase())) continue;
      await db.query(
        `UPDATE asset_attribute_values SET value = ?
         WHERE attribute_id = ? AND LOWER(TRIM(value)) = LOWER(?)`,
        [newOpt, attrId, oldOpt]
      );
    }
  }

  await ensureAttributeValueRows(typeId, attrId, after.default_value);

  const oldDefault = before ? before.default_value : null;
  if (after.default_value && after.default_value !== oldDefault) {
    const params = [after.default_value, attrId];
    let match = "value IS NULL OR TRIM(value) = ''";
    if (oldDefault) {
      match += ' OR value = ?';
      params.push(oldDefault);
    }
    await db.query(
      `UPDATE asset_attribute_values SET value = ? WHERE attribute_id = ? AND (${match})`,
      params
    );
  }
}

router.get('/', async (req, res) => {
  const allowedIds = req.authz?.typeIds ?? null;

  let query = `SELECT at.*, p.name AS parent_name FROM asset_types at LEFT JOIN asset_types p ON at.parent_id = p.id`;
  const params = [];
  if (allowedIds?.length) {
    query += ` WHERE at.id IN (${allowedIds.map(() => '?').join(',')})`;
    params.push(...allowedIds);
  }
  query += ' ORDER BY p.name, at.name';
  const [rows] = await db.query(query, params);
  res.json(rows);
});

// --- Image: multipart field "image" (jpg, jpeg, png, webp; max 5MB) ---
router.post(
  '/:id/image',
  requireModify('asset_type'),
  uploadImageMiddleware('asset_types'),
  handleMulterImageError,
  resourceImages.upload('asset_types')
);
router.delete('/:id/image', requireModify('asset_type'), resourceImages.remove('asset_types'));

router.get('/:id', async (req, res) => {
  const typeErr = assertAssetTypeAccess(req.authz, res, req.params.id);
  if (typeErr) return typeErr;
  const [rows] = await db.query('SELECT * FROM asset_types WHERE id = ?', [req.params.id]);
  if (!rows.length) return res.status(404).json({ message: 'Not found' });
  res.json(rows[0]);
});

router.post('/', requireModify('asset_type'), optionalImageUpload('asset_types'), async (req, res, next) => {
  try {
  const name = normalizeAssetTypeName(req.body.name);
  const { description } = req.body;
  const attributes = parseAttributesField(req.body) ?? req.body.attributes;
  if (!name) {
    return res.status(400).json({ message: 'Name is required' });
  }
  const conflict = await findAssetTypeNameConflict(db, name);
  if (conflict) {
    return res.status(400).json({
      message: `Asset type "${conflict.name}" already exists (names must be unique across all parents)`,
    });
  }

  const attrList = Array.isArray(attributes) ? attributes : [];
  const seenInBatch = new Set();
  for (const attr of attrList) {
    const attrName = trimAttrName(attr.name);
    if (!attrName)
      return res.status(400).json({ message: 'Each attribute must have a non-empty name' });
    if (seenInBatch.has(attrName))
      return res.status(400).json({ message: `Duplicate attribute name in request: "${attrName}"` });
    seenInBatch.add(attrName);
    const listDefault = canonicalListDefault(attr.attr_type || 'string', attr.default_value, attr.list_options);
    if (listDefault.error) return res.status(400).json({ message: listDefault.error });
    attr.default_value = listDefault.value;
  }

  let imageUrl = null;
  if (req.file) {
    imageUrl = publicUrlForStoredFile(ENTITY_UPLOAD_SUBDIR.asset_types, req.file.filename);
  }

  const conn = await db.getConnection();
  let typeId;
  try {
    await conn.beginTransaction();
    const [result] = await conn.query(
      'INSERT INTO asset_types (name, description, parent_id, image_url) VALUES (?, ?, ?, ?)',
      [name, description || null, req.body.parent_id || null, imageUrl]
    );
    typeId = result.insertId;

    for (const attr of attrList) {
      const attrName = trimAttrName(attr.name);
      const attrType = attr.attr_type || 'string';
      const defVal = blankToNull(attr.default_value);
      const [ins] = await conn.query(
        'INSERT INTO asset_type_attributes (asset_type_id, name, attr_type, default_value) VALUES (?, ?, ?, ?)',
        [typeId, attrName, attrType, defVal]
      );
      const attrId = ins.insertId;
      if (attrType === 'list' && attr.list_options && attr.list_options.length) {
        for (let i = 0; i < attr.list_options.length; i++) {
          await conn.query(
            'INSERT INTO attribute_list_options (attribute_id, option_value, sort_order) VALUES (?, ?, ?)',
            [attrId, attr.list_options[i], i]
          );
        }
      }
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    if (imageUrl) await safeUnlinkImageUrl(imageUrl);
    throw err;
  } finally {
    conn.release();
  }

  await audit.log('Asset Type', 'Added', `Asset type "${name}" was created`, req.auditUser, req.auditUserId);
  res.status(201).json({ id: typeId, name, description, image_url: imageUrl });
  } catch (err) { next(err); }
});

router.put('/:id', requireModify('asset_type'), optionalImageUpload('asset_types'), async (req, res, next) => {
  try {
  const typeErr = assertAssetTypeAccess(req.authz, res, req.params.id);
  if (typeErr) return typeErr;
  const typeId = req.params.id;
  const name = normalizeAssetTypeName(req.body.name);
  const { description } = req.body;
  const attributes = parseAttributesField(req.body) ?? req.body.attributes;
  if (!name) {
    return res.status(400).json({ message: 'Name is required' });
  }
  const conflict = await findAssetTypeNameConflict(db, name, typeId);
  if (conflict) {
    return res.status(400).json({
      message: `Asset type "${conflict.name}" already exists (names must be unique across all parents)`,
    });
  }

  const [[typeRow]] = await db.query('SELECT image_url FROM asset_types WHERE id = ?', [typeId]);
  if (!typeRow) return res.status(404).json({ message: 'Not found' });

  // Block setting parent to self or a descendant (would create a cycle — W-ATY-012)
  const newParentId = req.body.parent_id ? Number(req.body.parent_id) : null;
  if (newParentId) {
    if (newParentId === Number(typeId)) {
      return res.status(400).json({ message: 'An asset type cannot be its own parent' });
    }
    const [allTypes] = await db.query('SELECT id, parent_id FROM asset_types');
    const descendants = new Set();
    const collect = (pid) => {
      for (const t of allTypes) {
        if (Number(t.parent_id) === Number(pid) && !descendants.has(t.id)) {
          descendants.add(t.id);
          collect(t.id);
        }
      }
    };
    collect(typeId);
    if (descendants.has(newParentId)) {
      return res.status(400).json({ message: 'Cannot set a child type as parent (would create a loop)' });
    }
  }

  let imageUrl = typeRow.image_url;
  if (truthyFormFlag(req.body.remove_image)) {
    if (imageUrl) await safeUnlinkImageUrl(imageUrl);
    imageUrl = null;
    await propagateTypeImageToInheritedAssets(typeId, null);
  } else if (req.file) {
    imageUrl = await applyAssetTypeImageUpdate(typeId, typeRow.image_url, req.file);
  }

  await db.query('UPDATE asset_types SET name = ?, description = ?, parent_id = ?, image_url = ? WHERE id = ?',
    [name, description, req.body.parent_id || null, imageUrl, typeId]);

  if (attributes && Array.isArray(attributes) && attributes.length) {
    const seenInBatch = new Set();
    for (const attr of attributes) {
      const attrName = trimAttrName(attr.name);
      if (!attrName)
        return res.status(400).json({ message: 'Each attribute must have a non-empty name' });
      if (seenInBatch.has(attrName))
        return res.status(400).json({ message: `Duplicate attribute name in request: "${attrName}"` });
      seenInBatch.add(attrName);
      const listDefault = canonicalListDefault(attr.attr_type || 'string', attr.default_value, attr.list_options);
      if (listDefault.error) return res.status(400).json({ message: listDefault.error });
      attr.default_value = listDefault.value;
    }
    for (const attr of attributes) {
      const attrName = trimAttrName(attr.name);
      const attrType = attr.attr_type || 'string';
      const defVal = blankToNull(attr.default_value);
      if (attr.id != null && attr.id !== '') {
        const [dup] = await db.query(
          'SELECT id FROM asset_type_attributes WHERE asset_type_id = ? AND BINARY TRIM(name) = BINARY ? AND id != ?',
          [typeId, attrName, attr.id]
        );
        if (dup.length)
          return res.status(400).json({ message: `An attribute with the exact name "${attrName}" already exists for this asset type` });
        const before = await loadAttributeSnapshot(attr.id);
        await db.query(
          'UPDATE asset_type_attributes SET name = ?, attr_type = ?, default_value = ? WHERE id = ? AND asset_type_id = ?',
          [attrName, attrType, defVal, attr.id, typeId]
        );
        if (attrType === 'list') {
          await db.query('DELETE FROM attribute_list_options WHERE attribute_id = ?', [attr.id]);
          if (attr.list_options && attr.list_options.length) {
            for (let i = 0; i < attr.list_options.length; i++) {
              await db.query(
                'INSERT INTO attribute_list_options (attribute_id, option_value, sort_order) VALUES (?, ?, ?)',
                [attr.id, attr.list_options[i], i]
              );
            }
          }
        }
        await propagateAttributeUpdate(typeId, attr.id, before);
      } else {
        const [dup] = await db.query(
          'SELECT id FROM asset_type_attributes WHERE asset_type_id = ? AND BINARY TRIM(name) = BINARY ?',
          [typeId, attrName]
        );
        if (dup.length)
          return res.status(400).json({ message: `An attribute with the exact name "${attrName}" already exists for this asset type` });
        const [ins] = await db.query(
          'INSERT INTO asset_type_attributes (asset_type_id, name, attr_type, default_value) VALUES (?, ?, ?, ?)',
          [typeId, attrName, attrType, defVal]
        );
        const attrId = ins.insertId;
        if (attrType === 'list' && attr.list_options && attr.list_options.length) {
          for (let i = 0; i < attr.list_options.length; i++) {
            await db.query(
              'INSERT INTO attribute_list_options (attribute_id, option_value, sort_order) VALUES (?, ?, ?)',
              [attrId, attr.list_options[i], i]
            );
          }
        }
        await ensureAttributeValueRows(typeId, attrId, defVal);
      }
    }
  }

  await audit.log('Asset Type', 'Modified', `Asset type "${name}" was updated`, req.auditUser, req.auditUserId);
  res.json({ message: 'Updated', image_url: imageUrl });
  } catch (err) { next(err); }
});

router.delete('/bulk', requireDelete('asset_type'), async (req, res, next) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || !ids.length)
      return res.status(400).json({ message: 'ids array is required' });

    for (const rawId of ids) {
      const typeErr = assertAssetTypeAccess(req.authz, res, rawId);
      if (typeErr) return typeErr;
    }

    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await db.query(`SELECT name FROM asset_types WHERE id IN (${placeholders})`, ids);
    await db.query(`DELETE FROM asset_types WHERE id IN (${placeholders})`, ids);

    for (const row of rows)
      await audit.log('Asset Type', 'Deleted', `Asset type "${row.name}" was deleted`, req.auditUser, req.auditUserId);

    res.json({ message: `${rows.length} asset type(s) deleted` });
  } catch (err) { next(err); }
});

router.delete('/:id', requireDelete('asset_type'), async (req, res, next) => {
  try {
    const id = req.params.id;
    const typeErr = assertAssetTypeAccess(req.authz, res, id);
    if (typeErr) return typeErr;
    const [[{ assetCount }]] = await db.query(
      'SELECT COUNT(*) AS assetCount FROM assets WHERE asset_type_id = ?',
      [id]
    );
    if (assetCount > 0) {
      return res.status(400).json({
        message: `Cannot delete asset type: ${assetCount} asset(s) are assigned to it.`,
      });
    }
    const [rows] = await db.query('SELECT name, image_url FROM asset_types WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ message: 'Not found' });
    await cleanupAssetTypeImageOnDelete(rows[0]);
    await db.query('DELETE FROM asset_types WHERE id = ?', [id]);
    await audit.log('Asset Type', 'Deleted', `Asset type "${rows[0].name}" was deleted`, req.auditUser, req.auditUserId);
    res.json({ message: 'Deleted' });
  } catch (err) { next(err); }
});

// --- Attributes ---

// Get all attributes for an asset type (with list options)
router.get('/:id/attributes', async (req, res) => {
  const typeErr = assertAssetTypeAccess(req.authz, res, req.params.id);
  if (typeErr) return typeErr;
  const [attrs] = await db.query(
    'SELECT * FROM asset_type_attributes WHERE asset_type_id = ? ORDER BY sort_order, id',
    [req.params.id]
  );
  const seen = new Set();
  const deduped = [];
  for (const attr of attrs) {
    const key = trimAttrName(attr.name);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(attr);
  }
  for (const attr of deduped) {
    if (attr.attr_type === 'list') {
      const [opts] = await db.query(
        'SELECT * FROM attribute_list_options WHERE attribute_id = ? ORDER BY sort_order, id',
        [attr.id]
      );
      attr.list_options = opts;
    } else {
      attr.list_options = [];
    }
  }
  res.json(filterAttributesByPrivilege(deduped, req.authz));
});

// Add attribute to asset type
router.post('/:id/attributes', requireModify('asset_type'), async (req, res) => {
  const typeErr = assertAssetTypeAccess(req.authz, res, req.params.id);
  if (typeErr) return typeErr;
  const { attr_type, default_value, list_options } = req.body;
  const name = trimAttrName(req.body.name);
  if (!name)
    return res.status(400).json({ message: 'Attribute name is required' });

  const [dup] = await db.query(
    'SELECT id FROM asset_type_attributes WHERE asset_type_id = ? AND BINARY TRIM(name) = BINARY ?',
    [req.params.id, name]
  );
  if (dup.length)
    return res.status(400).json({ message: `An attribute with the exact name "${name}" already exists for this asset type` });

  const listDefault = canonicalListDefault(attr_type, default_value, list_options);
  if (listDefault.error) return res.status(400).json({ message: listDefault.error });

  const [result] = await db.query(
    'INSERT INTO asset_type_attributes (asset_type_id, name, attr_type, default_value) VALUES (?, ?, ?, ?)',
    [req.params.id, name, attr_type, listDefault.value]
  );
  const attrId = result.insertId;

  // Save list options if type is list
  if (attr_type === 'list' && list_options && list_options.length) {
    for (let i = 0; i < list_options.length; i++) {
      await db.query(
        'INSERT INTO attribute_list_options (attribute_id, option_value, sort_order) VALUES (?, ?, ?)',
        [attrId, list_options[i], i]
      );
    }
  }

  await ensureAttributeValueRows(req.params.id, attrId, listDefault.value);

  res.status(201).json({ id: attrId, name, attr_type });
});

// Update attribute
router.put('/:typeId/attributes/:attrId', requireModify('asset_type'), async (req, res) => {
  const typeErr = assertAssetTypeAccess(req.authz, res, req.params.typeId);
  if (typeErr) return typeErr;
  const { attr_type, default_value, list_options } = req.body;
  const name = trimAttrName(req.body.name);
  if (!name)
    return res.status(400).json({ message: 'Attribute name is required' });

  const [dup] = await db.query(
    'SELECT id FROM asset_type_attributes WHERE asset_type_id = ? AND BINARY TRIM(name) = BINARY ? AND id != ?',
    [req.params.typeId, name, req.params.attrId]
  );
  if (dup.length)
    return res.status(400).json({ message: `An attribute with the exact name "${name}" already exists for this asset type` });

  const listDefault = canonicalListDefault(attr_type, default_value, list_options);
  if (listDefault.error) return res.status(400).json({ message: listDefault.error });

  const before = await loadAttributeSnapshot(req.params.attrId);
  await db.query(
    'UPDATE asset_type_attributes SET name = ?, attr_type = ?, default_value = ? WHERE id = ? AND asset_type_id = ?',
    [name, attr_type, listDefault.value, req.params.attrId, req.params.typeId]
  );
  if (attr_type === 'list') {
    await db.query('DELETE FROM attribute_list_options WHERE attribute_id = ?', [req.params.attrId]);
    if (list_options && list_options.length) {
      for (let i = 0; i < list_options.length; i++) {
        await db.query(
          'INSERT INTO attribute_list_options (attribute_id, option_value, sort_order) VALUES (?, ?, ?)',
          [req.params.attrId, list_options[i], i]
        );
      }
    }
  }
  await propagateAttributeUpdate(req.params.typeId, req.params.attrId, before);
  res.json({ message: 'Updated' });
});

// Delete attribute
router.delete('/:typeId/attributes/:attrId', requireDelete('asset_type'), async (req, res) => {
  const typeErr = assertAssetTypeAccess(req.authz, res, req.params.typeId);
  if (typeErr) return typeErr;
  // Remove all stored values for this attribute across all assets
  await db.query('DELETE FROM asset_attribute_values WHERE attribute_id = ?', [req.params.attrId]);
  // Remove list options
  await db.query('DELETE FROM attribute_list_options WHERE attribute_id = ?', [req.params.attrId]);
  // Remove the attribute definition
  await db.query('DELETE FROM asset_type_attributes WHERE id = ? AND asset_type_id = ?',
    [req.params.attrId, req.params.typeId]);
  res.json({ message: 'Deleted' });
});

module.exports = router;
