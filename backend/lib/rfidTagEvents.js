/**
 * Tag read ingestion (POST /api/tag-reads) and asset integration.
 *
 * - tag_events: INSERT IGNORE on uk_tag_event (reader_name, tid, event_type, event_time)
 *   so repeated batches from the middleware service are idempotent. MONITORING reads
 *   keep one row per EPC per reader, updated in place by newer reads.
 * - Known tag (assets.rfid_tag = epc or tid): rfid_last_seen_at is updated for every
 *   accepted read.
 * - A read in the MISSING_ZONE_NAME zone ("Bin Zone Out") marks the asset missing from
 *   previousZoneName; a later non-OUT read marks it in inventory again ("Found at").
 * - Other OUT reads never move an asset. Otherwise the read's location (`location`, else
 *   `zoneName`) is matched by name to Locations (case-insensitive). A different location
 *   moves the asset there with the read's time; the same location only updates last
 *   seen. An unknown name creates a top-level location; a name matching several
 *   locations does not move the asset. Reads older than the asset's last movement never
 *   move it.
 * - Unknown 24-character EPC: recorded once in unassigned_tags (source 'fixed-reader').
 *   A tag already listed (from any source) only gets its last_seen_at moved forward.
 */

const { validationError } = require('./apiEnvelope');
const { parseIso, toSqlLocal, nowSql } = require('./rfidTime');
const { isValidRfidTag } = require('./rfidMovements');
const { normalizeName, nameKey } = require('../services/locationNameService');

/** Same lock as services/locationNameService, so manual and RFID-created names never clash. */
const LOCATION_LOCK = 'locations_name';

const MAX_BATCH = 100;
const EVENT_TYPES = new Set(['IN', 'OUT', 'SEEN']);
const MODES = new Set(['IN', 'OUT', 'MONITORING', 'IN/OUT']);
const UNASSIGNED_SOURCE = 'fixed-reader';

/** A read in this zone means the asset left its previous zone and is now missing. */
const MISSING_ZONE_NAME = 'Bin Zone Out';
const MISSING_NOTE = 'Missing from';
const FOUND_NOTE = 'Found at';

function str(value, field, { required = false, max = 128 } = {}) {
  if (value === undefined || value === null) {
    if (required) throw validationError(`${field} is required.`, field);
    return '';
  }
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw validationError(`${field} must be a string.`, field);
  }
  const s = String(value).trim();
  if (required && !s) throw validationError(`${field} is required.`, field);
  if (s.length > max) throw validationError(`${field} is too long (max ${max} characters).`, field);
  return s;
}

function int(value, field, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) throw validationError(`${field} must be a number.`, field);
  return Math.round(n);
}

/** Validate the whole batch up front; any invalid read rejects the batch with 400. */
function parseBatch(body) {
  const reads = body && body.reads;
  if (!Array.isArray(reads)) throw validationError('reads must be an array.', 'reads');
  if (reads.length === 0) throw validationError('reads must contain at least one read.', 'reads');
  if (reads.length > MAX_BATCH) {
    throw validationError(`A batch can contain at most ${MAX_BATCH} reads.`, 'reads');
  }

  return reads.map((r, i) => {
    const at = (f) => `reads[${i}].${f}`;
    if (!r || typeof r !== 'object') throw validationError(`reads[${i}] must be an object.`, `reads[${i}]`);

    const eventType = str(r.eventType, at('eventType'), { required: true, max: 16 }).toUpperCase();
    if (!EVENT_TYPES.has(eventType)) {
      throw validationError('eventType must be IN, OUT, or SEEN.', at('eventType'));
    }
    const modeRaw = str(r.mode, at('mode'), { max: 32 }).toUpperCase().replace(/\s+/g, '');
    if (modeRaw && !MODES.has(modeRaw)) {
      throw validationError('mode must be IN, OUT, MONITORING, or IN/OUT.', at('mode'));
    }
    const timestampRaw = str(r.timestamp, at('timestamp'), { required: true, max: 64 });
    const eventDate = parseIso(timestampRaw);
    if (!eventDate) throw validationError('timestamp must be an ISO 8601 date-time.', at('timestamp'));

    return {
      epc: str(r.epc, at('epc'), { required: true }),
      tid: str(r.tid, at('tid'), { required: true }),
      antennaPort: int(r.antennaPort, at('antennaPort'), 0),
      rssi: int(r.rssi, at('rssi'), 0),
      readerName: str(r.readerName, at('readerName'), { required: true }),
      readerType: str(r.readerType, at('readerType'), { max: 64 }),
      ipAddress: str(r.ipAddress, at('ipAddress'), { max: 64 }),
      mode: modeRaw,
      location: str(r.location, at('location')),
      zoneName: str(r.zoneName, at('zoneName')),
      previousZoneName: str(r.previousZoneName, at('previousZoneName')),
      eventType,
      eventDate,
    };
  });
}

