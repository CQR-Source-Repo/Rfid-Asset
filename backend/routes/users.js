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
const { canManageUsers, toSessionUser } = require('../lib/userAuthz');
const { getRoleById, getRoleByKey, flagsFromPermissions, accessFromRole, profileTypeForRole } = require('../lib/roles');

/** Match /auth/me / login user shape so the client can refresh session after role change. */
async function toAuthUser(user) {
  const session = await toSessionUser(user);
  return {
    ...session,
    created_at: user.created_at,
    last_logged_at: user.last_logged_at,
  };
}

async function resolveAssignedRole(roleId, profileType) {
  if (roleId) {
    const role = await getRoleById(roleId);
    if (!role) return { error: 'Role not found' };
    return { role };
  }
  const key = profileType === 'super_admin' ? 'super_admin' : profileType === 'admin' ? 'admin' : 'normal';
  const role = await getRoleByKey(key);
  if (!role) return { error: 'Roles are not configured. Run migration 046_roles.js' };
  return { role };
}

function canAssignRole(authz, role) {
  if (!role?.is_super_admin) return true;
  return Boolean(authz?.isSuperAdmin);
}

async function assetPrivilegesToJson(raw) {
  const result = await validateAndNormalizeAssetPrivileges(raw);
  if (!result.ok) return result;
  return { ok: true, json: result.value ? JSON.stringify(result.value) : null };
}

const SELECT_COLS = `
  u.id, u.username, u.email, u.profile_type, u.role_id,
  u.location_privileges, u.location_can_modify, u.location_can_delete,
  u.location_type_privileges, u.location_type_can_modify, u.location_type_can_delete,
  u.asset_type_privileges, u.asset_type_can_modify, u.asset_type_can_delete,
  u.asset_privileges, u.asset_can_modify, u.asset_can_delete,
  u.created_at,
  (SELECT MAX(ll.logged_in_at) FROM login_logs ll WHERE ll.user_id = u.id) AS last_logged_at
`;

// GET all users. Managers see everyone; others see only themselves.
router.get('/', async (req, res, next) => {
  try {
    const manage = canManageUsers(req.authz);
    const [rows] = manage
      ? await db.query(`SELECT ${SELECT_COLS} FROM users u ORDER BY u.username`)
      : await db.query(`SELECT ${SELECT_COLS} FROM users u WHERE u.id = ?`, [req.user.id]);
    res.json(await Promise.all(rows.map((row) => toAuthUser(row))));
  } catch (err) {
    next(err);
  }
});

// GET single user
router.get('/:id', async (req, res, next) => {
  try {
    const requestedId = Number(req.params.id);
    if (!canManageUsers(req.authz) && requestedId !== Number(req.user?.id)) {
      return res.status(403).json({ message: 'You do not have permission to view this user' });
    }
    const [rows] = await db.query(`SELECT ${SELECT_COLS} FROM users u WHERE u.id = ?`, [requestedId]);
    if (!rows.length) return res.status(404).json({ message: 'Not found' });
    res.json(await toAuthUser(rows[0]));
  } catch (err) {
    next(err);
  }
});

// POST create user
router.post('/', requireUserAdmin, async (req, res) => {
  const {
    username, email, password, profile_type, role_id,
    location_privileges,
    location_type_privileges,
    asset_type_privileges,
    asset_privileges,
  } = req.body;

  const assigned = await resolveAssignedRole(role_id, profile_type || 'admin');
  if (assigned.error) return res.status(400).json({ status: false, message: assigned.error });
  if (!canAssignRole(req.authz, assigned.role)) {
    return res.status(403).json({ status: false, message: 'Only a Super Administrator can assign the Super Administrator role' });
  }
  const roleFlags = flagsFromPermissions(accessFromRole(assigned.role).permissions, Boolean(assigned.role.is_super_admin));
  const assignedProfile = profileTypeForRole(assigned.role);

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
        username, email, password_hash, profile_type, role_id,
        location_privileges, location_can_modify, location_can_delete,
        location_type_privileges, location_type_can_modify, location_type_can_delete,
        asset_type_privileges, asset_type_can_modify, asset_type_can_delete,
        asset_privileges, asset_can_modify, asset_can_delete
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        username, email || null, password_hash, assignedProfile, assigned.role.id,
        location_privileges      ? JSON.stringify(location_privileges)      : null,
        roleFlags.location_can_modify ? 1 : 0,
        roleFlags.location_can_delete ? 1 : 0,
        location_type_privileges ? JSON.stringify(location_type_privileges) : null,
        roleFlags.location_type_can_modify ? 1 : 0,
        roleFlags.location_type_can_delete ? 1 : 0,
        asset_type_privileges    ? JSON.stringify(asset_type_privileges)    : null,
        roleFlags.asset_type_can_modify ? 1 : 0,
        roleFlags.asset_type_can_delete ? 1 : 0,
        assetPrivResolved.json,
        roleFlags.asset_can_modify ? 1 : 0,
        roleFlags.asset_can_delete ? 1 : 0,
      ]
    );
    await audit.log('User', 'Added', `User "${username}" (${assigned.role.name}) was created`, req.auditUser, req.auditUserId);
    res.status(201).json({ id: result.insertId });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ status: false, message: 'Username or email already exists' });
    }
    throw e;
  }
});

