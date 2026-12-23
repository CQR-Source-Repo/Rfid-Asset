const {
  chunkArray,
  withTransaction,
  parseListAttributeCell,
  mergeListOptionValues,
  ensureAttributeListOptions,
  applyListAttributeDefault,
} = require('../lib/importHelpers');
const {
  RFID_TAG_MOVEMENT_NOTE,
  normalizeRfidTag,
  isValidRfidTag,
  shouldLogRfidTagMovement,
} = require('../lib/rfidMovements');
const { assertCanCreateAssets, isTaggedRfid, taggedSlotsNeeded } = require('../lib/siteLicense');

const ASSET_COLS =
  'asset_code, name, rfid_tag, tag_type_id, vendor_id, asset_type_id, current_location_id, status, description, asset_inventory_status';

/**
 * Ensure attribute definitions exist; returns Map keyed by `${typeId}:${attrNameLower}` -> attrId
 */
function buildAttrLookup(allTypeAttrs) {
  const byType = {};
  allTypeAttrs.forEach((a) => {
    if (!byType[a.asset_type_id]) byType[a.asset_type_id] = [];
    byType[a.asset_type_id].push(a);
  });
  return { byType, list: allTypeAttrs };
}

function getAttrId(attrState, typeId, attrName) {
  const list = attrState.byType[typeId] || [];
  const hit = list.find((a) => a.name.toLowerCase() === attrName.toLowerCase());
  return hit ? hit.id : null;
}

function registerAttr(attrState, typeId, attrId, attrName, attrType) {
  if (!attrState.byType[typeId]) attrState.byType[typeId] = [];
  const existing = attrState.byType[typeId].find((a) => a.id === attrId);
  if (existing) {
    if (attrType && !existing.attr_type) existing.attr_type = attrType;
    return;
  }
  attrState.byType[typeId].push({
    id: attrId,
    name: attrName,
    asset_type_id: typeId,
    attr_type: attrType || null,
  });
}

function getAttrMeta(attrState, typeId, attrName) {
  const list = attrState.byType[typeId] || [];
  return list.find((a) => a.name.toLowerCase() === attrName.toLowerCase()) || null;
}

async function ensureMissingAttributes(conn, attrState, rows) {
  const pending = new Map();
  const typeUpdates = []; // existing attrs whose import type should win (e.g. string → list)

  for (const row of rows) {
    const typeId = row._typeId;
    if (!typeId || !row.attributes) continue;
    for (const attrName of Object.keys(row.attributes)) {
      const key = `${typeId}:${attrName.toLowerCase()}`;
      const attrType = (row.attrTypes && row.attrTypes[attrName]) || 'string';
      const existingId = getAttrId(attrState, typeId, attrName);
      if (existingId) {
        const meta = getAttrMeta(attrState, typeId, attrName);
        if (attrType === 'list' && meta?.attr_type && meta.attr_type !== 'list') {
          typeUpdates.push({ id: existingId, attr_type: 'list' });
          meta.attr_type = 'list';
        }
        continue;
      }
      if (pending.has(key)) continue;
      pending.set(key, { typeId, attrName, attrType });
    }
  }

  if (typeUpdates.length) {
    for (const batch of chunkArray(typeUpdates, 100)) {
      const ids = batch.map((u) => u.id);
      const whens = batch.map(() => 'WHEN ? THEN ?').join(' ');
      const params = [];
      batch.forEach((u) => params.push(u.id, u.attr_type));
      params.push(...ids);
      await conn.query(
        `UPDATE asset_type_attributes
         SET attr_type = CASE id ${whens} END
         WHERE id IN (${ids.map(() => '?').join(',')})`,
        params
      );
    }
  }

  if (pending.size) {
    const entries = [...pending.values()];
    for (const batch of chunkArray(entries, 100)) {
      const placeholders = batch.map(() => '(?,?,?)').join(',');
      const vals = batch.flatMap((e) => [e.typeId, e.attrName, e.attrType]);
      await conn.query(
        `INSERT IGNORE INTO asset_type_attributes (asset_type_id, name, attr_type) VALUES ${placeholders}`,
        vals
      );
    }

    const typeIds = [...new Set(entries.map((e) => e.typeId))];
    const [fresh] = await conn.query(
      `SELECT id, asset_type_id, name, attr_type FROM asset_type_attributes WHERE asset_type_id IN (${typeIds.map(() => '?').join(',')})`,
      typeIds
    );
    fresh.forEach((a) =>
      registerAttr(attrState, a.asset_type_id, a.id, a.name, a.attr_type)
    );
  }

  await ensureListOptionsFromImportRows(conn, attrState, rows);
}

