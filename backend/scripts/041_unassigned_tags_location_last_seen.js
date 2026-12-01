/**
 * Unassigned tags: scanned location + last seen. Idempotent.
 *
 * - unassigned_tags.location_id  -> locations(id) (set by handheld scans; fixed readers keep zone_id)
 * - unassigned_tags.last_seen_at -> DATETIME(3) local time (RFID_TZ_OFFSET), refreshed on every
 *   sighting. Existing rows start from their created_at.
 */

const { OFFSET } = require('../lib/rfidTime');

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return rows.length > 0;
}

async function indexExists(conn, table, name) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, name]
  );
  return rows.length > 0;
}

async function constraintExists(conn, table, name) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`,
    [table, name]
  );
  return rows.length > 0;
}

async function up(conn) {
  if (!(await columnExists(conn, 'unassigned_tags', 'location_id'))) {
    await conn.query('ALTER TABLE unassigned_tags ADD COLUMN location_id INT DEFAULT NULL AFTER zone_id');
    console.log('  + unassigned_tags.location_id');
  }
  if (!(await indexExists(conn, 'unassigned_tags', 'idx_unassigned_tags_location_id'))) {
    await conn.query('ALTER TABLE unassigned_tags ADD KEY idx_unassigned_tags_location_id (location_id)');
  }
  if (!(await constraintExists(conn, 'unassigned_tags', 'fk_unassigned_tags_location'))) {
    await conn.query(
      `ALTER TABLE unassigned_tags
         ADD CONSTRAINT fk_unassigned_tags_location FOREIGN KEY (location_id)
         REFERENCES locations(id) ON DELETE SET NULL`
    );
  }

  if (!(await columnExists(conn, 'unassigned_tags', 'last_seen_at'))) {
    await conn.query('ALTER TABLE unassigned_tags ADD COLUMN last_seen_at DATETIME(3) DEFAULT NULL AFTER notes');
    // created_at is a TIMESTAMP shown in the session time zone; store it as RFID local time.
    await conn.query(
      'UPDATE unassigned_tags SET last_seen_at = CONVERT_TZ(created_at, @@session.time_zone, ?) WHERE last_seen_at IS NULL',
      [OFFSET]
    );
    // Fall back to the raw value if the time zone conversion is unavailable (returns NULL).
    await conn.query('UPDATE unassigned_tags SET last_seen_at = created_at WHERE last_seen_at IS NULL');
    console.log('  + unassigned_tags.last_seen_at (backfilled from created_at)');
  }
  if (!(await indexExists(conn, 'unassigned_tags', 'idx_unassigned_tags_last_seen_at'))) {
    await conn.query('ALTER TABLE unassigned_tags ADD KEY idx_unassigned_tags_last_seen_at (last_seen_at)');
  }
}

module.exports = { up };
