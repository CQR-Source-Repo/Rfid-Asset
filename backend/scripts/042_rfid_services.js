/**
 * Multi-service map for the RFID Windows middleware (ids 1–8).
 * Replaces singleton service_state with rfid_services + rfid_service_readers.
 * Idempotent.
 */

const COLLATE = 'DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci';

async function tableExists(conn, table) {
  const [rows] = await conn.query(
    `SELECT 1 FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  return rows.length > 0;
}

async function up(conn) {
  if (!(await tableExists(conn, 'rfid_services'))) {
    await conn.query(`
      CREATE TABLE rfid_services (
        id          TINYINT     NOT NULL,
        name        VARCHAR(64) NOT NULL,
        status      VARCHAR(20) NOT NULL DEFAULT 'NOT_CREATED',
        updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        PRIMARY KEY (id),
        CONSTRAINT chk_rfid_services_id CHECK (id BETWEEN 1 AND 8),
        CONSTRAINT chk_rfid_services_status CHECK (status IN ('NOT_CREATED','STOPPED','RUNNING'))
      ) ENGINE=InnoDB ${COLLATE}`);
    console.log('  + rfid_services');
  }

  if (!(await tableExists(conn, 'rfid_service_readers'))) {
    await conn.query(`
      CREATE TABLE rfid_service_readers (
        service_id   TINYINT      NOT NULL,
        reader_name  VARCHAR(128) NOT NULL,
        PRIMARY KEY (service_id, reader_name),
        UNIQUE KEY uq_rfid_service_readers_name (reader_name),
        CONSTRAINT fk_rfid_service_readers_service
          FOREIGN KEY (service_id) REFERENCES rfid_services(id) ON DELETE CASCADE
      ) ENGINE=InnoDB ${COLLATE}`);
    console.log('  + rfid_service_readers');
  }

  if (await tableExists(conn, 'service_state')) {
    const [rows] = await conn.query('SELECT id, status, updated_at FROM service_state WHERE id = 1 LIMIT 1');
    if (rows.length) {
      const row = rows[0];
      const status = ['NOT_CREATED', 'STOPPED', 'RUNNING'].includes(row.status) ? row.status : 'NOT_CREATED';
      await conn.query(
        `INSERT INTO rfid_services (id, name, status, updated_at)
         VALUES (1, 'RfidMiddleware-1', ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name)`,
        [status, row.updated_at]
      );
      console.log('  ~ migrated service_state id=1 → rfid_services');
    }
    await conn.query('DROP TABLE service_state');
    console.log('  - service_state');
  }
}

module.exports = { up };