/**
 * For list-typed attributes, persist dropdown options from import cells.
 * Cells may be a single choice ("yes"), a definition ("yes,no"),
 * or a definition with a default ("yes,no | yes").
 */
async function ensureListOptionsFromImportRows(conn, attrState, rows) {
  const optionsByAttrId = new Map();
  const defaultsByAttrId = new Map();

  for (const row of rows) {
    const typeId = row._typeId;
    if (!typeId || !row.attributes) continue;
    for (const [attrName, attrVal] of Object.entries(row.attributes)) {
      const meta = getAttrMeta(attrState, typeId, attrName);
      const attrType =
        meta?.attr_type || (row.attrTypes && row.attrTypes[attrName]) || null;
      if (attrType !== 'list') continue;
      const attrId = meta?.id || getAttrId(attrState, typeId, attrName);
      if (!attrId) continue;
      const parsed = parseListAttributeCell(attrVal);
      if (parsed.error) continue;
      if (parsed.options.length) {
        optionsByAttrId.set(
          attrId,
          mergeListOptionValues(optionsByAttrId.get(attrId) || [], parsed.options)
        );
      }
      if (parsed.defaultValue && !defaultsByAttrId.has(attrId)) {
        defaultsByAttrId.set(attrId, parsed.defaultValue);
      }
    }
  }

  for (const [attrId, options] of optionsByAttrId) {
    await ensureAttributeListOptions(conn, attrId, options);
  }
  for (const [attrId, defaultValue] of defaultsByAttrId) {
    await applyListAttributeDefault(conn, attrId, defaultValue);
  }
}

async function bulkUpsertAttributeValues(conn, pairs) {
  if (!pairs.length) return;
  for (const batch of chunkArray(pairs, 400)) {
    const placeholders = batch.map(() => '(?,?,?)').join(',');
    const vals = batch.flatMap(([assetId, attrId, value]) => [assetId, attrId, value]);
    await conn.query(
      `INSERT INTO asset_attribute_values (asset_id, attribute_id, value) VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE value = VALUES(value)`,
      vals
    );
  }
}

function collectAttributePairs(rows, attrState, assetIdForRow) {
  const pairs = [];
  for (const row of rows) {
    const assetId = assetIdForRow(row);
    if (!assetId || !row.attributes || !row._typeId) continue;
    for (const [attrName, attrVal] of Object.entries(row.attributes)) {
      const attrId = getAttrId(attrState, row._typeId, attrName);
      if (!attrId) continue;

      const meta = getAttrMeta(attrState, row._typeId, attrName);
      const attrType =
        meta?.attr_type || (row.attrTypes && row.attrTypes[attrName]) || null;

      if (attrType === 'list') {
        const parsed = parseListAttributeCell(attrVal);
        // "yes,no" → create dropdown options; still write a value row so the
        // Attributes tab shows the field. "yes,no | yes" stores the default.
        if (parsed.error || !parsed.selectedValue) {
          pairs.push([assetId, attrId, '']);
          continue;
        }
        pairs.push([assetId, attrId, parsed.selectedValue]);
        continue;
      }

      if (attrVal === '' && attrVal !== 0) continue;
      pairs.push([assetId, attrId, attrVal]);
    }
  }
  return pairs;
}

