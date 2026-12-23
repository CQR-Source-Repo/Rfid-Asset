const db = require('../db');
const { dateOnly } = require('./siteLicense');

const DEVICE_NOT_REGISTERED = 'DEVICE_NOT_REGISTERED';
const DEVICE_ID_MISMATCH = 'DEVICE_ID_MISMATCH';
const DEVICE_NOT_LICENSED = 'DEVICE_NOT_LICENSED';
const DEVICE_LICENSE_EXPIRED = 'DEVICE_LICENSE_EXPIRED';

function todayStr() {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

function readDeviceName(source) {
  return String(source?.deviceName ?? source?.device_name ?? '').trim();
}

function readDeviceUid(source) {
  return String(source?.deviceId ?? source?.device_id ?? source?.deviceUid ?? source?.device_uid ?? '').trim();
}

function licenseExpiry(device) {
  return dateOnly(device?.license_expires_at);
}

function isLicenseExpired(device) {
  const expires = licenseExpiry(device);
  return Boolean(expires && expires < todayStr());
}

/** Licensed when a license was issued and the expiry date, if any, is today or later. */
function isHandheldLicensed(device) {
  if (!device?.license_issued_at) return false;
  return !isLicenseExpired(device);
}

function publicLicenseState(device, requestStatus) {
  const licensed = isHandheldLicensed(device);
  const expired = Boolean(device?.license_issued_at) && isLicenseExpired(device);
  let status = requestStatus || 'none';
  if (licensed) status = 'approved';
  else if (expired) status = 'expired';
  return {
    status,
    licensed,
    expired,
    expires_at: licenseExpiry(device),
    license_issued_at: device?.license_issued_at || null,
  };
}

async function findActiveDeviceByName(deviceName, conn = db) {
  const [rows] = await conn.query(
    `SELECT id, name, platform, is_active, device_uid, license_issued_at, license_expires_at
     FROM handheld_devices
     WHERE BINARY TRIM(name) = BINARY ? AND is_active = 1
     LIMIT 1`,
    [deviceName]
  );
  return rows[0] || null;
}

async function findDeviceByUid(deviceUid, conn = db) {
  const [rows] = await conn.query(
    `SELECT id, name, device_uid
     FROM handheld_devices
     WHERE device_uid = ?
     LIMIT 1`,
    [deviceUid]
  );
  return rows[0] || null;
}

async function latestRequest(handheldId, conn = db) {
  const [rows] = await conn.query(
    `SELECT id, handheld_id, device_name, device_uid, status, expires_at, requested_at, reviewed_at, reviewed_by
     FROM handheld_license_requests
     WHERE handheld_id = ?
     ORDER BY id DESC
     LIMIT 1`,
    [handheldId]
  );
  return rows[0] || null;
}

/**
 * Resolve a registered handheld for a public Android license call.
 * Binds the unique device id on the first successful match.
 */
async function resolveLicenseDevice({ deviceName, deviceUid, bindUid = false, conn = db }) {
  if (!deviceName) {
    return { error: { status: 400, body: { status: false, message: 'deviceName is required' } } };
  }
  if (!deviceUid) {
    return { error: { status: 400, body: { status: false, message: 'deviceId is required' } } };
  }
  if (deviceUid.length > 128) {
    return { error: { status: 400, body: { status: false, message: 'deviceId is too long' } } };
  }

  const device = await findActiveDeviceByName(deviceName, conn);
  if (!device) {
    return {
      error: {
        status: 403,
        body: {
          status: false,
          code: DEVICE_NOT_REGISTERED,
          message: 'Device not registered',
        },
      },
    };
  }

  const owner = await findDeviceByUid(deviceUid, conn);
  if (owner && Number(owner.id) !== Number(device.id)) {
    return {
      error: {
        status: 409,
        body: {
          status: false,
          code: DEVICE_ID_MISMATCH,
          message: 'This device id is already bound to another registered handheld',
        },
      },
    };
  }

  if (device.device_uid && device.device_uid !== deviceUid) {
    return {
      error: {
        status: 409,
        body: {
          status: false,
          code: DEVICE_ID_MISMATCH,
          message: 'This registered device name is already bound to a different device id',
        },
      },
    };
  }

  if (bindUid && !device.device_uid) {
    await conn.query('UPDATE handheld_devices SET device_uid = ? WHERE id = ? AND device_uid IS NULL', [
      deviceUid,
      device.id,
    ]);
    device.device_uid = deviceUid;
  }

  return { device };
}

function notLicensedPayload(device) {
  if (device?.license_issued_at && isLicenseExpired(device)) {
    return {
      status: false,
      code: DEVICE_LICENSE_EXPIRED,
      message: 'This handheld license has expired. Request a license again and ask a Super Administrator to approve it.',
      expires_at: licenseExpiry(device),
    };
  }
  return {
    status: false,
    code: DEVICE_NOT_LICENSED,
    message: 'This handheld device does not have a license. Request a license and ask a Super Administrator to approve it.',
  };
}

module.exports = {
  DEVICE_NOT_REGISTERED,
  DEVICE_ID_MISMATCH,
  DEVICE_NOT_LICENSED,
  DEVICE_LICENSE_EXPIRED,
  todayStr,
  readDeviceName,
  readDeviceUid,
  licenseExpiry,
  isLicenseExpired,
  isHandheldLicensed,
  publicLicenseState,
  findActiveDeviceByName,
  latestRequest,
  resolveLicenseDevice,
  notLicensedPayload,
};
