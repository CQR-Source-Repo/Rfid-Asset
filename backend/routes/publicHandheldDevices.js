const express = require('express');
const router = express.Router();
const db = require('../db');

/**
 * GET /api/public/handheld-devices?deviceName=...
 * Public (no token). Looks up a handheld by exact name and reports whether it
 * is registered and active. Inactive and unknown names are both "not available".
 */
router.get('/', async (req, res) => {
  const deviceName = String(req.query.deviceName ?? req.query.device_name ?? '').trim();
  if (!deviceName) {
    return res.status(400).json({
      status: false,
      available: false,
      message: 'deviceName is required',
    });
  }

  const [rows] = await db.query(
    `SELECT name FROM handheld_devices
     WHERE BINARY TRIM(name) = BINARY ? AND is_active = 1
     LIMIT 1`,
    [deviceName]
  );

  if (!rows.length) {
    return res.json({
      status: false,
      available: false,
      deviceName,
      message: 'Device is not available',
    });
  }

  return res.json({
    status: true,
    available: true,
    deviceName: rows[0].name,
    message: 'Device is available',
  });
});

module.exports = router;