function defaultMode(eventType) {
  if (eventType === 'IN') return 'IN';
  if (eventType === 'OUT') return 'OUT';
  return 'MONITORING';
}

/**
 * Insert a validated batch inside the caller's transaction.
 * Call releaseLocationLock(conn) after commit / rollback.
 * @returns {Promise<{accepted:number, duplicates:number, assetsMatched:number, unassignedTags:number,
 *   unknownReaders:string[], movementsLogged:number, locationsChanged:number,
 *   locationsCreated:string[], ambiguousLocations:string[]}>}
 */
async function ingestBatch(conn, reads) {
  const names = [...new Set(reads.map((r) => r.readerName))];
  const [readerRows] = await conn.query(
    'SELECT id, name, reader_type, ip_address, mode, license_issued_at FROM readers WHERE name IN (?)',
    [names]
  );
  const readerByName = new Map(readerRows.map((r) => [r.name.toLowerCase(), r]));

  const accepted = [];
  const unlicensedReaders = new Set();
  let unlicensedReadCount = 0;
  const ordered = [...reads].sort((a, b) => a.eventDate - b.eventDate);
  for (const r of ordered) {
    const reader = readerByName.get(r.readerName.toLowerCase());
    // Known reader without a license slot: reject (hard). Unknown names stay in unknownReaders.
    if (reader && !reader.license_issued_at) {
      unlicensedReaders.add(reader.name);
      unlicensedReadCount += 1;
      continue;
    }
    const row = {
      ...r,
      readerType: r.readerType || reader?.reader_type || '',
      ipAddress: r.ipAddress || reader?.ip_address || '',
      mode: r.mode || reader?.mode || defaultMode(r.eventType),
    };
    const stored = row.mode === 'MONITORING'
      ? await upsertMonitoringEvent(conn, row)
      : await insertTagEvent(conn, row);
    if (stored) accepted.push({ ...row, reader });
  }

  const perReader = new Map();
  for (const r of accepted) {
    if (r.reader) perReader.set(r.reader.id, (perReader.get(r.reader.id) || 0) + 1);
  }
  for (const [readerId, count] of perReader) {
    await conn.query(
      'UPDATE readers SET tags_read_count = tags_read_count + ?, last_seen = ? WHERE id = ?',
      [count, nowSql(), readerId]
    );
  }

  const assetSummary = await linkAssets(conn, accepted);

  const unknownReaders = names.filter((n) => !readerByName.has(n.toLowerCase()));
  const rejectedForLicense = unlicensedReadCount;
  return {
    accepted: accepted.length,
    duplicates: Math.max(0, reads.length - accepted.length - rejectedForLicense),
    ...assetSummary,
    unknownReaders,
    unlicensedReaders: [...unlicensedReaders],
    unlicensedReadCount: rejectedForLicense,
  };
}