// PUT update user
router.put('/:id', requireUserAdmin, async (req, res) => {
  const {
    username, email, password, profile_type, role_id,
    location_privileges,
    location_type_privileges,
    asset_type_privileges,
    asset_privileges,
  } = req.body;

  const assigned = await resolveAssignedRole(role_id, profile_type);
  if (assigned.error) return res.status(400).json({ status: false, message: assigned.error });
  if (!canAssignRole(req.authz, assigned.role)) {
    return res.status(403).json({ status: false, message: 'Only a Super Administrator can assign the Super Administrator role' });
  }
  const roleFlags = flagsFromPermissions(accessFromRole(assigned.role).permissions, Boolean(assigned.role.is_super_admin));
  const assignedProfile = profileTypeForRole(assigned.role);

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
    ['location_can_modify',      roleFlags.location_can_modify ? 1 : 0],
    ['location_can_delete',      roleFlags.location_can_delete ? 1 : 0],
    ['location_type_privileges', location_type_privileges ? JSON.stringify(location_type_privileges) : null],
    ['location_type_can_modify', roleFlags.location_type_can_modify ? 1 : 0],
    ['location_type_can_delete', roleFlags.location_type_can_delete ? 1 : 0],
    ['asset_type_privileges',    asset_type_privileges    ? JSON.stringify(asset_type_privileges)    : null],
    ['asset_type_can_modify',    roleFlags.asset_type_can_modify ? 1 : 0],
    ['asset_type_can_delete',    roleFlags.asset_type_can_delete ? 1 : 0],
    ['asset_privileges',         assetPrivResolved.json],
    ['asset_can_modify',         roleFlags.asset_can_modify ? 1 : 0],
    ['asset_can_delete',         roleFlags.asset_can_delete ? 1 : 0],
  ];

  try {
    const userId = Number(req.params.id);
    const [[before]] = await db.query(
      'SELECT profile_type, role_id FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    if (!before) {
      return res.status(404).json({ status: false, message: 'User not found' });
    }

    const isSelf = Number(req.user?.id) === userId;
    // Do not allow lowering / changing your own role from this form (W-USR-019)
    if (isSelf && Number(before.role_id) !== Number(assigned.role.id)) {
      return res.status(400).json({
        status: false,
        message: 'You cannot change your own role. Ask another Super Administrator.',
      });
    }

    if (before.profile_type === 'super_admin' && assignedProfile !== 'super_admin') {
      const [[{ count }]] = await db.query(
        "SELECT COUNT(*) AS count FROM users WHERE profile_type = 'super_admin' OR role_id IN (SELECT id FROM roles WHERE is_super_admin = 1)"
      );
      if (Number(count) <= 1) {
        return res.status(400).json({ status: false, message: 'At least one Super Administrator must remain' });
      }
    }

    if (password) {
      const password_hash = await bcrypt.hash(password, 10);
      await db.query(
        `UPDATE users SET username=?, email=?, password_hash=?, profile_type=?, role_id=?,
          ${privCols.map(([c]) => `${c}=?`).join(', ')}
         WHERE id=?`,
        [username, email || null, password_hash, assignedProfile, assigned.role.id, ...privCols.map(([, v]) => v), userId]
      );
    } else {
      await db.query(
        `UPDATE users SET username=?, email=?, profile_type=?, role_id=?,
          ${privCols.map(([c]) => `${c}=?`).join(', ')}
         WHERE id=?`,
        [username, email || null, assignedProfile, assigned.role.id, ...privCols.map(([, v]) => v), userId]
      );
    }

    const roleChanged = Number(before.role_id) !== Number(assigned.role.id);
    // Role / privilege changes must invalidate JWTs that still carry the old profile_type.
    if (roleChanged) {
      await refreshTokenService.revokeAllForUser(userId);
    }

    await audit.log(
      'User',
      'Modified',
      roleChanged
        ? `User "${username}" was updated (role changed to ${assigned.role.name})`
        : `User "${username}" was updated`,
      req.auditUser,
      req.auditUserId
    );

    const [freshRows] = await db.query(
      `SELECT id, username, email, profile_type, role_id,
        location_privileges, location_can_modify, location_can_delete,
        location_type_privileges, location_type_can_modify, location_type_can_delete,
        asset_type_privileges, asset_type_can_modify, asset_type_can_delete,
        asset_privileges, asset_can_modify, asset_can_delete
       FROM users WHERE id = ? LIMIT 1`,
      [userId]
    );
    const freshUser = freshRows[0] ? await toAuthUser(freshRows[0]) : null;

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
router.delete('/bulk', requireUserAdmin, async (req, res, next) => {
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
router.delete('/:id', requireUserAdmin, async (req, res) => {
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
