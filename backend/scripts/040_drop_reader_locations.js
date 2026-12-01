/**
 * Remove the per-reader location mapping (update_asset_location, in/out location,
 * antenna location). Tag reads now move assets to the location named in the read.
 * Idempotent.
 */

const COLUMNS = {
  readers: {
    columns: ['update_asset_location', 'in_location_id', 'out_location_id'],
    fks: ['fk_readers_in_location', 'fk_readers_out_location'],
  },
  reader_antennas: {
    columns: ['location_id'],
    fks: ['fk_reader_antennas_location'],
  },
};

async function up(conn) {
  for (const [table, { columns, fks }] of Object.entries(COLUMNS)) {
    for (const fk of fks) {
      const [rows] = await conn.query(
        `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
          WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?
            AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
        [table, fk]
      );
      if (rows.length) {
        await conn.query(`ALTER TABLE \`${table}\` DROP FOREIGN KEY \`${fk}\``);
        console.log(`  - fk ${fk}`);
      }
    }
    for (const column of columns) {
      const [rows] = await conn.query(
        `SELECT 1 FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [table, column]
      );
      if (rows.length) {
        await conn.query(`ALTER TABLE \`${table}\` DROP COLUMN \`${column}\``);
        console.log(`  - ${table}.${column}`);
      }
    }
  }
}

module.exports = { up };
