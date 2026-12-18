const express  = require('express');
const router   = express.Router();
const db       = require('../db');
const bcrypt   = require('bcryptjs');
const audit    = require('../audit');
const refreshTokenService = require('../services/refreshTokenService');
const {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiryDate,
} = require('../helpers/jwt');

const { requireUserAdmin } = require('../middleware/requireAuthz');
const { validateAndNormalizeAssetPrivileges } = require('../lib/assetPrivilegeValidation');
const { validatePasswordStrength } = require('../lib/passwordPolicy');

function asBool(v) {
  return v === 1 || v === true || v === '1';
}

/** Match /auth/me / login user shape so the client can refresh session after role change. */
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

async function assetPrivilegesToJson(raw) {
  const result = await validateAndNormalizeAssetPrivileges(raw);
  if (!result.ok) return result;
  return { ok: true, json: result.value ? JSON.stringify(result.value) : null };
}

const SELECT_COLS = `
  u.id, u.username, u.email, u.profile_type,
  u.location_privileges, u.location_can_modify, u.location_can_delete,
  u.location_type_privileges, u.location_type_can_modify, u.location_type_can_delete,
  u.asset_type_privileges, u.asset_type_can_modify, u.asset_type_can_delete,
  u.asset_privileges, u.asset_can_modify, u.asset_can_delete,
  u.created_at,
  (SELECT MAX(ll.logged_in_at) FROM login_logs ll WHERE ll.user_id = u.id) AS last_logged_at
`;

// router.use(requireUserAdmin);

// GET all users
router.get('/', async (req, res) => {
  const [rows] = await db.query(`SELECT ${SELECT_COLS} FROM users u ORDER BY u.username`);
  res.json(rows);
});

// GET single user
router.get('/:id', async (req, res) => {
  const [rows] = await db.query(`SELECT ${SELECT_COLS} FROM users u WHERE u.id = ?`, [req.params.id]);
  if (!rows.length) return res.status(404).json({ message: 'Not found' });
  res.json(rows[0]);
});

