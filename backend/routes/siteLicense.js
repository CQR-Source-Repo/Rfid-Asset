const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const { requirePermission } = require('../middleware/requireAuthz');
const {
  getUsage,
  toIntOrNull,
  dateOnly,
  fetchLicenseRow,
} = require('../lib/siteLicense');
const {
  isHandheldLicensed,
  licenseExpiry,
  todayStr,
} = require('../lib/handheldLicense');

/** GET /api/site-license — any authenticated user (usage for UI) */
router.get('/', async (req, res, next) => {
  try {
    const usage = await getUsage();
    res.json(usage);
  } catch (err) {
    next(err);
  }
});

/** PUT /api/site-license — Super Admin updates limits / expiry */
router.put('/', requirePermission('settings_manage'), async (req, res, next) => {
  try {
    const asset_limit = toIntOrNull(req.body.asset_limit);
    if (Number.isNaN(asset_limit)) {
      return res.status(400).json({ message: 'Limits must be non-negative integers or empty (unlimited)' });
    }

    let expires_at = null;
    if (req.body.expires_at != null && String(req.body.expires_at).trim() !== '') {
      expires_at = dateOnly(req.body.expires_at);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expires_at)) {
        return res.status(400).json({ message: 'expires_at must be YYYY-MM-DD' });
      }
    }

    const updated_by = req.user?.username || req.auditUser || null;

    await db.query(
      `INSERT INTO site_license (id, asset_limit, expires_at, updated_by)
       VALUES (1, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         asset_limit = VALUES(asset_limit),
         expires_at = VALUES(expires_at),
         updated_by = VALUES(updated_by)`,
      [asset_limit, expires_at, updated_by]
    );

    await audit.log(
      'Settings',
      'Modified',
      `Site license updated (assets=${asset_limit ?? '∞'}, expires=${expires_at || 'none'})`,
      req.auditUser,
      req.auditUserId
    );

    res.json(await getUsage());
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') {
      return res.status(503).json({
        message: 'License table missing. Run migration 034_site_license.sql',
      });
    }
    next(err);
  }
});

function mapHandheld(row) {
  return {
    id: row.id,
    name: row.name,
    device_uid: row.device_uid || null,
    license_issued_at: row.license_issued_at || null,
    license_expires_at: licenseExpiry(row),
    licensed: isHandheldLicensed(row),
    expired: Boolean(row.license_issued_at) && !isHandheldLicensed(row),
  };
}

/** GET /api/site-license/handhelds — licensed state for the License page */
router.get('/handhelds', async (req, res, next) => {
  try {
    const [rows] = await db.query(
      `SELECT id, name, device_uid, license_issued_at, license_expires_at
       FROM handheld_devices
       ORDER BY name ASC`
    );
    res.json(rows.map(mapHandheld));
  } catch (err) {
    next(err);
  }
});

