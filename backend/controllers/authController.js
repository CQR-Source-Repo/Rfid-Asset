const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db');
const audit = require('../audit');
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  getRefreshTokenExpiryDate,
} = require('../helpers/jwt');
const refreshTokenService = require('../services/refreshTokenService');
const {
  getLockStatus,
  recordFailure,
  clearFailures,
  formatRetryClock,
  MAX_ATTEMPTS,
} = require('../lib/loginRateLimit');

function loginFailurePayload(limit) {
  if (limit.locked) {
    return {
      status: false,
      message: `Too many failed attempts. Please try again in ${formatRetryClock(limit.retryAfterSeconds)}.`,
      code: 'LOGIN_LOCKED',
      locked: true,
      retryAfterSeconds: limit.retryAfterSeconds,
      remainingAttempts: 0,
      maxAttempts: MAX_ATTEMPTS,
    };
  }
  return {
    status: false,
    message: `Invalid username or password. ${limit.remainingAttempts} ${limit.remainingAttempts === 1 ? 'try' : 'tries'} remaining.`,
    code: 'INVALID_CREDENTIALS',
    locked: false,
    remainingAttempts: limit.remainingAttempts,
    maxAttempts: MAX_ATTEMPTS,
  };
}

const AUTH_USER_SELECT = `
  id, username, email, profile_type,
  location_privileges, location_can_modify, location_can_delete,
  location_type_privileges, location_type_can_modify, location_type_can_delete,
  asset_type_privileges, asset_type_can_modify, asset_type_can_delete,
  asset_privileges, asset_can_modify, asset_can_delete
`;

function asBool(v) {
  return v === 1 || v === true || v === '1';
}

/** Public user fields returned after login and /auth/me. */
function toAuthUser(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    profile_type: user.profile_type,
    location_privileges: user.location_privileges,
    location_can_modify: asBool(user.location_can_modify),
    location_can_delete: asBool(user.location_can_delete),
    location_type_privileges: user.location_type_privileges,
    location_type_can_modify: asBool(user.location_type_can_modify),
    location_type_can_delete: asBool(user.location_type_can_delete),
    asset_type_privileges: user.asset_type_privileges,
    asset_type_can_modify: asBool(user.asset_type_can_modify),
    asset_type_can_delete: asBool(user.asset_type_can_delete),
    asset_privileges: user.asset_privileges,
    asset_can_modify: asBool(user.asset_can_modify),
    asset_can_delete: asBool(user.asset_can_delete),
  };
}

/**
 * POST /api/auth/login
 * Body: { username, password, forceLogin?: boolean }
 * If the user already has an active session elsewhere and forceLogin is not true,
 * returns 409 SESSION_EXISTS so the client can confirm before kicking the other device.
 */
async function login(req, res) {
  const { username, password, forceLogin } = req.body;

  if (!username || !password) {
    return res.status(400).json({
      status: false,
      message: 'Username and password are required',
    });
  }

  const locked = getLockStatus(username);
  if (locked?.locked) {
    return res.status(429).json(loginFailurePayload(locked));
  }

  // Username is case-sensitive (Admin ≠ admin).
  const [rows] = await db.query(
    `SELECT ${AUTH_USER_SELECT}, password_hash FROM users
     WHERE BINARY TRIM(username) = BINARY ? LIMIT 1`,
    [username.trim()]
  );

  if (!rows.length) {
    const limit = recordFailure(username);
    await audit.log('Login Failure', 'Login Failure', `User ${username} login failed — user not found`, username);
    return res.status(limit.locked ? 429 : 401).json(loginFailurePayload(limit));
  }

  const user = rows[0];
  const valid = await bcrypt.compare(password, user.password_hash);

  if (!valid) {
    const limit = recordFailure(username);
    await audit.log('Login Failure', 'Login Failure', `User ${username} login failed — wrong password`, username, user.id);
    return res.status(limit.locked ? 429 : 401).json(loginFailurePayload(limit));
  }

  clearFailures(username);

  const force = forceLogin === true || forceLogin === 1 || forceLogin === 'true';
  const activeSessions = await refreshTokenService.countActiveWebSessions(user.id);
  if (activeSessions > 0 && !force) {
    return res.status(409).json({
      status: false,
      code: 'SESSION_EXISTS',
      message:
        'This user is already logged in on another PC/device. If you continue, that session will be signed out.',
      activeSessions,
    });
  }

  if (force && activeSessions > 0) {
    await refreshTokenService.revokeWebSessionsForUser(user.id);
  }

  const accessToken = generateAccessToken(user);
  const refreshToken = generateRefreshToken(user);

  // Stamp the revoke time from this token's iat (Node clock). MySQL NOW() can be
  // ahead of Node, and verifyToken would then treat the new login as an old session.
  if (force && activeSessions > 0) {
    const issuedAt = Number(jwt.decode(accessToken)?.iat);
    if (Number.isFinite(issuedAt)) {
      try {
        await db.query(
          'UPDATE users SET web_sessions_revoked_at = FROM_UNIXTIME(?) WHERE id = ?',
          [issuedAt, user.id]
        );
      } catch (err) {
        if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;
      }
    }
  }
  const expiresAt = getRefreshTokenExpiryDate();

  await refreshTokenService.saveRefreshToken(user.id, refreshToken, expiresAt, { deviceId: null });
  await db.query('INSERT INTO login_logs (user_id, username) VALUES (?, ?)', [user.id, user.username]);
  await audit.log(
    'Login',
    'User Logged In',
    forceLogin && activeSessions > 0
      ? `User ${username} signed in (replaced ${activeSessions} other session(s))`
      : `User ${username} signed in`,
    username,
    user.id
  );

  return res.json({
    status: true,
    message: 'Login successful',
    user: toAuthUser(user),
    accessToken,
    refreshToken,
  });
}