// POST create user
router.post('/', async (req, res) => {
  const {
    username, email, password, profile_type,
    location_privileges, location_can_modify, location_can_delete,
    location_type_privileges, location_type_can_modify, location_type_can_delete,
    asset_type_privileges, asset_type_can_modify, asset_type_can_delete,
    asset_privileges, asset_can_modify, asset_can_delete,
  } = req.body;

  if (!username || !password)
    return res.status(400).json({ status: false, message: 'Username and password are required' });

  const passwordErr = validatePasswordStrength(password);
  if (passwordErr)
    return res.status(400).json({ status: false, message: passwordErr });

  // Email validation
  if (!email || !email.toString().trim())
    return res.status(400).json({ status: false, message: 'Email is required' });
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email.toString().trim()))
    return res.status(400).json({ status: false, message: 'Invalid email address' });

  const password_hash = await bcrypt.hash(password, 10);

  const assetPrivResolved = await assetPrivilegesToJson(asset_privileges);
  if (!assetPrivResolved.ok) {
    return res.status(400).json({ status: false, message: assetPrivResolved.message });
  }

  try {
    const [result] = await db.query(
      `INSERT INTO users (
        username, email, password_hash, profile_type,
        location_privileges, location_can_modify, location_can_delete,
        location_type_privileges, location_type_can_modify, location_type_can_delete,
        asset_type_privileges, asset_type_can_modify, asset_type_can_delete,
        asset_privileges, asset_can_modify, asset_can_delete
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        username, email || null, password_hash, profile_type || 'admin',
        location_privileges      ? JSON.stringify(location_privileges)      : null,
        location_can_modify      !== false ? 1 : 0,
        location_can_delete      !== false ? 1 : 0,
        location_type_privileges ? JSON.stringify(location_type_privileges) : null,
        location_type_can_modify !== false ? 1 : 0,
        location_type_can_delete !== false ? 1 : 0,
        asset_type_privileges    ? JSON.stringify(asset_type_privileges)    : null,
        asset_type_can_modify    !== false ? 1 : 0,
        asset_type_can_delete    !== false ? 1 : 0,
        assetPrivResolved.json,
        asset_can_modify         !== false ? 1 : 0,
        asset_can_delete         !== false ? 1 : 0,
      ]
    );
    await audit.log('User', 'Added', `User "${username}" (${profile_type || 'admin'}) was created`, req.auditUser, req.auditUserId);
    res.status(201).json({ id: result.insertId });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ status: false, message: 'Username or email already exists' });
    }
    throw e;
  }
});

// PUT update user
router.put('/:id', async (req, res) => {
  const {
    username, email, password, profile_type,
    location_privileges, location_can_modify, location_can_delete,
    location_type_privileges, location_type_can_modify, location_type_can_delete,
    asset_type_privileges, asset_type_can_modify, asset_type_can_delete,
    asset_privileges, asset_can_modify, asset_can_delete,
  } = req.body;

  // Email validation
  if (!email || !email.toString().trim())
    return res.status(400).json({ status: false, message: 'Email is required' });
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email.toString().trim()))
    return res.status(400).json({ status: false, message: 'Invalid email address' });

  if (password) {
    const passwordErr = validatePasswordStrength(password);
    if (passwordErr)
      return res.status(400).json({ status: false, message: passwordErr });
  }

  const assetPrivResolved = await assetPrivilegesToJson(asset_privileges);
  if (!assetPrivResolved.ok) {
    return res.status(400).json({ status: false, message: assetPrivResolved.message });
  }

  const privCols = [
    ['location_privileges',      location_privileges      ? JSON.stringify(location_privileges)      : null],
    ['location_can_modify',      location_can_modify      ? 1 : 0],
    ['location_can_delete',      location_can_delete      ? 1 : 0],
    ['location_type_privileges', location_type_privileges ? JSON.stringify(location_type_privileges) : null],
    ['location_type_can_modify', location_type_can_modify ? 1 : 0],
    ['location_type_can_delete', location_type_can_delete ? 1 : 0],
    ['asset_type_privileges',    asset_type_privileges    ? JSON.stringify(asset_type_privileges)    : null],
    ['asset_type_can_modify',    asset_type_can_modify    ? 1 : 0],
    ['asset_type_can_delete',    asset_type_can_delete    ? 1 : 0],
    ['asset_privileges',         assetPrivResolved.json],
    ['asset_can_modify',         asset_can_modify         ? 1 : 0],
    ['asset_can_delete',         asset_can_delete         ? 1 : 0],
  ];

  try {
    const userId = Number(req.params.id);
    const [[before]] = await db.query(
      'SELECT profile_type FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    if (!before) {
      return res.status(404).json({ status: false, message: 'User not found' });
    }

    const isSelf = Number(req.user?.id) === userId;
    // Do not allow lowering / changing your own role from this form (W-USR-019)
    if (isSelf && String(before.profile_type || '') !== String(profile_type || '')) {
      return res.status(400).json({
        status: false,
        message: 'You cannot change your own profile type. Ask another Super Administrator.',
      });
    }

    if (password) {
      const password_hash = await bcrypt.hash(password, 10);
      await db.query(
        `UPDATE users SET username=?, email=?, password_hash=?, profile_type=?,
          ${privCols.map(([c]) => `${c}=?`).join(', ')}
         WHERE id=?`,
        [username, email || null, password_hash, profile_type, ...privCols.map(([, v]) => v), userId]
      );
    } else {
      await db.query(
        `UPDATE users SET username=?, email=?, profile_type=?,
          ${privCols.map(([c]) => `${c}=?`).join(', ')}
         WHERE id=?`,
        [username, email || null, profile_type, ...privCols.map(([, v]) => v), userId]
      );
    }

    const roleChanged = String(before.profile_type || '') !== String(profile_type || '');
    // Role / privilege changes must invalidate JWTs that still carry the old profile_type.
    if (roleChanged) {
      await refreshTokenService.revokeAllForUser(userId);
    }

    await audit.log(
      'User',
      'Modified',
      roleChanged
        ? `User "${username}" was updated (role ${before.profile_type} → ${profile_type})`
        : `User "${username}" was updated`,
      req.auditUser,
      req.auditUserId
    );

    const [freshRows] = await db.query(
      `SELECT id, username, email, profile_type,
        location_privileges, location_can_modify, location_can_delete,
        location_type_privileges, location_type_can_modify, location_type_can_delete,
        asset_type_privileges, asset_type_can_modify, asset_type_can_delete,
        asset_privileges, asset_can_modify, asset_can_delete
       FROM users WHERE id = ? LIMIT 1`,
      [userId]
    );
    const freshUser = freshRows[0] ? toAuthUser(freshRows[0]) : null;

    const payload = {
      message: 'Updated',
      roleChanged,
      user: freshUser,
    };

    // Keep the editor signed in with a fresh token that matches the new role.
    if (isSelf && roleChanged && freshRows[0]) {
      const accessToken = generateAccessToken(freshRows[0]);
      const refreshToken = generateRefreshToken(freshRows[0]);
      const expiresAt = getRefreshTokenExpiryDate();
      await refreshTokenService.saveRefreshToken(userId, refreshToken, expiresAt, { deviceId: null });
      payload.accessToken = accessToken;
      payload.refreshToken = refreshToken;
      payload.mustRefreshSession = true;
    } else if (roleChanged && !isSelf) {
      payload.sessionsRevoked = true;
    }

    res.json(payload);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ status: false, message: 'Username or email already exists' });
    }
    throw e;
  }
});

// BULK DELETE users
router.delete('/bulk', async (req, res, next) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || !ids.length)
      return res.status(400).json({ message: 'ids array is required' });

    const selfId = Number(req.user?.id);
    if (ids.some((id) => Number(id) === selfId)) {
      return res.status(400).json({ message: 'You cannot delete your own account' });
    }

    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await db.query(`SELECT username FROM users WHERE id IN (${placeholders})`, ids);
    for (const id of ids) {
      await refreshTokenService.revokeAllForUser(id);
    }
    await db.query(`DELETE FROM users WHERE id IN (${placeholders})`, ids);

    for (const row of rows)
      await audit.log('User', 'Deleted', `User "${row.username}" was deleted`, req.auditUser, req.auditUserId);

    res.json({ message: `${rows.length} user(s) deleted` });
  } catch (e) { next(e); }
});

// DELETE user
router.delete('/:id', async (req, res) => {
  if (Number(req.user?.id) === Number(req.params.id)) {
    return res.status(400).json({ message: 'You cannot delete your own account' });
  }
  const [rows] = await db.query('SELECT username FROM users WHERE id=?', [req.params.id]);
  await refreshTokenService.revokeAllForUser(req.params.id);
  await db.query('DELETE FROM users WHERE id = ?', [req.params.id]);
  if (rows.length) await audit.log('User', 'Deleted', `User "${rows[0].username}" was deleted`, req.auditUser, req.auditUserId);
  res.json({ message: 'Deleted' });
});

module.exports = router;
