const express = require('express');
const router = express.Router();
const db = require('../db');
const {
  readDeviceName,
  readDeviceUid,
  isHandheldLicensed,
  publicLicenseState,
  latestRequest,
  resolveLicenseDevice,
} = require('../lib/handheldLicense');

function requestBody(req) {
  return {
    deviceName: readDeviceName(req.body || {}),
    deviceUid: readDeviceUid(req.body || {}),
  };
}

function statusSource(req) {
  return {
    deviceName: readDeviceName({ ...(req.query || {}), ...(req.body || {}) }),
    deviceUid: readDeviceUid({ ...(req.query || {}), ...(req.body || {}) }),
  };
}

async function statusPayload(device) {
  const latest = await latestRequest(device.id);
  const state = publicLicenseState(device, latest?.status || 'none');
  return {
    status: true,
    deviceName: device.name,
    deviceId: device.device_uid,
    request_status: state.status,
    licensed: state.licensed,
    expired: state.expired,
    expires_at: state.expires_at,
    requested_at: latest?.requested_at || null,
    message: state.licensed
      ? 'License approved'
      : state.expired
        ? 'License expired'
        : state.status === 'pending'
          ? 'License request is pending approval'
          : state.status === 'rejected'
            ? 'License request was rejected'
            : state.status === 'revoked'
              ? 'License was revoked'
              : 'No license request yet',
  };
}

/** POST /api/mobile/license-request — public. Android asks for a handheld license. */
router.post('/license-request', async (req, res, next) => {
  const conn = await db.getConnection();
  try {
    const { deviceName, deviceUid } = requestBody(req);
    await conn.beginTransaction();
    const resolved = await resolveLicenseDevice({
      deviceName,
      deviceUid,
      bindUid: true,
      conn,
    });
    if (resolved.error) {
      await conn.rollback();
      return res.status(resolved.error.status).json(resolved.error.body);
    }

    const device = resolved.device;
    if (isHandheldLicensed(device)) {
      await conn.commit();
      return res.json({
        ...(await statusPayload(device)),
        message: 'This handheld is already licensed',
      });
    }

    const latest = await latestRequest(device.id, conn);
    if (latest?.status === 'pending') {
      await conn.commit();
      return res.json({
        ...(await statusPayload(device)),
        message: 'License request is already pending',
      });
    }

    await conn.query(
      `INSERT INTO handheld_license_requests (handheld_id, device_name, device_uid, status)
       VALUES (?, ?, ?, 'pending')`,
      [device.id, device.name, deviceUid]
    );
    await conn.commit();
    const fresh = await resolveLicenseDevice({ deviceName, deviceUid, bindUid: false });
    return res.status(201).json({
      ...(await statusPayload(fresh.device || device)),
      message: 'License request submitted',
    });
  } catch (err) {
    await conn.rollback();
    next(err);
  } finally {
    conn.release();
  }
});

/** GET /api/mobile/license-status — public. Android checks request / license state. */
router.get('/license-status', async (req, res, next) => {
  try {
    const { deviceName, deviceUid } = statusSource(req);
    const resolved = await resolveLicenseDevice({ deviceName, deviceUid, bindUid: false });
    if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);

    const device = resolved.device;
    if (!device.device_uid) {
      const state = publicLicenseState(device, 'none');
      return res.json({
        status: true,
        deviceName: device.name,
        deviceId: deviceUid,
        request_status: state.status,
        licensed: state.licensed,
        expired: state.expired,
        expires_at: state.expires_at,
        requested_at: null,
        message: state.licensed
          ? 'License approved'
          : state.expired
            ? 'License expired'
            : 'No license request yet',
      });
    }
    res.json(await statusPayload(device));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
