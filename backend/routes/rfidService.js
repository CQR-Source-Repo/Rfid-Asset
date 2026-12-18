const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const {
  ApiError,
  ok,
  validationError,
  conflict,
  notFound,
  envelopeNotFound,
  envelopeErrorHandler,
} = require('../lib/apiEnvelope');
const { isoSql, nowSql } = require('../lib/rfidTime');

/**
 * Multi-service map for the RFID Windows middleware.
 * Web app saves reader assignments (PUT). RfidMiddleware.exe polls GET and
 * reports start/stop. No OS process is started from this API.
 */

const LABELS = { NOT_CREATED: 'Not created', STOPPED: 'Stopped', RUNNING: 'Running' };
const MAX_SERVICES = 8;

function serviceName(id) {
  return `RfidMiddleware-${id}`;
}

function parseServiceId(raw) {
  const id = parseInt(raw, 10);
  if (!Number.isInteger(id) || id < 1 || id > MAX_SERVICES) return null;
  return id;
}

/** Accept "Dock-01" or { name: "Dock-01" }; empty / invalid entries are dropped. */
function normalizeReaderNames(raw) {
  if (!Array.isArray(raw)) return null;
  const names = [];
  for (const entry of raw) {
    const name = typeof entry === 'string'
      ? entry.trim()
      : (entry && typeof entry.name === 'string' ? entry.name.trim() : '');
    if (name) names.push(name);
  }
  return names;
}

async function listServices(conn = db) {
  const [rows] = await conn.query(
    `SELECT id, name, status, ${isoSql('updated_at')} AS updatedAt
       FROM rfid_services
      ORDER BY id ASC`
  );
  if (!rows.length) return [];

  const [readerRows] = await conn.query(
    `SELECT service_id, reader_name
       FROM rfid_service_readers
      ORDER BY service_id ASC, reader_name ASC`
  );
  const readersByService = new Map();
  for (const row of readerRows) {
    const sid = Number(row.service_id);
    if (!readersByService.has(sid)) readersByService.set(sid, []);
    readersByService.get(sid).push(row.reader_name);
  }

  return rows.map((row) => {
    const id = Number(row.id);
    return {
      id,
      name: row.name,
      readers: readersByService.get(id) || [],
      status: row.status,
      label: LABELS[row.status] || row.status,
      updatedAt: row.updatedAt,
    };
  });
}

async function getServiceById(conn, id) {
  const services = await listServices(conn);
  return services.find((s) => s.id === id) || null;
}

router.get('/', async (req, res) => {
  ok(res, 'Success', { services: await listServices() });
});