async function insertTagEvent(conn, r) {
  const [result] = await conn.query(
    `INSERT IGNORE INTO tag_events
       (epc, tid, antenna_port, rssi, reader_name, reader_type, ip_address, mode,
        location, zone_name, previous_zone_name, event_type, event_time, posted_to_server, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [
      r.epc, r.tid, r.antennaPort, r.rssi, r.readerName, r.readerType, r.ipAddress, r.mode,
      r.location, r.zoneName, r.previousZoneName, r.eventType, toSqlLocal(r.eventDate), nowSql(),
    ]
  );
  return result.affectedRows === 1;
}

/**
 * MONITORING mode keeps one tag_events row per EPC per reader: a newer read updates it
 * (zone, previous zone, event type, time, RSSI); a read that is not newer is a duplicate.
 */
async function upsertMonitoringEvent(conn, r) {
  const eventSql = toSqlLocal(r.eventDate);
  const [[existing]] = await conn.query(
    `SELECT id, event_time >= ? AS notNewer FROM tag_events
      WHERE epc = ? AND reader_name = ? AND mode = 'MONITORING'
      ORDER BY event_time DESC, id DESC LIMIT 1 FOR UPDATE`,
    [eventSql, r.epc, r.readerName]
  );
  if (!existing) return insertTagEvent(conn, r);
  if (Number(existing.notNewer) === 1) return false;
  try {
    await conn.query(
      `UPDATE tag_events
          SET tid = ?, antenna_port = ?, rssi = ?, reader_type = ?, ip_address = ?,
              location = ?, zone_name = ?, previous_zone_name = ?, event_type = ?,
              event_time = ?, posted_to_server = 1, received_at = ?
        WHERE id = ?`,
      [
        r.tid, r.antennaPort, r.rssi, r.readerType, r.ipAddress,
        r.location, r.zoneName, r.previousZoneName, r.eventType,
        eventSql, nowSql(), existing.id,
      ]
    );
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return false;
    throw err;
  }
  return true;
}

async function releaseLocationLock(conn) {
  await conn.query('DO RELEASE_LOCK(?)', [LOCATION_LOCK]);
}

/** Location name sent with a read: `location`, else `zoneName`. */
function sentLocationName(r) {
  return normalizeName(r.location) || normalizeName(r.zoneName);
}

/**
 * Resolves location names to ids for one batch. Unknown names create a top-level
 * location under the shared name lock (held until releaseLocationLock).
 */
function locationResolver(conn, summary) {
  const cache = new Map();
  let locked = false;
  const lookup = async (key) => {
    const [rows] = await conn.query('SELECT id FROM locations WHERE LOWER(TRIM(name)) = ?', [key]);
    return rows;
  };

  return async function resolve(name, readerName) {
    const key = nameKey(name);
    if (cache.has(key)) return cache.get(key);

    let rows = await lookup(key);
    if (!rows.length) {
      if (!locked) {
        const [[{ ok }]] = await conn.query('SELECT GET_LOCK(?, 10) AS ok', [LOCATION_LOCK]);
        if (ok !== 1) throw new Error('Location names are busy. Please try again.');
        locked = true;
      }
      rows = await lookup(key);
      if (!rows.length) {
        const [result] = await conn.query(
          'INSERT INTO locations (name, description, parent_id) VALUES (?, ?, NULL)',
          [name, `Created from RFID reader ${readerName}`]
        );
        rows = [{ id: result.insertId }];
        summary.locationsCreated.push(name);
      }
    }

    const id = rows.length === 1 ? rows[0].id : null;
    if (!id && !summary.ambiguousLocations.includes(name)) summary.ambiguousLocations.push(name);
    cache.set(key, id);
    return id;
  };
}

function isMissingZone(zoneName) {
  return nameKey(zoneName || '') === nameKey(MISSING_ZONE_NAME);
}

async function logMovement(conn, assetId, fromId, toId, movedAt, notes) {
  await conn.query(
    `INSERT INTO movement_history (asset_id, from_location_id, to_location_id, moved_at, notes)
     VALUES (?, ?, ?, ?, ?)`,
    [assetId, fromId || null, toId || null, movedAt, notes]
  );
}

/**
 * Read in the MISSING_ZONE_NAME zone: the asset is flagged missing from previousZoneName
 * (its location becomes that zone when it resolves). Already-missing assets are left alone.
 */
async function markMissing(conn, asset, r, antenna, resolveLocation, summary) {
  if (asset.asset_inventory_status === 'missing' || asset.asset_inventory_status === 'pending') return;
  const zone = normalizeName(r.previousZoneName) || normalizeName(r.location);
  const zoneId = zone ? await resolveLocation(zone, r.readerName) : null;
  const locationId = zoneId || asset.current_location_id;

  await conn.query(
    "UPDATE assets SET asset_inventory_status = 'missing', current_location_id = ? WHERE id = ?",
    [locationId, asset.id]
  );
  await logMovement(conn, asset.id, asset.current_location_id, locationId, r.eventDate,
    `${MISSING_NOTE} ${zone || 'last location'} · ${r.readerName}${antenna}`);
  if (locationId && Number(locationId) !== Number(asset.current_location_id)) summary.locationsChanged += 1;
  asset.asset_inventory_status = 'missing';
  asset.current_location_id = locationId;
  asset.last_moved_at = r.eventDate;
  summary.movementsLogged += 1;
  summary.assetsMissing += 1;
}

/** movement_history.moved_at has whole seconds, so allow 1 s when comparing. */
function isNotOlder(eventDate, lastMovedAt) {
  if (!lastMovedAt) return true;
  return eventDate.getTime() >= new Date(lastMovedAt).getTime() - 1000;
}

async function linkAssets(conn, accepted) {
  const summary = {
    assetsMatched: 0,
    movementsLogged: 0,
    locationsChanged: 0,
    locationsCreated: [],
    ambiguousLocations: [],
    unassignedTags: 0,
    assetsMissing: 0,
    assetsFound: 0,
  };
  if (!accepted.length) return summary;

  const tags = [...new Set(accepted.flatMap((r) => [r.epc, r.tid]))];
  const [assets] = await conn.query(
    `SELECT a.id, a.rfid_tag, a.current_location_id, a.asset_inventory_status,
            (SELECT MAX(mh.moved_at) FROM movement_history mh WHERE mh.asset_id = a.id) AS last_moved_at
       FROM assets a WHERE a.rfid_tag IN (?)`,
    [tags]
  );
  const assetByTag = new Map(assets.map((a) => [String(a.rfid_tag).trim().toLowerCase(), a]));
  const resolveLocation = locationResolver(conn, summary);

  const matchedIds = new Set();
  const unknownEpcs = new Map();
  const ordered = [...accepted].sort((a, b) => a.eventDate - b.eventDate);

  for (const r of ordered) {
    const asset = assetByTag.get(r.epc.toLowerCase()) || assetByTag.get(r.tid.toLowerCase());
    if (!asset) {
      if (isValidRfidTag(r.epc)) {
        const key = r.epc.toLowerCase();
        // First read describes the tag; lastSeen follows the latest read in the batch.
        if (!unknownEpcs.has(key)) unknownEpcs.set(key, { r, lastSeen: r.eventDate });
        else unknownEpcs.get(key).lastSeen = r.eventDate;
      }
      continue;
    }
    matchedIds.add(asset.id);

    const eventSql = toSqlLocal(r.eventDate);
    await conn.query(
      `UPDATE assets
          SET rfid_last_seen_at = GREATEST(COALESCE(rfid_last_seen_at, ?), ?),
              updated_at = updated_at
        WHERE id = ?`,
      [eventSql, eventSql, asset.id]
    );

    if (!isNotOlder(r.eventDate, asset.last_moved_at)) continue;
    const antenna = r.antennaPort ? ` · antenna ${r.antennaPort}` : '';

    if (isMissingZone(r.zoneName)) {
      await markMissing(conn, asset, r, antenna, resolveLocation, summary);
      continue;
    }

    const locationName = sentLocationName(r);
    const target = locationName ? await resolveLocation(locationName, r.readerName) : null;
    const moves = target && Number(target) !== Number(asset.current_location_id);

    if (asset.asset_inventory_status === 'missing' || asset.asset_inventory_status === 'pending') {
      const foundAt = moves ? target : asset.current_location_id;
      const wasPending = asset.asset_inventory_status === 'pending';
      await conn.query(
        "UPDATE assets SET asset_inventory_status = 'in_inventory', current_location_id = ? WHERE id = ?",
        [foundAt, asset.id]
      );
      await logMovement(conn, asset.id, asset.current_location_id, foundAt, r.eventDate,
        `${wasPending ? 'Confirmed in inventory' : FOUND_NOTE} ${locationName || 'reader'} · ${r.readerName}${antenna}`);
      asset.asset_inventory_status = 'in_inventory';
      asset.current_location_id = foundAt;
      asset.last_moved_at = r.eventDate;
      if (moves) summary.locationsChanged += 1;
      summary.movementsLogged += 1;
      summary.assetsFound += 1;
      continue;
    }
    if (r.eventType === 'OUT') continue;
    if (!moves) continue;

    await conn.query('UPDATE assets SET current_location_id = ? WHERE id = ?', [target, asset.id]);
    await logMovement(conn, asset.id, asset.current_location_id, target, r.eventDate,
      `RFID reader ${r.eventType} · ${r.readerName}${antenna} · ${locationName}`);
    asset.current_location_id = target;
    asset.last_moved_at = r.eventDate;
    summary.locationsChanged += 1;
    summary.movementsLogged += 1;
  }
  summary.assetsMatched = matchedIds.size;

  for (const { r, lastSeen } of unknownEpcs.values()) {
    const zoneName = r.zoneName || null;
    const seenSql = toSqlLocal(lastSeen);
    // A tag already in the list only has its last seen time moved forward (source / reader /
    // location stay as first recorded). affectedRows is 1 only for a new row.
    const [result] = await conn.query(
      `INSERT INTO unassigned_tags (tag_value, source, reader_id, zone_id, notes, last_seen_at)
       VALUES (?, ?, ?, (SELECT z.id FROM zones z WHERE z.name = ? LIMIT 1), ?, ?)
       ON DUPLICATE KEY UPDATE
         last_seen_at = GREATEST(COALESCE(last_seen_at, VALUES(last_seen_at)), VALUES(last_seen_at))`,
      [r.epc, UNASSIGNED_SOURCE, r.readerName, zoneName, `Seen by ${r.readerName} (${r.eventType})`, seenSql]
    );
    if (result.affectedRows === 1) summary.unassignedTags += 1;
  }

  return summary;
}

module.exports = { MAX_BATCH, EVENT_TYPES, parseBatch, ingestBatch, releaseLocationLock };
