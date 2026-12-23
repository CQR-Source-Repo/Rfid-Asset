const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const { requirePermission } = require('../middleware/requireAuthz');

const DEFAULT_IDLE_MINUTES = 15;
const MIN_IDLE_MINUTES = 0;
const MAX_IDLE_MINUTES = 1440;

function normalizeIdleMinutes(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < MIN_IDLE_MINUTES || n > MAX_IDLE_MINUTES) return null;
  return n;
}

async function fetchIdleTimeoutMinutes() {
  try {
    const [rows] = await db.query(
      'SELECT idle_timeout_minutes FROM site_branding WHERE id = 1 LIMIT 1'
    );
    const stored = normalizeIdleMinutes(rows[0]?.idle_timeout_minutes);
    return stored == null ? DEFAULT_IDLE_MINUTES : stored;
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR') {
      return DEFAULT_IDLE_MINUTES;
    }
    throw err;
  }
}

/** GET /api/site-settings — any signed-in user, so the web app can enforce idle logout */
router.get('/', async (req, res, next) => {
  try {
    const idle_timeout_minutes = await fetchIdleTimeoutMinutes();
    res.json({ idle_timeout_minutes });
  } catch (err) {
    next(err);
  }
});

/** PUT /api/site-settings — Super Admin sets idle timeout */
router.put('/', requirePermission('settings_manage'), async (req, res, next) => {
  try {
    const idle_timeout_minutes = normalizeIdleMinutes(req.body?.idle_timeout_minutes);
    if (idle_timeout_minutes == null) {
      return res.status(400).json({
        message: `Idle time must be a whole number of minutes from ${MIN_IDLE_MINUTES} to ${MAX_IDLE_MINUTES}. Use 0 to turn idle logout off.`,
      });
    }

    const [rows] = await db.query('SELECT id FROM site_branding WHERE id = 1 LIMIT 1');
    if (!rows.length) {
      await db.query(
        'INSERT INTO site_branding (id, app_name, app_subtitle, idle_timeout_minutes) VALUES (1, ?, ?, ?)',
        ['RFID Asset', 'Management System', idle_timeout_minutes]
      );
    } else {
      await db.query(
        'UPDATE site_branding SET idle_timeout_minutes = ? WHERE id = 1',
        [idle_timeout_minutes]
      );
    }

    await audit.log(
      'Settings',
      'Modified',
      idle_timeout_minutes === 0
        ? 'Idle logout turned off'
        : `Idle logout set to ${idle_timeout_minutes} minute(s)`,
      req.auditUser,
      req.auditUserId
    );

    res.json({
      idle_timeout_minutes,
      message: 'Session settings saved',
    });
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR' || err.code === 'ER_NO_SUCH_TABLE') {
      return res.status(503).json({
        message: 'Idle timeout is not configured. Run: npm run migrate',
      });
    }
    next(err);
  }
});

module.exports = router;