router.put('/', async (req, res) => {
  const rawList = req.body?.services;
  if (!Array.isArray(rawList)) {
    throw validationError('services array is required', 'services');
  }
  if (rawList.length === 0 || rawList.length > MAX_SERVICES) {
    throw validationError(
      rawList.length === 0
        ? 'At least one service is required'
        : `At most ${MAX_SERVICES} services are allowed`,
      'services'
    );
  }

  const parsed = [];
  for (const item of rawList) {
    const id = parseServiceId(item?.id);
    if (id == null) {
      throw validationError('Service numbers must run from 1 without gaps', 'services');
    }
    const readers = normalizeReaderNames(item?.readers ?? []);
    if (readers == null) {
      throw validationError('readers must be an array', 'readers');
    }
    parsed.push({ id, readers });
  }

  const ids = parsed.map((p) => p.id).sort((a, b) => a - b);
  if (new Set(ids).size !== ids.length) {
    throw validationError('Service numbers must run from 1 without gaps', 'services');
  }
  for (let i = 0; i < ids.length; i += 1) {
    if (ids[i] !== i + 1) {
      throw validationError('Service numbers must run from 1 without gaps', 'services');
    }
  }

  const owner = new Map();
  for (const { id, readers } of parsed) {
    for (const name of readers) {
      if (owner.has(name)) {
        throw new ApiError(
          409,
          `${name} is already assigned to service ${owner.get(name)}.`,
          { field: 'readers' }
        );
      }
      owner.set(name, id);
    }
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [existing] = await conn.query('SELECT id, status FROM rfid_services FOR UPDATE');
    const statusById = new Map(existing.map((r) => [Number(r.id), r.status]));
    const keepIds = new Set(parsed.map((p) => p.id));

    for (const row of existing) {
      const id = Number(row.id);
      if (!keepIds.has(id)) {
        await conn.query('DELETE FROM rfid_services WHERE id = ?', [id]);
      }
    }

    const ts = nowSql();
    for (const { id, readers } of parsed) {
      const name = serviceName(id);
      const status = statusById.has(id) ? statusById.get(id) : 'NOT_CREATED';
      await conn.query(
        `INSERT INTO rfid_services (id, name, status, updated_at)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), updated_at = VALUES(updated_at)`,
        [id, name, status, ts]
      );
      await conn.query('DELETE FROM rfid_service_readers WHERE service_id = ?', [id]);
      if (readers.length) {
        const placeholders = readers.map(() => '(?, ?)').join(', ');
        const params = readers.flatMap((readerName) => [id, readerName]);
        await conn.query(
          `INSERT INTO rfid_service_readers (service_id, reader_name) VALUES ${placeholders}`,
          params
        );
      }
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  await audit.log(
    'Settings',
    'Modified',
    `RFID service assignment saved (${parsed.length} service(s))`,
    req.auditUser,
    req.auditUserId
  );
  ok(res, 'Service assignment saved', { services: await listServices() });
});

router.post('/:id/start', async (req, res) => {
  const id = parseServiceId(req.params.id);
  if (id == null) throw conflict(`Service ${req.params.id} does not exist.`);

  const conn = await db.getConnection();
  let service;
  try {
    await conn.beginTransaction();
    const [[row]] = await conn.query(
      'SELECT id, status FROM rfid_services WHERE id = ? FOR UPDATE',
      [id]
    );
    if (!row) {
      await conn.rollback();
      throw conflict(`Service ${id} does not exist.`);
    }

    const [[{ readerCount }]] = await conn.query(
      'SELECT COUNT(*) AS readerCount FROM rfid_service_readers WHERE service_id = ?',
      [id]
    );
    if (Number(readerCount) === 0) {
      await conn.rollback();
      throw conflict(`Service ${id} has no readers.`);
    }

    if (row.status !== 'RUNNING') {
      await conn.query(
        'UPDATE rfid_services SET status = ?, updated_at = ? WHERE id = ?',
        ['RUNNING', nowSql(), id]
      );
    }
    await conn.commit();
    service = await getServiceById(conn, id);
  } catch (err) {
    if (!err.httpStatus) await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  await audit.log(
    'Settings',
    'Modified',
    `RFID middleware service ${id} is running`,
    req.auditUser,
    req.auditUserId
  );
  ok(res, `Service ${id} is running`, { services: [service] });
});

router.post('/:id/stop', async (req, res) => {
  const id = parseServiceId(req.params.id);
  if (id == null) throw notFound(`Service ${req.params.id} not found`);

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[row]] = await conn.query(
      'SELECT id, status FROM rfid_services WHERE id = ? FOR UPDATE',
      [id]
    );
    if (!row) {
      await conn.rollback();
      throw notFound(`Service ${id} not found`);
    }

    await conn.query(
      'UPDATE rfid_services SET status = ?, updated_at = ? WHERE id = ?',
      ['STOPPED', nowSql(), id]
    );
    await conn.commit();
  } catch (err) {
    if (!err.httpStatus) await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }

  await audit.log(
    'Settings',
    'Modified',
    `RFID middleware service ${id} is stopped`,
    req.auditUser,
    req.auditUserId
  );
  ok(res, `Service ${id} is stopped`, {
    id,
    status: 'STOPPED',
    label: LABELS.STOPPED,
  });
});

router.delete('/:id', async (req, res) => {
  const id = parseServiceId(req.params.id);
  if (id == null) throw notFound(`Service ${req.params.id} not found`);

  const [result] = await db.query('DELETE FROM rfid_services WHERE id = ?', [id]);
  if (!result.affectedRows) throw notFound(`Service ${id} not found`);

  await audit.log(
    'Settings',
    'Deleted',
    `RFID middleware service ${id} deleted`,
    req.auditUser,
    req.auditUserId
  );
  ok(res, `Service ${id} deleted`);
});

router.use(envelopeNotFound);
router.use(envelopeErrorHandler);

module.exports = router;