async function batchInsertAssets(conn, rows) {
  if (!rows.length) return [];
  const placeholders = rows.map(() => '(?,?,?,?,?,?,?,?,?,?)').join(',');
  const vals = rows.flatMap((row) => [
    row.asset_code,
    row.name,
    row.rfid_tag || null,
    row.tag_type_id || null,
    row.vendor_id || null,
    row._typeId,
    row._locationId,
    row.status || 'active',
    row.description || null,
    'pending',
  ]);
  const [result] = await conn.query(
    `INSERT INTO assets (${ASSET_COLS}) VALUES ${placeholders}`,
    vals
  );
  const firstId = result.insertId;
  return rows.map((row, i) => ({ row, assetId: firstId + i }));
}

async function batchUpdateAssets(conn, rows) {
  if (!rows.length) return;
  const placeholders = rows.map(() => '(?,?,?,?,?,?,?,?,?,?)').join(',');
  const vals = rows.flatMap((row) => [
    row._existingId,
    row.asset_code,
    row.name,
    row.rfid_tag || null,
    row.tag_type_id || null,
    row.vendor_id || null,
    row._typeId,
    row._locationId,
    row.status || 'active',
    row.description || null,
  ]);
  await conn.query(
    `INSERT INTO assets (id, asset_code, name, rfid_tag, tag_type_id, vendor_id, asset_type_id, current_location_id, status, description)
     VALUES ${placeholders}
     ON DUPLICATE KEY UPDATE
       asset_code = VALUES(asset_code),
       name = VALUES(name),
       rfid_tag = VALUES(rfid_tag),
       tag_type_id = VALUES(tag_type_id),
       vendor_id = VALUES(vendor_id),
       asset_type_id = VALUES(asset_type_id),
       current_location_id = VALUES(current_location_id),
       status = VALUES(status),
       description = VALUES(description)`,
    vals
  );
}

/** movements: [assetId, fromLocationId, toLocationId, notes] */
async function batchInsertMovements(conn, movements) {
  if (!movements.length) return;
  for (const batch of chunkArray(movements, 400)) {
    const placeholders = batch.map(() => '(?,?,?,?)').join(',');
    const vals = batch.flatMap(([assetId, fromLoc, toLoc, notes]) => [
      assetId,
      fromLoc,
      toLoc,
      notes,
    ]);
    await conn.query(
      `INSERT INTO movement_history (asset_id, from_location_id, to_location_id, notes) VALUES ${placeholders}`,
      vals
    );
  }
}

async function executeAssetChunk(conn, rows, attrState) {
  let inserted = 0;
  let updated = 0;
  let errors = 0;

  const valid = [];
  for (const row of rows) {
    if (row._status === 'error') {
      errors++;
      continue;
    }
    if (!row.asset_code || !row._locationId || !row._typeId) {
      errors++;
      continue;
    }
    if (normalizeRfidTag(row.rfid_tag) && !isValidRfidTag(row.rfid_tag)) {
      errors++;
      continue;
    }
    valid.push(row);
  }

  const inserts = valid.filter((r) => r._status === 'insert');
  const updates = valid.filter((r) => r._status === 'update');

  await ensureMissingAttributes(conn, attrState, valid);

  if (updates.length) {
    for (const batch of chunkArray(updates, 200)) {
      const ids = batch.map((r) => r._existingId);
      const [existingRows] = await conn.query(
        `SELECT id, rfid_tag FROM assets WHERE id IN (${ids.map(() => '?').join(',')})`,
        ids
      );
      const rfidById = new Map(existingRows.map((r) => [r.id, r.rfid_tag]));
      await batchUpdateAssets(conn, batch);
      updated += batch.length;
      const rfidMovements = [];
      for (const row of batch) {
        if (shouldLogRfidTagMovement(rfidById.get(row._existingId), row.rfid_tag) && row._locationId) {
          rfidMovements.push([row._existingId, row._locationId, row._locationId, RFID_TAG_MOVEMENT_NOTE]);
        }
      }
      await batchInsertMovements(conn, rfidMovements);
    }
    const attrPairs = collectAttributePairs(updates, attrState, (r) => r._existingId);
    await bulkUpsertAttributeValues(conn, attrPairs);
  }

  if (inserts.length) {
    for (const batch of chunkArray(inserts, 200)) {
      const linked = await batchInsertAssets(conn, batch);
      inserted += linked.length;
      const idByAssetCode = new Map(linked.map(({ row, assetId }) => [row.asset_code, assetId]));
      // One history row per new asset: RFID tagged when a tag is present, else Imported.
      // Writing both at the same second made Trace History show duplicate lines.
      const movements = [];
      for (const { assetId, row } of linked) {
        if (isValidRfidTag(row.rfid_tag)) {
          movements.push([assetId, row._locationId, row._locationId, RFID_TAG_MOVEMENT_NOTE]);
        } else {
          movements.push([assetId, row._locationId, null, 'Imported']);
        }
      }
      await batchInsertMovements(conn, movements);
      const attrPairs = collectAttributePairs(batch, attrState, (row) => idByAssetCode.get(row.asset_code));
      await bulkUpsertAttributeValues(conn, attrPairs);
    }
  }

  return { inserted, updated, errors };
}