/** Active registered handheld device by name (case-sensitive, trimmed), or null. */
async function findRegisteredDeviceByName(deviceName) {
  const [rows] = await db.query(
    `SELECT id, name, platform, license_issued_at FROM handheld_devices
     WHERE BINARY TRIM(name) = BINARY ? AND is_active = 1 LIMIT 1`,
    [deviceName]
  );
  return rows[0] || null;
}

/** Active registered handheld device by id, or null. */
async function findRegisteredDeviceById(deviceId) {
  const [rows] = await db.query(
    'SELECT id, name, platform, license_issued_at FROM handheld_devices WHERE id = ? AND is_active = 1 LIMIT 1',
    [deviceId]
  );
  return rows[0] || null;
}

function deviceNotRegistered(res) {
  return res.status(403).json({
    status: false,
    code: 'DEVICE_NOT_REGISTERED',
    message: 'Device not registered',
  });
}

/**
 * POST /api/mobile/login
 * Android login: username, password and deviceName are required. The device must be
 * registered (and active) in Handheld Devices. Tokens are bound to that device.
 */
async function mobileLogin(req, res) {
  const { username, password } = req.body || {};
  const deviceName = String(req.body?.deviceName ?? req.body?.device_name ?? '').trim();

  if (!username || !password) {
    return res.status(400).json({
      status: false,
      message: 'Username and password are required',
    });
  }
  if (!deviceName) {
    return res.status(400).json({
      status: false,
      message: 'deviceName is required',
    });
  }

  const locked = getLockStatus(username);
  if (locked?.locked) {
    return res.status(429).json(loginFailurePayload(locked));
  }

  // Username is case-sensitive (Admin ≠ admin).
  const [rows] = await db.query(
    `SELECT ${AUTH_USER_SELECT}, password_hash FROM users
     WHERE BINARY TRIM(username) = BINARY ? LIMIT 1`,
    [username.trim()]
  );

  if (!rows.length) {
    const limit = recordFailure(username);
    await audit.log('Login Failure', 'Login Failure', `User ${username} mobile login failed — user not found`, username);
    return res.status(limit.locked ? 429 : 401).json(loginFailurePayload(limit));
  }

  const user = rows[0];
  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    const limit = recordFailure(username);
    await audit.log('Login Failure', 'Login Failure', `User ${username} mobile login failed — wrong password`, username, user.id);
    return res.status(limit.locked ? 429 : 401).json(loginFailurePayload(limit));
  }

  clearFailures(username);

  // Checked after credentials so the device registry is not exposed to anonymous callers.
  const device = await findRegisteredDeviceByName(deviceName);
  if (!device) {
    await audit.log(
      'Login Failure',
      'Login Failure',
      `User ${username} mobile login failed — device "${deviceName}" not registered`,
      username,
      user.id
    );
    return deviceNotRegistered(res);
  }

  if (!device.license_issued_at) {
    await audit.log(
      'Login Failure',
      'Login Failure',
      `User ${username} mobile login failed — device "${deviceName}" not licensed`,
      username,
      user.id
    );
    return res.status(403).json({
      status: false,
      code: 'DEVICE_NOT_LICENSED',
      message: 'This handheld device does not have a license. Ask a Super Administrator to issue one.',
    });
  }

  const accessToken = generateAccessToken(user, device);
  const refreshToken = generateRefreshToken(user, device);
  const expiresAt = getRefreshTokenExpiryDate();

  await refreshTokenService.saveRefreshToken(user.id, refreshToken, expiresAt, {
    deviceId: device.id,
  });
  await db.query('INSERT INTO login_logs (user_id, username) VALUES (?, ?)', [user.id, user.username]);
  await audit.log(
    'Login',
    'User Logged In',
    `User ${username} signed in from handheld "${device.name}"`,
    username,
    user.id
  );

  let licenseMeta = { expired: false, expires_at: null, warnings: [] };
  try {
    const { getUsage, softLicenseMeta } = require('../lib/siteLicense');
    licenseMeta = softLicenseMeta(await getUsage());
  } catch (_) { /* optional */ }

  return res.json({
    status: true,
    message: 'Login successful',
    user: toAuthUser(user),
    device: {
      id: device.id,
      name: device.name,
      platform: device.platform,
      licensed: true,
      license_issued_at: device.license_issued_at,
    },
    license: licenseMeta,
    accessToken,
    refreshToken,
  });
}

