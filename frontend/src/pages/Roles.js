import { useEffect, useMemo, useRef, useState } from 'react';
import { getRoles, getRoleCatalog, createRole, updateRole, deleteRole } from '../api';
import { toastApiFailure } from '../apiErrorHandling';
import { useToast } from '../Toast';
import { useAuth } from '../AuthContext';
import ConfirmModal from '../components/ConfirmModal';
import { canPerm, isSuperAdmin } from '../access';
import './Roles.css';

function emptyPermissions(catalog) {
  const out = {};
  (catalog?.permissions || []).forEach((p) => { out[p.key] = false; });
  return out;
}

function groupItems(items) {
  const groups = [];
  const byGroup = new Map();
  (items || []).forEach((item) => {
    if (!byGroup.has(item.group)) {
      const group = { name: item.group, items: [] };
      byGroup.set(item.group, group);
      groups.push(group);
    }
    byGroup.get(item.group).items.push(item);
  });
  return groups;
}

function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

function roleMeta(role) {
  if (role.is_super_admin) return 'All permissions and tabs';
  const users = Number(role.user_count) || 0;
  return `${users} user${users === 1 ? '' : 's'}`;
}

export default function Roles() {
  const { currentUser } = useAuth();
  const { showToast } = useToast();
  const canManage = isSuperAdmin(currentUser) || canPerm(currentUser, 'roles_manage');
  const [catalog, setCatalog] = useState({ tabs: [], permissions: [] });
  const [roles, setRoles] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [section, setSection] = useState('tabs');
  const [editing, setEditing] = useState(false);
  const nameRef = useRef(null);

  const selected = roles.find((r) => r.id === selectedId) || null;
  const locked = Boolean(draft?.is_super_admin);
  const tabGroups = useMemo(() => groupItems(catalog.tabs), [catalog.tabs]);
  const permissionGroups = useMemo(() => groupItems(catalog.permissions), [catalog.permissions]);

  const enabledTabCount = locked
    ? catalog.tabs.length
    : (draft?.visible_tabs || []).length;
  const enabledPermissionCount = locked
    ? catalog.permissions.length
    : Object.values(draft?.permissions || {}).filter(Boolean).length;

  const load = async (preferId) => {
    const [catalogRes, rolesRes] = await Promise.all([getRoleCatalog(), getRoles()]);
    setCatalog(catalogRes.data || { tabs: [], permissions: [] });
    const list = Array.isArray(rolesRes.data) ? rolesRes.data : [];
    setRoles(list);
    const nextId = preferId || selectedId || list[0]?.id || null;
    const next = list.find((r) => r.id === nextId) || list[0] || null;
    setSelectedId(next?.id || null);
    setDraft(next ? { ...next, permissions: { ...next.permissions }, visible_tabs: [...(next.visible_tabs || [])] } : null);
    setEditing(false);
  };

  useEffect(() => {
    load().catch((e) => toastApiFailure(e, 'Roles'));
  }, []);

  const selectRole = (role, startEdit = false) => {
    setSelectedId(role.id);
    setSection('tabs');
    setEditing(Boolean(startEdit) && !role.is_super_admin);
    setDraft({
      ...role,
      permissions: { ...role.permissions },
      visible_tabs: [...(role.visible_tabs || [])],
    });
  };

  const startCreate = () => {
    setSelectedId(null);
    setSection('tabs');
    setEditing(true);
    setDraft({
      id: null,
      name: '',
      is_system: false,
      is_super_admin: false,
      visible_tabs: [],
      permissions: emptyPermissions(catalog),
    });
  };

  const startEdit = (role) => {
    if (!canManage || role?.is_super_admin) return;
    selectRole(role, true);
    setTimeout(() => nameRef.current?.focus(), 0);
  };

  const askDelete = (role) => {
    if (!canManage || !role || role.is_super_admin) return;
    setSelectedId(role.id);
    setConfirmDelete(role);
  };

  const canEditDraft = Boolean(canManage && editing && !locked);

  const toggleTab = (key) => {
    if (!canEditDraft) return;
    setDraft((cur) => {
      const has = cur.visible_tabs.includes(key);
      return {
        ...cur,
        visible_tabs: has ? cur.visible_tabs.filter((k) => k !== key) : [...cur.visible_tabs, key],
      };
    });
  };

  const togglePermission = (key) => {
    if (!canEditDraft) return;
    setDraft((cur) => ({
      ...cur,
      permissions: { ...cur.permissions, [key]: !cur.permissions[key] },
    }));
  };

  const setGroupTabs = (items, enabled) => {
    if (!canEditDraft) return;
    const keys = items.map((item) => item.key);
    setDraft((cur) => {
      const next = new Set(cur.visible_tabs);
      keys.forEach((key) => { if (enabled) next.add(key); else next.delete(key); });
      return { ...cur, visible_tabs: catalog.tabs.map((tab) => tab.key).filter((key) => next.has(key)) };
    });
  };

  const setGroupPermissions = (items, enabled) => {
    if (!canEditDraft) return;
    setDraft((cur) => {
      const permissions = { ...cur.permissions };
      items.forEach((item) => { permissions[item.key] = enabled; });
      return { ...cur, permissions };
    });
  };

  const save = async () => {
    if (!draft || !canManage || locked) return;
    const name = String(draft.name || '').trim();
    if (!name) {
      showToast('Role name is required', 'error');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name,
        visible_tabs: draft.visible_tabs,
        permissions: draft.permissions,
      };
      const res = draft.id ? await updateRole(draft.id, payload) : await createRole(payload);
      showToast(draft.id ? 'Role updated' : 'Role created', 'success');
      await load(res.data?.id);
    } catch (e) {
      toastApiFailure(e, 'Roles');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const role = confirmDelete;
    if (!role || role.is_super_admin) return;
    try {
      await deleteRole(role.id);
      showToast('Role deleted', 'success');
      setConfirmDelete(false);
      setSelectedId(null);
      await load();
    } catch (e) {
      toastApiFailure(e, 'Roles');
      setConfirmDelete(false);
    }
  };

  const groups = section === 'tabs' ? tabGroups : permissionGroups;

  return (
    <div className="roles-page">
      <div className="roles-page-header">
        <div>
          <h1>Roles</h1>
          <p>
            Choose which tabs a role can open and which actions it can perform.
            Location, asset type, and asset limits stay on each user.
          </p>
        </div>
      </div>

      <div className="roles-layout">
        <aside className="roles-list-panel">
          <div className="roles-list-head">
            <span>Roles</span>
            {canManage && (
              <button type="button" className="btn btn-primary btn-sm" onClick={startCreate}>+ Add</button>
            )}
          </div>
          <div className="roles-list">
            {roles.map((role) => (
              <div
                key={role.id}
                className={`roles-list-item${selectedId === role.id ? ' active' : ''}`}
                onClick={() => selectRole(role)}
              >
                <span className="roles-avatar">{initials(role.name)}</span>
                <span className="roles-list-copy">
                  <div className="roles-list-name">{role.name}</div>
                  <div className="roles-list-meta">{roleMeta(role)}</div>
                </span>
                {canManage && !role.is_super_admin && (
                  <span className="roles-list-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={(e) => { e.stopPropagation(); startEdit(role); }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={(e) => { e.stopPropagation(); askDelete(role); }}
                    >
                      Delete
                    </button>
                  </span>
                )}
              </div>
            ))}
            {!roles.length && <p className="roles-empty">No roles yet</p>}
          </div>
        </aside>

        <section className="roles-editor-panel">
          {!draft ? (
            <p className="roles-empty">Select a role to review its tabs and permissions.</p>
          ) : (
            <>
              <div className="roles-editor-head">
                <div className="roles-editor-title">
                  <label htmlFor="role-name">Role name</label>
                  <input
                    id="role-name"
                    ref={nameRef}
                    value={draft.name}
                    disabled={!canEditDraft}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder="Role name"
                  />
                  <div className="roles-chips">
                    <span className="roles-chip accent">{enabledTabCount} tabs visible</span>
                    <span className="roles-chip">{enabledPermissionCount} permissions on</span>
                    {draft.is_system && <span className="roles-chip">Built-in role</span>}
                  </div>
                </div>
                {canManage && (
                  <div className="roles-editor-actions">
                    {draft.id && !locked && !editing && (
                      <button type="button" className="btn btn-secondary" onClick={() => startEdit(draft)}>
                        Edit
                      </button>
                    )}
                    {draft.id && !locked && (
                      <button type="button" className="btn btn-danger" onClick={() => askDelete(draft)}>
                        Delete
                      </button>
                    )}
                    {editing && !locked && (
                      <>
                        <button type="button" className="btn btn-secondary" onClick={() => (draft.id ? selectRole(roles.find((r) => r.id === draft.id) || draft) : setDraft(null))}>
                          Cancel
                        </button>
                        <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
                          {saving ? 'Saving…' : draft.id ? 'Save role' : 'Create role'}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {locked && (
                <div className="roles-banner">
                  Super Administrator always has every permission and every tab. These cannot be turned off.
                </div>
              )}

              <div className="roles-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={section === 'tabs'}
                  className={`roles-tab${section === 'tabs' ? ' active' : ''}`}
                  onClick={() => setSection('tabs')}
                >
                  Tab visibility
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={section === 'permissions'}
                  className={`roles-tab${section === 'permissions' ? ' active' : ''}`}
                  onClick={() => setSection('permissions')}
                >
                  Permissions
                </button>
              </div>

              <div className="roles-editor-body">
                <div className="roles-group-grid">
                  {groups.map((group) => {
                    const allOn = group.items.every((item) => (
                      section === 'tabs'
                        ? locked || draft.visible_tabs.includes(item.key)
                        : locked || Boolean(draft.permissions[item.key])
                    ));
                    return (
                      <div className="roles-group-card" key={group.name}>
                        <div className="roles-group-head">
                          <strong>{group.name}</strong>
                          <button
                            type="button"
                            disabled={!canEditDraft}
                            onClick={() => (
                              section === 'tabs'
                                ? setGroupTabs(group.items, !allOn)
                                : setGroupPermissions(group.items, !allOn)
                            )}
                          >
                            {allOn ? 'Clear' : 'Select all'}
                          </button>
                        </div>
                        {group.items.map((item) => {
                          const checked = section === 'tabs'
                            ? locked || draft.visible_tabs.includes(item.key)
                            : locked || Boolean(draft.permissions[item.key]);
                          return (
                            <label className="roles-option" key={item.key}>
                              <span>{item.label}</span>
                              <span className="roles-switch">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={!canEditDraft}
                                  onChange={() => (
                                    section === 'tabs' ? toggleTab(item.key) : togglePermission(item.key)
                                  )}
                                />
                                <i />
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {confirmDelete && (
        <ConfirmModal
          title="Delete Role"
          message={`Delete "${confirmDelete?.name || ''}"?`}
          subMessage="Users must be moved to another role before this role can be deleted."
          confirmLabel="Delete"
          confirmStyle="danger"
          onConfirm={remove}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
    </div>
  );
}
