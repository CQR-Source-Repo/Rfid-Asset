const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const authorizeRoles = require('../middleware/authorizeRoles');
const {
  getUsage,
  toIntOrNull,
  dateOnly,
  fetchLicenseRow,
} = require('../lib/siteLicense');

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
router.put('/', authorizeRoles('super_admin'), async (req, res, next) => {
  try {
    const asset_limit = toIntOrNull(req.body.asset_limit);
    const max_handheld = toIntOrNull(req.body.max_handheld);
    const max_fixed = toIntOrNull(req.body.max_fixed);
    if (Number.isNaN(asset_limit) || Number.isNaN(max_handheld) || Number.isNaN(max_fixed)) {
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
      `INSERT INTO site_license (id, asset_limit, max_handheld, max_fixed, expires_at, updated_by)
       VALUES (1, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         asset_limit = VALUES(asset_limit),
         max_handheld = VALUES(max_handheld),
         max_fixed = VALUES(max_fixed),
         expires_at = VALUES(expires_at),
         updated_by = VALUES(updated_by)`,
      [asset_limit, max_handheld, max_fixed, expires_at, updated_by]
    );

    await audit.log(
      'Settings',
      'Modified',
      `Site license updated (assets=${asset_limit ?? '∞'}, handheld=${max_handheld ?? '∞'}, fixed=${max_fixed ?? '∞'}, expires=${expires_at || 'none'})`,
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

module.exports = router;
module.exports.fetchLicenseRow = fetchLicenseRow;
