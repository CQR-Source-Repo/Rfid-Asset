const {
  SYSTEM_ROLES,
} = require('../lib/roleCatalog');

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`,
    [table, column]
  );
  return rows.length > 0;
}

async function up(conn) {
  await conn.query(`
    CREATE TABLE IF NOT EXISTS roles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      role_key VARCHAR(40) NULL,
      is_system TINYINT(1) NOT NULL DEFAULT 0,
      is_super_admin TINYINT(1) NOT NULL DEFAULT 0,
      permissions JSON NOT NULL,
      visible_tabs JSON NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_roles_name (name),
      UNIQUE KEY uq_roles_key (role_key)
    )
  `);

  if (!(await columnExists(conn, 'users', 'role_id'))) {
    await conn.query('ALTER TABLE users ADD COLUMN role_id INT NULL AFTER profile_type');
  }

  for (const role of SYSTEM_ROLES) {
    await conn.query(
      `INSERT INTO roles (name, role_key, is_system, is_super_admin, permissions, visible_tabs)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         is_system = VALUES(is_system),
         is_super_admin = VALUES(is_super_admin)`,
      [
        role.name,
        role.role_key,
        role.is_system,
        role.is_super_admin,
        JSON.stringify(role.permissions),
        JSON.stringify(role.visible_tabs),
      ]
    );
  }

  // Keep Super Admin fully granted even if an older seed stored a partial set.
  const superRole = SYSTEM_ROLES[0];
  await conn.query(
    'UPDATE roles SET permissions = ?, visible_tabs = ?, is_super_admin = 1, is_system = 1 WHERE role_key = ?',
    [JSON.stringify(superRole.permissions), JSON.stringify(superRole.visible_tabs), 'super_admin']
  );

  await conn.query(`
    UPDATE users u
    JOIN roles r ON r.role_key = CASE u.profile_type
      WHEN 'super_admin' THEN 'super_admin'
      WHEN 'admin' THEN 'admin'
      ELSE 'normal'
    END
    SET u.role_id = r.id
    WHERE u.role_id IS NULL
  `);

  try {
    await conn.query(
      'ALTER TABLE users ADD CONSTRAINT fk_users_role FOREIGN KEY (role_id) REFERENCES roles(id)'
    );
  } catch (err) {
    if (!['ER_FK_DUP_NAME', 'ER_DUP_KEY', 'ER_CANT_CREATE_TABLE'].includes(err.code)
      && !/Duplicate foreign key/i.test(err.message || '')
      && !/already exists/i.test(err.message || '')) {
      throw err;
    }
  }
}

module.exports = { up };
