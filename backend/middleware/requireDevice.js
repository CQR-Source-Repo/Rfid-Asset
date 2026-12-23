const db = require('../db');
const { isHandheldLicensed, notLicensedPayload } = require('../lib/handheldLicense');

function deny(res, code, message) {
  return res.status(403).json({ status: false, code, message });
}

/**
 * Android routes: the access token must be device-bound (issued by POST /api/mobile/login).
 * The device is re-checked on every request, so deactivating or deleting it in the web
 * Handheld Devices page blocks it immediately.
 *
 * Sets req.device = { id, name, attributeNames: Set<lowercase trimmed attribute names> }.
 * attributeNames are the device's display fields; empty means no attributes are shown.
 */
async function requireDevice(req, res, next) {
  try {
    const deviceId = req.user?.deviceId;
    if (!deviceId) {
      return deny(
        res,
        'DEVICE_TOKEN_REQUIRED',
        'Device token required. Log in via POST /api/mobile/login with a registered deviceName'
      );
    }

    const [devices] = await db.query(
      `SELECT id, name, platform, license_issued_at, license_expires_at
       FROM handheld_devices WHERE id = ? AND is_active = 1 LIMIT 1`,
      [deviceId]
    );
    if (!devices.length) {
      return deny(res, 'DEVICE_NOT_REGISTERED', 'Device not registered');
    }
    if (!isHandheldLicensed(devices[0])) {
      const payload = notLicensedPayload(devices[0]);
      return deny(res, payload.code, payload.message);
    }

    const [attrs] = await db.query(
      `SELECT ata.name
       FROM handheld_device_attributes hda
       JOIN asset_type_attributes ata ON ata.id = hda.attribute_id
       WHERE hda.device_id = ?`,
      [deviceId]
    );

    req.device = {
      id: devices[0].id,
      name: devices[0].name,
      platform: devices[0].platform,
      licensed: true,
      licenseIssuedAt: devices[0].license_issued_at,
      licenseExpiresAt: devices[0].license_expires_at,
      attributeNames: new Set(
        attrs.map((a) => String(a.name || '').trim().toLowerCase()).filter(Boolean)
      ),
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = requireDevice;
