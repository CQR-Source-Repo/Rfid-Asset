const db = require('../db');

const ASSET_LICENSE_LIMIT = 'ASSET_LICENSE_LIMIT';
const DEVICE_NOT_LICENSED = 'DEVICE_NOT_LICENSED';
const READER_NOT_LICENSED = 'READER_NOT_LICENSED';
const HANDHELD_SLOTS_FULL = 'HANDHELD_SLOTS_FULL';
const FIXED_SLOTS_FULL = 'FIXED_SLOTS_FULL';

async function fetchLicenseRow() {
  try {
    const [rows] = await db.query(
      `SELECT id, asset_limit, max_handheld, max_fixed, expires_at, updated_at, updated_by
       FROM site_license WHERE id = 1 LIMIT 1`
    );
    return rows[0] || null;
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return null;
    throw err;
  }
}

function toIntOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) return NaN;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return n;
}

function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    // Use local calendar date — toISOString() can shift a DATE into the previous day in UTC.
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  const s = String(value).trim();
  if (!s) return null;
  // Prefer YYYY-MM-DD prefix from MySQL DATE / ISO strings
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s.slice(0, 10);
}

function isExpired(expiresAt) {
  const d = dateOnly(expiresAt);
  if (!d) return false;
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return d < todayStr;
}

function isConfigured(row) {
  if (!row) return false;
  return (
    row.asset_limit != null
    || row.max_handheld != null
    || row.max_fixed != null
    || row.expires_at != null
  );
}

async function countAssets() {
  const [[{ count }]] = await db.query('SELECT COUNT(*) AS count FROM assets');
  return Number(count) || 0;
}

async function countLicensedHandheld() {
  try {
    const [[{ count }]] = await db.query(
      'SELECT COUNT(*) AS count FROM handheld_devices WHERE license_issued_at IS NOT NULL'
    );
    return Number(count) || 0;
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR') return 0;
    throw err;
  }
}

async function countLicensedFixed() {
  try {
    const [[{ count }]] = await db.query(
      'SELECT COUNT(*) AS count FROM readers WHERE license_issued_at IS NOT NULL'
    );
    return Number(count) || 0;
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR') return 0;
    throw err;
  }
}

function buildWarnings(row, usage) {
  const warnings = [];
  if (!isConfigured(row)) {
    warnings.push({ code: 'LICENSE_NOT_CONFIGURED', message: 'Site license is not configured yet' });
  }
  if (isExpired(row?.expires_at)) {
    warnings.push({
      code: 'LICENSE_EXPIRED',
      message: `License date expired on ${dateOnly(row.expires_at)}. The system still works — renew to clear this warning.`,
    });
  }
  if (row?.asset_limit != null && usage.asset_count >= row.asset_limit) {
    warnings.push({
      code: 'ASSET_LIMIT_REACHED',
      message: `Asset limit reached (${usage.asset_count} / ${row.asset_limit}). New assets cannot be added until the limit is increased.`,
    });
  }
  return warnings;
}

async function getUsage() {
  const row = await fetchLicenseRow();
  const [asset_count, handheld_licensed, fixed_licensed] = await Promise.all([
    countAssets(),
    countLicensedHandheld(),
    countLicensedFixed(),
  ]);

  const usage = {
    configured: isConfigured(row),
    asset_count,
    asset_limit: row?.asset_limit ?? null,
    handheld_licensed,
    max_handheld: row?.max_handheld ?? null,
    fixed_licensed,
    max_fixed: row?.max_fixed ?? null,
    expires_at: dateOnly(row?.expires_at),
    expired: isExpired(row?.expires_at),
    updated_at: row?.updated_at || null,
    updated_by: row?.updated_by || null,
  };
  usage.warnings = buildWarnings(row, usage);
  usage.assets_remaining =
    usage.asset_limit == null ? null : Math.max(0, usage.asset_limit - usage.asset_count);
  usage.handheld_slots_remaining =
    usage.max_handheld == null ? null : Math.max(0, usage.max_handheld - usage.handheld_licensed);
  usage.fixed_slots_remaining =
    usage.max_fixed == null ? null : Math.max(0, usage.max_fixed - usage.fixed_licensed);
  return usage;
}

