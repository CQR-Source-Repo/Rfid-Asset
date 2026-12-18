const crypto = require('crypto');
const db = require('../db');

/** Hash refresh token for secure DB storage. */
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Persist refresh token session (supports multiple devices per user).
 * @param {number} userId
 * @param {string} refreshToken
 * @param {Date} expiresAt
 * @param {{ deviceId?: number|null }} [opts]
 */
async function saveRefreshToken(userId, refreshToken, expiresAt, opts = {}) {
  const tokenHash = hashToken(refreshToken);
  const deviceId = opts.deviceId != null ? Number(opts.deviceId) : null;
  try {
    await db.query(
      `INSERT INTO refresh_tokens (user_id, device_id, refresh_token, expires_at, last_used_at)
       VALUES (?, ?, ?, ?, NOW())`,
      [userId, deviceId, tokenHash, expiresAt]
    );
  } catch (err) {
    // Pre-migration fallback (no device_id / last_used_at columns yet)
    if (err.code === 'ER_BAD_FIELD_ERROR') {
      await db.query(
        `INSERT INTO refresh_tokens (user_id, refresh_token, expires_at) VALUES (?, ?, ?)`,
        [userId, tokenHash, expiresAt]
      );
      return;
    }
    throw err;
  }
}

/**
 * Find valid session by refresh token string.
 */
async function findValidSession(refreshToken) {
  const tokenHash = hashToken(refreshToken);
  try {
    const [rows] = await db.query(
      `SELECT id, user_id, device_id, expires_at FROM refresh_tokens
       WHERE refresh_token = ? AND expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );
    return rows[0] || null;
  } catch (err) {
    if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;
    const [rows] = await db.query(
      `SELECT id, user_id, expires_at FROM refresh_tokens
       WHERE refresh_token = ? AND expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );
    return rows[0] ? { ...rows[0], device_id: null } : null;
  }
}

/** Touch last_used_at so SESSION_EXISTS only sees recently active web sessions. */
async function touchSession(id) {
  try {
    await db.query('UPDATE refresh_tokens SET last_used_at = NOW() WHERE id = ?', [id]);
  } catch (err) {
    if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;
  }
}

/**
 * Remove a single session by refresh token.
 */
async function revokeRefreshToken(refreshToken) {
  const tokenHash = hashToken(refreshToken);
  const [result] = await db.query(
    'DELETE FROM refresh_tokens WHERE refresh_token = ?',
    [tokenHash]
  );
  return result.affectedRows > 0;
}

/**
 * Remove session by DB row id (used during rotation).
 */
async function revokeById(id) {
  await db.query('DELETE FROM refresh_tokens WHERE id = ?', [id]);
}

/**
 * Remove all sessions for a user.
 */
async function revokeAllForUser(userId) {
  await db.query('DELETE FROM refresh_tokens WHERE user_id = ?', [userId]);
}

/**
 * Remove web-only sessions (device_id IS NULL). Handheld refresh rows stay.
 */
async function revokeWebSessionsForUser(userId) {
  try {
    await db.query(
      'DELETE FROM refresh_tokens WHERE user_id = ? AND device_id IS NULL',
      [userId]
    );
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR') {
      await revokeAllForUser(userId);
      return;
    }
    throw err;
  }
}

/**
 * Recently active web sessions only (ignores handheld + stale closed-tab rows).
 * Window: last 30 minutes of last_used_at.
 */
async function countActiveWebSessions(userId, { withinMinutes = 30 } = {}) {
  const mins = Math.max(1, Number(withinMinutes) || 30);
  try {
    const [[{ count }]] = await db.query(
      `SELECT COUNT(*) AS count FROM refresh_tokens
       WHERE user_id = ?
         AND device_id IS NULL
         AND expires_at > NOW()
         AND last_used_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
      [userId, mins]
    );
    return Number(count) || 0;
  } catch (err) {
    if (err.code !== 'ER_BAD_FIELD_ERROR') throw err;
    const [[{ count }]] = await db.query(
      'SELECT COUNT(*) AS count FROM refresh_tokens WHERE user_id = ? AND expires_at > NOW()',
      [userId]
    );
    return Number(count) || 0;
  }
}

/** @deprecated use countActiveWebSessions for web login conflict checks */
async function countActiveSessions(userId) {
  return countActiveWebSessions(userId);
}

/**
 * Delete expired tokens (optional housekeeping).
 */
async function purgeExpired() {
  await db.query('DELETE FROM refresh_tokens WHERE expires_at <= NOW()');
}

module.exports = {
  saveRefreshToken,
  findValidSession,
  touchSession,
  revokeRefreshToken,
  revokeById,
  revokeAllForUser,
  revokeWebSessionsForUser,
  countActiveSessions,
  countActiveWebSessions,
  purgeExpired,
  hashToken,
};
