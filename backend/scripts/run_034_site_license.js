const db = require('../db');

async function addColumn(table, column, ddl) {
  try {
    await db.query(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    console.log(`${table}.${column} added`);
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME') {
      console.log(`${table}.${column} already exists`);
      return;
    }
    throw e;
  }
}

(async () => {
  await db.query(`
    CREATE TABLE IF NOT EXISTS site_license (
      id INT PRIMARY KEY DEFAULT 1,
      asset_limit INT DEFAULT NULL,
      max_handheld INT DEFAULT NULL,
      max_fixed INT DEFAULT NULL,
      expires_at DATE DEFAULT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      updated_by VARCHAR(120) DEFAULT NULL
    )
  `);
  await db.query('INSERT IGNORE INTO site_license (id) VALUES (1)');
  console.log('site_license ready');

  await addColumn(
    'handheld_devices',
    'license_issued_at',
    'license_issued_at DATETIME NULL DEFAULT NULL AFTER is_active'
  );
  await addColumn(
    'readers',
    'license_issued_at',
    'license_issued_at DATETIME NULL DEFAULT NULL'
  );

  const [rows] = await db.query('SELECT * FROM site_license WHERE id = 1');
  console.log(rows[0]);
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