/**
 * Execute asset import in transactional chunks.
 */
/** Newly tagged assets this import would add. Untagged inserts and tag removals do not consume a slot. */
async function countNewTaggedSlots(db, rows) {
  const valid = (rows || []).filter((r) => r && r._status !== 'error');
  let net = 0;
  const updateIds = [];
  for (const row of valid) {
    if (row._status === 'insert' && isTaggedRfid(row.rfid_tag)) net += 1;
    if (row._status === 'update' && row._existingId) updateIds.push(row._existingId);
  }
  if (updateIds.length) {
    const [existing] = await db.query(
      `SELECT id, rfid_tag FROM assets WHERE id IN (${updateIds.map(() => '?').join(',')})`,
      updateIds
    );
    const rfidById = new Map(existing.map((row) => [row.id, row.rfid_tag]));
    for (const row of valid) {
      if (row._status !== 'update' || !row._existingId) continue;
      const previous = rfidById.get(row._existingId);
      net += taggedSlotsNeeded(previous, row.rfid_tag);
      if (isTaggedRfid(previous) && !isTaggedRfid(row.rfid_tag)) net -= 1;
    }
  }
  return Math.max(0, net);
}

async function executeAssetsImport(db, rows) {
  const taggedSlots = await countNewTaggedSlots(db, rows);
  if (taggedSlots > 0) {
    const licenseErr = await assertCanCreateAssets(taggedSlots);
    if (licenseErr) {
      const err = new Error(licenseErr.body.message);
      err.status = licenseErr.status;
      err.code = licenseErr.body.code;
      err.body = licenseErr.body;
      throw err;
    }
  }

  const [allTypeAttrs] = await db.query(
    'SELECT id, asset_type_id, name, attr_type FROM asset_type_attributes'
  );
  const attrState = buildAttrLookup(allTypeAttrs);
  // Keep attr_type on lookup entries so list-option sync works for existing attrs.
  allTypeAttrs.forEach((a) => {
    const list = attrState.byType[a.asset_type_id] || [];
    const hit = list.find((x) => x.id === a.id);
    if (hit) hit.attr_type = a.attr_type;
  });

  let inserted = 0;
  let updated = 0;
  let errors = 0;

  for (const chunk of chunkArray(rows, 500)) {
    try {
      const stats = await withTransaction(db, (conn) => executeAssetChunk(conn, chunk, attrState));
      inserted += stats.inserted;
      updated += stats.updated;
      errors += stats.errors;
    } catch (e) {
      console.error('Import chunk error:', e.message);
      errors += chunk.filter((r) => r._status !== 'error').length;
    }
  }

  return { inserted, updated, errors };
}

module.exports = { executeAssetsImport };
