const express = require('express');
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const { TABS, PERMISSIONS, normalizeTabs, normalizePermissions } = require('../lib/roleCatalog');
const { serializeRole, getRoleById } = require('../lib/roles');
const { canManageRoles, canManageUsers, deny } = require('../lib/userAuthz');

function requireRoleReader(req, res, next) {
  if (!req.authz) return deny(res, 'Authentication required', 401);
  if (canManageRoles(req.authz) || canManageUsers(req.authz)) return next();
  return deny(res, 'You do not have permission to view roles');
}

function requireRoleManager(req, res, next) {
  if (!req.authz) return deny(res, 'Authentication required', 401);
  if (!canManageRoles(req.authz)) return deny(res, 'You do not have permission to manage roles');
  return next();
}

router.get('/catalog', requireRoleReader, (req, res) => {
  res.json({ tabs: TABS, permissions: PERMISSIONS });
});

router.get('/', requireRoleReader, async (req, res, next) => {
  try {
    const [rows] = await db.query(
      `SELECT r.*, (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS user_count
       FROM roles r
       ORDER BY r.is_super_admin DESC, r.is_system DESC, r.name`
    );
    res.json(rows.map(serializeRole));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requireRoleReader, async (req, res, next) => {
  try {
    const role = await getRoleById(req.params.id);
    if (!role) return res.status(404).json({ message: 'Role not found' });
    const [[{ user_count }]] = await db.query(
      'SELECT COUNT(*) AS user_count FROM users WHERE role_id = ?',
      [role.id]
    );
    res.json(serializeRole({ ...role, user_count }));
  } catch (err) {
    next(err);
  }
});

router.post('/', requireRoleManager, async (req, res, next) => {
  try {
    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ message: 'Role name is required' });
    if (name.length > 80) return res.status(400).json({ message: 'Role name is too long' });

    const permissions = normalizePermissions(req.body?.permissions);
    const visible_tabs = normalizeTabs(req.body?.visible_tabs);
    const [result] = await db.query(
      `INSERT INTO roles (name, role_key, is_system, is_super_admin, permissions, visible_tabs)
       VALUES (?, NULL, 0, 0, ?, ?)`,
      [name, JSON.stringify(permissions), JSON.stringify(visible_tabs)]
    );
    await audit.log('Role', 'Added', `Role "${name}" was created`, req.auditUser, req.auditUserId);
    const role = await getRoleById(result.insertId);
    res.status(201).json(serializeRole(role));
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ message: 'A role with this name already exists' });
    }
    next(err);
  }
});

router.put('/:id', requireRoleManager, async (req, res, next) => {
  try {
    const role = await getRoleById(req.params.id);
    if (!role) return res.status(404).json({ message: 'Role not found' });
    if (role.is_super_admin) {
      return res.status(400).json({ message: 'Super Administrator always has every permission and tab' });
    }

    const name = String(req.body?.name || '').trim();
    if (!name) return res.status(400).json({ message: 'Role name is required' });
    if (role.is_super_admin && name !== role.name) {
      return res.status(400).json({ message: 'Super Administrator cannot be renamed' });
    }

    const permissions = normalizePermissions(req.body?.permissions);
    const visible_tabs = normalizeTabs(req.body?.visible_tabs);
    await db.query(
      'UPDATE roles SET name = ?, permissions = ?, visible_tabs = ? WHERE id = ?',
      [name, JSON.stringify(permissions), JSON.stringify(visible_tabs), role.id]
    );
    await audit.log('Role', 'Modified', `Role "${name}" was updated`, req.auditUser, req.auditUserId);
    res.json(serializeRole(await getRoleById(role.id)));
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ message: 'A role with this name already exists' });
    }
    next(err);
  }
});

router.delete('/:id', requireRoleManager, async (req, res, next) => {
  try {
    const role = await getRoleById(req.params.id);
    if (!role) return res.status(404).json({ message: 'Role not found' });
    if (role.is_super_admin) return res.status(400).json({ message: 'Super Administrator cannot be deleted' });

    const [[{ user_count }]] = await db.query(
      'SELECT COUNT(*) AS user_count FROM users WHERE role_id = ?',
      [role.id]
    );
    if (Number(user_count) > 0) {
      return res.status(400).json({ message: 'Move users to another role before deleting this role' });
    }

    await db.query('DELETE FROM roles WHERE id = ?', [role.id]);
    await audit.log('Role', 'Deleted', `Role "${role.name}" was deleted`, req.auditUser, req.auditUserId);
    res.json({ message: 'Deleted' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
