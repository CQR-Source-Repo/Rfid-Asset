/**
 * IN/OUT reader mode. Idempotent.
 *
 * - readers.mode and tag_events.mode accept 'IN/OUT' (CHECK constraints replaced).
 * - reader_antennas.role: IN | OUT | NONE (default NONE), decides the event type per
 *   antenna on a 4-Port Reader in IN/OUT mode.
 */

const MODE_LIST = "('IN','OUT','MONITORING','IN/OUT')";

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return rows.length > 0;
}

/** Replace every CHECK on `table` that mentions `column` with one allowing MODE_LIST. */
async function replaceModeCheck(conn, table, column, name) {
  const [checks] = await conn.query(
    `SELECT tc.CONSTRAINT_NAME AS name, cc.CHECK_CLAUSE AS clause
       FROM information_schema.TABLE_CONSTRAINTS tc
       JOIN information_schema.CHECK_CONSTRAINTS cc
         ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME
      WHERE tc.TABLE_SCHEMA = DATABASE() AND tc.TABLE_NAME = ? AND tc.CONSTRAINT_TYPE = 'CHECK'`,
    [table]
  );
  const modeChecks = checks.filter((c) => new RegExp(`\\b${column}\\b`, 'i').test(c.clause));
  if (modeChecks.some((c) => c.name === name && c.clause.includes('IN/OUT'))) return;

  for (const c of modeChecks) {
    await conn.query(`ALTER TABLE \`${table}\` DROP CHECK \`${c.name}\``);
  }
  await conn.query(`ALTER TABLE \`${table}\` ADD CONSTRAINT \`${name}\` CHECK (\`${column}\` IN ${MODE_LIST})`);
  console.log(`  + ${table}.${column} accepts IN/OUT`);
}

async function up(conn) {
  if (await columnExists(conn, 'readers', 'mode')) {
    await replaceModeCheck(conn, 'readers', 'mode', 'readers_mode_check');
  }
  if (await columnExists(conn, 'tag_events', 'mode')) {
    await replaceModeCheck(conn, 'tag_events', 'mode', 'chk_tag_events_mode');
  }

  if (!(await columnExists(conn, 'reader_antennas', 'role'))) {
    await conn.query(
      "ALTER TABLE reader_antennas ADD COLUMN role VARCHAR(8) NOT NULL DEFAULT 'NONE' AFTER enabled"
    );
    console.log('  + reader_antennas.role');
  }
  const [roleCheck] = await conn.query(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reader_antennas'
        AND CONSTRAINT_NAME = 'chk_reader_antennas_role'`
  );
  if (!roleCheck.length) {
    await conn.query("UPDATE reader_antennas SET role = 'NONE' WHERE role NOT IN ('IN','OUT','NONE')");
    await conn.query(
      "ALTER TABLE reader_antennas ADD CONSTRAINT chk_reader_antennas_role CHECK (role IN ('IN','OUT','NONE'))"
    );
    console.log('  + check chk_reader_antennas_role');
  }
}

module.exports = { up };