/**
 * POST /api/auth/refresh-token
 * Validates refresh JWT + DB session; rotates refresh token; returns new access token.
 */
async function refreshToken(req, res) {
  const { refreshToken: token } = req.body;

  if (!token) {
    return res.status(400).json({
      status: false,
      message: 'refreshToken is required',
    });
  }

  let decoded;
  try {
    decoded = verifyRefreshToken(token);
  } catch (err) {
    const expired = err.name === 'TokenExpiredError';
    return res.status(expired ? 403 : 403).json({
      status: false,
      message: expired ? 'Refresh token expired' : 'Invalid refresh token',
    });
  }

  const session = await refreshTokenService.findValidSession(token);
  if (!session || session.user_id !== decoded.id) {
    return res.status(403).json({
      status: false,
      code: 'SESSION_REVOKED',
      message: 'Invalid or revoked refresh token',
    });
  }

  const [users] = await db.query(
    'SELECT id, username, profile_type FROM users WHERE id = ? LIMIT 1',
    [decoded.id]
  );
  if (!users.length) {
    await refreshTokenService.revokeById(session.id);
    return res.status(403).json({
      status: false,
      message: 'User account no longer exists',
      code: 'USER_NOT_FOUND',
    });
  }

  const user = users[0];

  // Device-bound (Android) sessions: the device must still be registered, active, and licensed.
  let device = null;
  if (decoded.deviceId) {
    device = await findRegisteredDeviceById(decoded.deviceId);
    if (!device) {
      await refreshTokenService.revokeById(session.id);
      return deviceNotRegistered(res);
    }
    if (!device.license_issued_at) {
      await refreshTokenService.revokeById(session.id);
      return res.status(403).json({
        status: false,
        code: 'DEVICE_NOT_LICENSED',
        message: 'This handheld device does not have a license. Ask a Super Administrator to issue one.',
      });
    }
  }

  const accessToken = generateAccessToken(user, device);

  // Rotate refresh token (enterprise best practice)
  const newRefreshToken = generateRefreshToken(user, device);
  const expiresAt = getRefreshTokenExpiryDate();
  await refreshTokenService.revokeById(session.id);
  await refreshTokenService.saveRefreshToken(user.id, newRefreshToken, expiresAt, {
    deviceId: device?.id || null,
  });

  return res.json({
    status: true,
    message: 'Token refreshed',
    accessToken,
    refreshToken: newRefreshToken,
  });
}

/**
 * POST /api/auth/logout
 * Revokes refresh token session.
 * Public route (no Bearer required) — resolve the user from the refresh session so Logout is audited.
 */
async function logout(req, res) {
  const { refreshToken: token } = req.body;

  if (!token) {
    return res.status(400).json({
      status: false,
      message: 'refreshToken is required',
    });
  }

  let userId = req.user?.id || null;
  let username = req.user?.username || null;

  // Optional Bearer (logout is public; frontend may still send access token).
  if (!userId) {
    try {
      const header = req.headers.authorization || '';
      const parts = header.split(' ');
      if (parts.length === 2 && parts[0] === 'Bearer') {
        const { verifyAccessToken } = require('../helpers/jwt');
        const decoded = verifyAccessToken(parts[1]);
        userId = decoded.id || null;
        username = decoded.username || null;
      }
    } catch {
      /* ignore invalid/expired access token — refresh session is enough */
    }
  }

  // Look up before revoke — primary path when no Bearer is sent.
  const session = await refreshTokenService.findValidSession(token);
  if (session?.user_id) {
    userId = session.user_id;
    if (!username) {
      const [[row]] = await db.query(
        'SELECT username FROM users WHERE id = ? LIMIT 1',
        [userId]
      );
      username = row?.username || null;
    }
  }

  const revoked = await refreshTokenService.revokeRefreshToken(token);

  if (userId) {
    await audit.log(
      'Logout',
      'User Logged Out',
      `User ${username || userId} signed out`,
      username || String(userId),
      userId
    );
  }

  return res.json({
    status: true,
    message: revoked ? 'Logout successful' : 'Session already ended',
  });
}

/**
 * GET /api/auth/me — current user from access token.
 */
async function me(req, res) {
  const [rows] = await db.query(
    `SELECT ${AUTH_USER_SELECT} FROM users WHERE id = ? LIMIT 1`,
    [req.user.id]
  );

  if (!rows.length) {
    return res.status(401).json({ status: false, message: 'User not found' });
  }

  return res.json({ status: true, user: toAuthUser(rows[0]) });
}

/**
 * GET /api/auth/protected-sample — example protected route.
 */
async function protectedSample(req, res) {
  return res.json({
    status: true,
    message: 'Protected route accessed successfully',
    user: req.user,
  });
}

module.exports = {
  login,
  mobileLogin,
  refreshToken,
  logout,
  me,
  protectedSample,
};
