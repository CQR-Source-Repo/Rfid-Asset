/** In-memory login rate limit: max failed password attempts, then a short lockout. */

const MAX_ATTEMPTS = 10;
const LOCKOUT_MS = 60 * 1000;

/** @type {Map<string, { count: number, lockedUntil: number | null }>} */
const attemptsByUser = new Map();

function normalizeKey(username) {
  return String(username || '').trim().toLowerCase();
}

function remainingLockSeconds(entry) {
  if (!entry?.lockedUntil) return 0;
  const ms = entry.lockedUntil - Date.now();
  if (ms <= 0) return 0;
  return Math.ceil(ms / 1000);
}

/**
 * @returns {{ locked: boolean, retryAfterSeconds: number, remainingAttempts: number } | null}
 * null = not locked
 */
function getLockStatus(username) {
  const key = normalizeKey(username);
  if (!key) return null;
  const entry = attemptsByUser.get(key);
  if (!entry) return null;

  const retryAfterSeconds = remainingLockSeconds(entry);
  if (retryAfterSeconds > 0) {
    return {
      locked: true,
      retryAfterSeconds,
      remainingAttempts: 0,
    };
  }

  if (entry.lockedUntil) {
    // Lock expired — clear and allow a fresh window.
    attemptsByUser.delete(key);
  }
  return null;
}

/**
 * Record a failed login. Returns remaining tries or lockout info.
 * @returns {{ locked: boolean, retryAfterSeconds: number, remainingAttempts: number }}
 */
function recordFailure(username) {
  const key = normalizeKey(username);
  if (!key) {
    return { locked: false, retryAfterSeconds: 0, remainingAttempts: MAX_ATTEMPTS };
  }

  const existingLock = getLockStatus(username);
  if (existingLock?.locked) return existingLock;

  const entry = attemptsByUser.get(key) || { count: 0, lockedUntil: null };
  entry.count += 1;

  if (entry.count >= MAX_ATTEMPTS) {
    entry.count = 0;
    entry.lockedUntil = Date.now() + LOCKOUT_MS;
    attemptsByUser.set(key, entry);
    return {
      locked: true,
      retryAfterSeconds: Math.ceil(LOCKOUT_MS / 1000),
      remainingAttempts: 0,
    };
  }

  entry.lockedUntil = null;
  attemptsByUser.set(key, entry);
  return {
    locked: false,
    retryAfterSeconds: 0,
    remainingAttempts: MAX_ATTEMPTS - entry.count,
  };
}

function clearFailures(username) {
  const key = normalizeKey(username);
  if (key) attemptsByUser.delete(key);
}

function formatRetryClock(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

module.exports = {
  MAX_ATTEMPTS,
  LOCKOUT_MS,
  getLockStatus,
  recordFailure,
  clearFailures,
  formatRetryClock,
};