async function getLicense() {
  return getUsage();
}

function assetLimitError(assetCount, assetLimit, requested) {
  const remaining = Math.max(0, assetLimit - assetCount);
  return {
    status: 403,
    body: {
      status: false,
      code: ASSET_LICENSE_LIMIT,
      message: remaining === 0
        ? `Asset license limit reached (${assetCount} / ${assetLimit}). Cannot add more assets.`
        : `Asset license allows ${remaining} more asset(s) (limit ${assetLimit}). Requested ${requested}.`,
      usage: {
        asset_count: assetCount,
        asset_limit: assetLimit,
        remaining,
      },
    },
  };
}

/**
 * Hard check before creating `n` new assets.
 * Pass a transaction connection to lock site_license and avoid concurrent overshoot.
 * @returns {null|{status:number, body:object}} error response shape or null if ok
 */
async function assertCanCreateAssets(n = 1, conn = null) {
  const count = Math.max(0, Number(n) || 0);
  if (count <= 0) return null;
  if (conn) {
    try {
      await conn.query('SELECT id FROM site_license WHERE id = 1 FOR UPDATE');
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
  }
  let assetLimit = null;
  let assetCount;
  if (conn) {
    try {
      const [licRows] = await conn.query(
        'SELECT asset_limit FROM site_license WHERE id = 1 LIMIT 1'
      );
      assetLimit = licRows[0]?.asset_limit ?? null;
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
    const [[{ count: c }]] = await conn.query('SELECT COUNT(*) AS count FROM assets');
    assetCount = Number(c) || 0;
  } else {
    const usage = await getUsage();
    assetLimit = usage.asset_limit;
    assetCount = usage.asset_count;
  }
  if (assetLimit == null) return null;
  if (assetCount + count > assetLimit) {
    return assetLimitError(assetCount, assetLimit, count);
  }
  return null;
}

/**
 * Run `fn(conn)` inside a transaction after locking the site_license row.
 */
async function withLicenseLock(fn) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    try {
      await conn.query('SELECT id FROM site_license WHERE id = 1 FOR UPDATE');
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function assertCanIssueHandheld(conn = null) {
  if (conn) {
    try {
      await conn.query('SELECT id FROM site_license WHERE id = 1 FOR UPDATE');
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
  }
  const usage = await getUsage();
  if (usage.max_handheld == null) return null;
  if (usage.handheld_licensed >= usage.max_handheld) {
    return {
      status: 400,
      body: {
        status: false,
        code: HANDHELD_SLOTS_FULL,
        message: `Handheld license slots full (${usage.handheld_licensed} / ${usage.max_handheld})`,
      },
    };
  }
  return null;
}

async function assertCanIssueFixed(conn = null) {
  if (conn) {
    try {
      await conn.query('SELECT id FROM site_license WHERE id = 1 FOR UPDATE');
    } catch (err) {
      if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
    }
  }
  const usage = await getUsage();
  if (usage.max_fixed == null) return null;
  if (usage.fixed_licensed >= usage.max_fixed) {
    return {
      status: 400,
      body: {
        status: false,
        code: FIXED_SLOTS_FULL,
        message: `Fixed reader license slots full (${usage.fixed_licensed} / ${usage.max_fixed})`,
      },
    };
  }
  return null;
}

function softLicenseMeta(usage) {
  return {
    expired: !!usage.expired,
    expires_at: usage.expires_at,
    warnings: usage.warnings || [],
  };
}

module.exports = {
  ASSET_LICENSE_LIMIT,
  DEVICE_NOT_LICENSED,
  READER_NOT_LICENSED,
  HANDHELD_SLOTS_FULL,
  FIXED_SLOTS_FULL,
  fetchLicenseRow,
  getLicense,
  getUsage,
  isExpired,
  dateOnly,
  toIntOrNull,
  assertCanCreateAssets,
  assertCanIssueHandheld,
  assertCanIssueFixed,
  withLicenseLock,
  softLicenseMeta,
  countAssets,
};