/** GET /api/site-license/handheld-requests — pending Android license requests */
router.get('/handheld-requests', async (req, res, next) => {
  try {
    const [rows] = await db.query(
      `SELECT r.id, r.handheld_id, r.device_name, r.device_uid, r.status, r.requested_at,
              d.name AS registered_name
       FROM handheld_license_requests r
       INNER JOIN handheld_devices d ON d.id = r.handheld_id
       WHERE r.status = 'pending'
       ORDER BY r.requested_at ASC, r.id ASC`
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

/** POST /api/site-license/handheld-requests/:id/approve */
router.post('/handheld-requests/:id/approve', requirePermission('license_issue'), async (req, res, next) => {
  try {
    const expires_at = dateOnly(req.body?.expires_at);
    if (!expires_at || !/^\d{4}-\d{2}-\d{2}$/.test(expires_at)) {
      return res.status(400).json({ message: 'expires_at is required as YYYY-MM-DD' });
    }
    if (expires_at < todayStr()) {
      return res.status(400).json({ message: 'Expiry date cannot be in the past' });
    }

    const [[request]] = await db.query(
      `SELECT r.*, d.name AS registered_name
       FROM handheld_license_requests r
       INNER JOIN handheld_devices d ON d.id = r.handheld_id
       WHERE r.id = ? LIMIT 1`,
      [req.params.id]
    );
    if (!request) return res.status(404).json({ message: 'License request not found' });
    if (request.status !== 'pending') {
      return res.status(400).json({ message: 'Only a pending request can be approved' });
    }

    const reviewedBy = req.user?.username || req.auditUser || null;
    await db.query(
      `UPDATE handheld_license_requests
       SET status = 'approved', expires_at = ?, reviewed_at = NOW(), reviewed_by = ?
       WHERE id = ?`,
      [expires_at, reviewedBy, request.id]
    );
    await db.query(
      `UPDATE handheld_devices
       SET license_issued_at = NOW(), license_expires_at = ?, device_uid = COALESCE(device_uid, ?)
       WHERE id = ?`,
      [expires_at, request.device_uid, request.handheld_id]
    );
    await audit.log(
      'Handheld',
      'Modified',
      `License approved for handheld "${request.registered_name}" until ${expires_at}`,
      req.auditUser,
      req.auditUserId
    );
    res.json({ message: 'License approved', id: request.id, expires_at });
  } catch (err) {
    next(err);
  }
});

/** POST /api/site-license/handheld-requests/:id/reject */
router.post('/handheld-requests/:id/reject', requirePermission('license_issue'), async (req, res, next) => {
  try {
    const [[request]] = await db.query(
      `SELECT r.*, d.name AS registered_name
       FROM handheld_license_requests r
       INNER JOIN handheld_devices d ON d.id = r.handheld_id
       WHERE r.id = ? LIMIT 1`,
      [req.params.id]
    );
    if (!request) return res.status(404).json({ message: 'License request not found' });
    if (request.status !== 'pending') {
      return res.status(400).json({ message: 'Only a pending request can be rejected' });
    }

    const reviewedBy = req.user?.username || req.auditUser || null;
    await db.query(
      `UPDATE handheld_license_requests
       SET status = 'rejected', reviewed_at = NOW(), reviewed_by = ?
       WHERE id = ?`,
      [reviewedBy, request.id]
    );
    await audit.log(
      'Handheld',
      'Modified',
      `License request rejected for handheld "${request.registered_name}"`,
      req.auditUser,
      req.auditUserId
    );
    res.json({ message: 'License request rejected', id: request.id });
  } catch (err) {
    next(err);
  }
});

function readExpiry(value) {
  const expires_at = dateOnly(value);
  if (!expires_at || !/^\d{4}-\d{2}-\d{2}$/.test(expires_at)) {
    return { error: 'expires_at is required as YYYY-MM-DD' };
  }
  if (expires_at < todayStr()) {
    return { error: 'Expiry date cannot be in the past' };
  }
  return { expires_at };
}

/** POST /api/site-license/handhelds/:id/issue */
router.post('/handhelds/:id/issue', requirePermission('license_issue'), async (req, res, next) => {
  try {
    const expiry = readExpiry(req.body?.expires_at);
    if (expiry.error) return res.status(400).json({ message: expiry.error });

    const [[device]] = await db.query(
      'SELECT id, name, license_issued_at, license_expires_at FROM handheld_devices WHERE id = ? LIMIT 1',
      [req.params.id]
    );
    if (!device) return res.status(404).json({ message: 'Device not found' });
    if (isHandheldLicensed(device)) {
      return res.status(400).json({ message: 'This handheld is already licensed' });
    }

    const reviewedBy = req.user?.username || req.auditUser || null;
    await db.query(
      `UPDATE handheld_devices
       SET license_issued_at = NOW(), license_expires_at = ?
       WHERE id = ?`,
      [expiry.expires_at, device.id]
    );
    await db.query(
      `UPDATE handheld_license_requests
       SET status = 'approved', expires_at = ?, reviewed_at = NOW(), reviewed_by = ?
       WHERE handheld_id = ? AND status = 'pending'`,
      [expiry.expires_at, reviewedBy, device.id]
    );
    await audit.log(
      'Handheld',
      'Modified',
      `License issued for handheld "${device.name}" until ${expiry.expires_at}`,
      req.auditUser,
      req.auditUserId
    );
    res.json({ message: 'License issued', id: device.id, expires_at: expiry.expires_at, licensed: true });
  } catch (err) {
    next(err);
  }
});

/** PUT /api/site-license/handhelds/:id — change the expiry of an issued license */
router.put('/handhelds/:id', requirePermission('license_issue'), async (req, res, next) => {
  try {
    const expiry = readExpiry(req.body?.expires_at);
    if (expiry.error) return res.status(400).json({ message: expiry.error });

    const [[device]] = await db.query(
      'SELECT id, name, license_issued_at FROM handheld_devices WHERE id = ? LIMIT 1',
      [req.params.id]
    );
    if (!device) return res.status(404).json({ message: 'Device not found' });
    if (!device.license_issued_at) {
      return res.status(400).json({ message: 'Issue a license before editing the expiry date' });
    }

    await db.query(
      'UPDATE handheld_devices SET license_expires_at = ? WHERE id = ?',
      [expiry.expires_at, device.id]
    );
    await db.query(
      `UPDATE handheld_license_requests
       SET expires_at = ?
       WHERE handheld_id = ? AND status = 'approved'`,
      [expiry.expires_at, device.id]
    );
    await audit.log(
      'Handheld',
      'Modified',
      `License expiry for handheld "${device.name}" set to ${expiry.expires_at}`,
      req.auditUser,
      req.auditUserId
    );
    res.json({ message: 'License updated', id: device.id, expires_at: expiry.expires_at });
  } catch (err) {
    next(err);
  }
});

/** POST /api/site-license/handhelds/:id/revoke */
router.post('/handhelds/:id/revoke', requirePermission('license_issue'), async (req, res, next) => {
  try {
    const [[device]] = await db.query(
      'SELECT id, name, license_issued_at FROM handheld_devices WHERE id = ? LIMIT 1',
      [req.params.id]
    );
    if (!device) return res.status(404).json({ message: 'Device not found' });

    await db.query(
      'UPDATE handheld_devices SET license_issued_at = NULL, license_expires_at = NULL WHERE id = ?',
      [device.id]
    );
    await db.query(
      `UPDATE handheld_license_requests
       SET status = 'revoked', reviewed_at = NOW(), reviewed_by = ?
       WHERE handheld_id = ? AND status = 'approved'`,
      [req.user?.username || req.auditUser || null, device.id]
    );
    await audit.log(
      'Handheld',
      'Modified',
      `License revoked for handheld "${device.name}"`,
      req.auditUser,
      req.auditUserId
    );
    res.json({ message: 'License revoked', id: device.id, licensed: false });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.fetchLicenseRow = fetchLicenseRow;
