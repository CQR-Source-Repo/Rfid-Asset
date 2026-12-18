import React, { useEffect, useMemo, useState } from 'react';
import api, { getAttributeList, getAttributes } from '../api';
import { toastApiFailure } from '../apiErrorHandling';
import { useToast } from '../Toast';
import { useAuth } from '../AuthContext';
import ConfirmModal from '../components/ConfirmModal';
import { formatDateTime } from '../utils/dateFormat';

const PROFILE_LABELS = {
  super_admin: 'Super Administrator',
  admin: 'Administrator',
  normal: 'Normal',
};

const PROFILE_DESC = {
  super_admin: 'All rights including user management.',
  admin: 'All rights except user management, import and reorganize.',
  normal: 'Read-only access. Cannot add, edit or delete.',
};

function parsePriv(val) {
  if (!val) return null;
  if (Array.isArray(val)) return val.length ? val : null;
  try { const p = JSON.parse(val); return p && p.length ? p : null; } catch { return null; }
}

/** null = allow all; otherwise numeric id list (coerced from API strings). */
function normalizePrivSelection(selected) {
  if (selected == null) return null;
  const arr = Array.isArray(selected) ? selected : [];
  if (!arr.length) return null;
  return arr.map((id) => Number(id));
}

function privSelectionIncludes(sel, id) {
  if (!sel) return false;
  const nid = Number(id);
  return sel.some((x) => Number(x) === nid);
}

function buildPrivilegeTree(items, parentId = null) {
  return items
    .filter((i) => (i.parent_id ?? null) == parentId)
    .map((i) => ({ ...i, children: buildPrivilegeTree(items, i.id) }));
}

/** All parent ids up to the root (for auto-selecting parents when a child is checked). */
function getAncestorIds(items, id) {
  const byId = new Map(items.map((i) => [Number(i.id), i]));
  const ancestors = [];
  let current = byId.get(Number(id));
  while (current?.parent_id != null && current.parent_id !== '') {
    const pid = Number(current.parent_id);
    if (!byId.has(pid)) break;
    ancestors.push(pid);
    current = byId.get(pid);
  }
  return ancestors;
}

function getDescendantIds(items, id) {
  const childrenByParent = {};
  for (const i of items) {
    const p = i.parent_id ?? null;
    if (!childrenByParent[p]) childrenByParent[p] = [];
    childrenByParent[p].push(Number(i.id));
  }
  const descendants = [];
  const stack = [Number(id)];
  while (stack.length) {
    const n = stack.pop();
    for (const childId of childrenByParent[n] || []) {
      descendants.push(childId);
      stack.push(childId);
    }
  }
  return descendants;
}

function addPrivSelectionWithAncestors(items, sel, id) {
  const toAdd = [Number(id), ...getAncestorIds(items, id)];
  const next = [...sel];
  toAdd.forEach((x) => {
    if (!next.some((v) => Number(v) === x)) next.push(x);
  });
  return next;
}

/**
 * Select a node and all its descendants (parent → include children).
 * Do NOT auto-add ancestors — that inflated "3 selected" into 7 when picking leaf locations.
 */
function addPrivSelectionWithTree(items, sel, id) {
  const toAdd = [Number(id), ...getDescendantIds(items, id)];
  const next = [...sel];
  toAdd.forEach((x) => {
    if (!next.some((v) => Number(v) === x)) next.push(x);
  });
  return next;
}

function removePrivSelectionSubtree(items, sel, id) {
  const remove = new Set([Number(id), ...getDescendantIds(items, id)]);
  return sel.filter((x) => !remove.has(Number(x)));
}

function allPrivItemIds(items) {
  return items.map((i) => Number(i.id));
}

/** Keep only privilege ids that still exist in the catalog (drops stale / deleted). */
function prunePrivSelectionToItems(items, selected) {
  const flat = flattenPrivilegeCatalog(items);
  const normalized = normalizePrivSelection(selected);
  if (normalized == null) return null;
  const valid = new Set(flat.map((i) => Number(i.id)));
  const next = normalized.filter((id) => valid.has(Number(id)));
  return next.length ? next : null;
}

/** Flat list of catalog rows (supports accidental tree payloads with children). */
function flattenPrivilegeCatalog(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  const walk = (list) => {
    for (const row of list) {
      if (!row || row.id == null) continue;
      out.push(row);
      if (Array.isArray(row.children) && row.children.length) walk(row.children);
    }
  };
  walk(items);
  return out;
}

function asDataList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

/** Resolve privilege ids → names only (never "#14"). */
function privilegeIdsToNamesLabel(val, items, emptyLabel) {
  if (!val || !val.length) return emptyLabel;
  const byId = new Map(
    flattenPrivilegeCatalog(items).map((i) => [Number(i.id), String(i.name || '').trim()]),
  );
  const names = val.map((id) => byId.get(Number(id))).filter(Boolean);
  if (!names.length) {
    return flattenPrivilegeCatalog(items).length ? `${val.length} selected` : 'Loading…';
  }
  if (names.length <= 2) return names.join(', ');
  return `${names.slice(0, 2).join(', ')} +${names.length - 2} more`;
}

function userMatchesSearch(user, q) {
  if (!q) return true;
  const hay = [
    user.username,
    user.email,
    PROFILE_LABELS[user.profile_type],
    user.profile_type,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

// ── Shared tree picker (locations + asset types) ─────────────────
function PrivilegeTreePicker({
  items,
  selected,
  onClose,
  onSave,
  title,
  hint,
  saveLabelSingular,
  emptyLabel,
  renderNodeExtra,
  cascadeDescendants = false,
}) {
  const [sel, setSel] = useState(() => prunePrivSelectionToItems(items, selected));
  const [expanded, setExpanded] = useState({});
  const allowAll = sel === null;
  const tree = useMemo(() => buildPrivilegeTree(items), [items]);

  useEffect(() => {
    setSel(prunePrivSelectionToItems(items, selected));
  }, [selected, items]);

  useEffect(() => {
    const exp = {};
    items.forEach((item) => {
      if (item.parent_id === null || item.parent_id === undefined) exp[item.id] = true;
    });
    setExpanded(exp);
  }, [items]);

  const selectAll = () => setSel(allPrivItemIds(items));
  const unselectAll = () => setSel(null); // null = allow all

  const addSelection = (base, nid) =>
    cascadeDescendants
      ? addPrivSelectionWithTree(items, base || [], nid)
      : addPrivSelectionWithAncestors(items, base || [], nid);

  const removeSelection = (base, nid) =>
    cascadeDescendants
      ? removePrivSelectionSubtree(items, base || [], nid)
      : (base || []).filter((x) => Number(x) !== nid);

  const toggle = (id) => {
    const nid = Number(id);
    if (allowAll) {
      setSel(addSelection([], nid));
      return;
    }
    const next = privSelectionIncludes(sel, nid)
      ? removeSelection(sel, nid)
      : addSelection(sel, nid);
    setSel(next.length ? next : null);
  };

  const toggleExpand = (id) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));

  const isChecked = (id) => !allowAll && privSelectionIncludes(sel, id);

  const renderNode = (node, depth = 0) => {
    const hasChildren = node.children && node.children.length > 0;
    const isOpen = expanded[node.id] !== false;
    const checked = isChecked(node.id);

    return (
      <div key={node.id}>
        <div
          style={{
            display: 'flex', alignItems: 'center', gap: 0,
            padding: `7px 12px 7px ${12 + depth * 20}px`,
            fontSize: 13,
            borderBottom: '1px solid #f1f5f9',
            background: checked ? '#eff6ff' : 'transparent',
            transition: 'background 0.1s',
          }}
          onMouseEnter={(e) => { if (!checked) e.currentTarget.style.background = '#f8fafc'; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = checked ? '#eff6ff' : 'transparent'; }}
        >
          <span
            onClick={(e) => { e.stopPropagation(); if (hasChildren) toggleExpand(node.id); }}
            style={{
              width: 18, flexShrink: 0, textAlign: 'center',
              color: '#94a3b8', fontSize: 10,
              cursor: hasChildren ? 'pointer' : 'default',
              userSelect: 'none',
            }}
          >
            {hasChildren ? (isOpen ? '▾' : '▸') : ''}
          </span>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, cursor: 'pointer', margin: 0 }}>
            <input
              type="checkbox"
              checked={checked}
              onChange={() => toggle(node.id)}
              style={{ accentColor: '#2563EB', flexShrink: 0 }}
            />
            <span style={{ fontWeight: depth === 0 ? 600 : 400, color: checked ? '#1d4ed8' : '#1e293b' }}>
              {node.name}
            </span>
            {renderNodeExtra?.(node, depth)}
            {hasChildren && (
              <span style={{ fontSize: 10, color: '#94a3b8', marginLeft: 'auto', flexShrink: 0 }}>
                {node.children.length} sub
              </span>
            )}
          </label>
        </div>
        {isOpen && hasChildren && node.children.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  const selectedCount = Array.isArray(sel) ? sel.length : 0;

  const commitSave = () => {
    if (allowAll) {
      onSave(null);
      return;
    }
    onSave(prunePrivSelectionToItems(items, sel));
  };

  return (
    <div className="modal-overlay" style={{ zIndex: 400 }}>
      <div className="modal" style={{ width: 440 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>{title}</h2>
          {!allowAll && (
            <span style={{ fontSize: 12, color: '#2563EB', fontWeight: 600, background: '#eff6ff', padding: '2px 8px', borderRadius: 5 }}>
              {selectedCount} selected
            </span>
          )}
        </div>
        <p style={{ fontSize: 12, color: '#64748b', marginBottom: 10 }}>{hint}</p>

        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={selectAll} disabled={!items.length}>
            Select all
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={unselectAll} disabled={!items.length}>
            Unselect all
          </button>
        </div>

        <div style={{ maxHeight: 360, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 6, marginBottom: 16 }}>
          {items.length === 0
            ? <div style={{ padding: 16, color: '#aaa', fontSize: 13, textAlign: 'center' }}>{emptyLabel}</div>
            : tree.map((node) => renderNode(node))
          }
        </div>

        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={commitSave}>
            {allowAll
              ? 'Allow All'
              : `Allow ${selectedCount} ${saveLabelSingular}${selectedCount !== 1 ? 's' : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}

function LocationTreePicker(props) {
  return (
    <PrivilegeTreePicker
      {...props}
      items={props.locations}
      title="Location Privileges"
      hint="Select a parent location to include all sub-locations automatically. You can still uncheck individual sub-locations if needed."
      saveLabelSingular="Location"
      cascadeDescendants
      emptyLabel="No locations found"
      renderNodeExtra={(node) => (
        node.location_type_name ? (
          <span style={{ fontSize: 10, background: '#e0e7ff', color: '#4338ca', padding: '1px 6px', borderRadius: 8, flexShrink: 0 }}>
            {node.location_type_name}
          </span>
        ) : null
      )}
    />
  );
}

function AssetTypeTreePicker(props) {
  return (
    <PrivilegeTreePicker
      {...props}
      items={props.assetTypes}
      title="Asset Type Privileges"
      hint="Select a parent type to include all child types automatically. You can still uncheck individual child types if needed."
      saveLabelSingular="Type"
      cascadeDescendants
      emptyLabel="No asset types found"
      renderNodeExtra={(node, depth) => (
        node.parent_name && depth === 0 ? (
          <span style={{ fontSize: 10, color: '#94a3b8', marginLeft: 2 }}>
            (sub of {node.parent_name})
          </span>
        ) : null
      )}
    />
  );
}

/** Dropdown catalog — one GET /attribute-list per session (not per asset type). */
let privilegeAttrCatalogCache = null;
let privilegeAttrCatalogInflight = null;

function loadPrivilegeAttrCatalog() {
  if (privilegeAttrCatalogCache) return Promise.resolve(privilegeAttrCatalogCache);
  if (!privilegeAttrCatalogInflight) {
    privilegeAttrCatalogInflight = getAttributeList()
      .then((r) => {
        privilegeAttrCatalogCache = (Array.isArray(r.data) ? r.data : [])
          .map((a) => ({ ...a, list_options: [] }));
        return privilegeAttrCatalogCache;
      })
      .finally(() => {
        privilegeAttrCatalogInflight = null;
      });
  }
  return privilegeAttrCatalogInflight;
}

/** List options for one attribute — at most one GET per attribute id per session. */
const privilegeListOptionsCache = new Map();
const privilegeListOptionsInflight = new Map();

async function loadListOptionsForAttribute(attributeId, assetTypes) {
  const key = Number(attributeId);
  if (privilegeListOptionsCache.has(key)) return privilegeListOptionsCache.get(key);
  if (privilegeListOptionsInflight.has(key)) return privilegeListOptionsInflight.get(key);

  const promise = (async () => {
    const types = assetTypes?.length ? assetTypes : (await api.get('/asset-types')).data;
    const batches = await Promise.all(
      types.map((t) => getAttributes(t.id).then((r) => ({ typeId: t.id, rows: Array.isArray(r.data) ? r.data : [] }))),
    );
    for (const { rows } of batches) {
      const match = rows.find((a) => Number(a.id) === key);
      if (match) {
        const opts = match.list_options || [];
        privilegeListOptionsCache.set(key, opts);
        return opts;
      }
    }
    privilegeListOptionsCache.set(key, []);
    return [];
  })().finally(() => {
    privilegeListOptionsInflight.delete(key);
  });

  privilegeListOptionsInflight.set(key, promise);
  return promise;
}

// ── Attribute-based Asset Privilege Picker ─────────────────────
// Shows all attributes from all asset types, user picks attribute + enters value
function AssetPrivilegePicker({ current, onClose, onSave, assetTypes = [] }) {
  // current: array of { attribute_id, attribute_name, value } or null
  const [allAttrs, setAllAttrs] = useState([]);
  const [entries, setEntries] = useState(current || []); // [{ attribute_id, attribute_name, value }]
  const [selAttr, setSelAttr] = useState('');
  const [selVal, setSelVal] = useState('');
  const [selVals, setSelVals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [listOptionsLoading, setListOptionsLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadPrivilegeAttrCatalog()
      .then((attrs) => {
        if (!cancelled) setAllAttrs(attrs);
      })
      .catch((e) => {
        if (!cancelled) toastApiFailure(e, 'Privileges · attributes');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, []);

  const selectedAttr = allAttrs.find((a) => String(a.id) === String(selAttr));

  useEffect(() => {
    if (!selectedAttr || selectedAttr.attr_type !== 'list') return undefined;
    if (selectedAttr.list_options?.length) return undefined;

    let cancelled = false;
    setListOptionsLoading(true);
    loadListOptionsForAttribute(selectedAttr.id, assetTypes)
      .then((opts) => {
        if (cancelled) return;
        setAllAttrs((prev) =>
          prev.map((a) => (Number(a.id) === Number(selectedAttr.id) ? { ...a, list_options: opts } : a))
        );
      })
      .catch((e) => {
        if (!cancelled) toastApiFailure(e, 'Privileges · list options');
      })
      .finally(() => {
        if (!cancelled) setListOptionsLoading(false);
      });
    return () => { cancelled = true; };
  }, [selAttr, selectedAttr?.id, selectedAttr?.attr_type, assetTypes]);

  const isListAttr = selectedAttr?.attr_type === 'list';
  const hasEntry = (attrId, value) => entries.some(
    (e) => String(e.attribute_id) === String(attrId)
      && String(e.value).trim().toLowerCase() === String(value).trim().toLowerCase()
  );

  const toggleListValue = (value) => {
    setSelVals((prev) => (prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value]));
  };

  const addEntry = () => {
    if (!selectedAttr) return;
    const values = (isListAttr ? selVals : [selVal]).map((v) => String(v).trim()).filter(Boolean);
    const sameAttr = (e) => String(e.attribute_id) === String(selectedAttr.id);
    if (!values.length) {
      // Value is optional: add the attribute alone (any value); it replaces earlier values of that attribute.
      setEntries([
        ...entries.filter((e) => !sameAttr(e)),
        { attribute_id: selectedAttr.id, attribute_name: selectedAttr.name, value: '' },
      ]);
    } else {
      const fresh = values
        .filter((v) => !hasEntry(selectedAttr.id, v))
        .map((v) => ({ attribute_id: selectedAttr.id, attribute_name: selectedAttr.name, value: v }));
      // Adding specific values replaces an attribute-only (any value) entry.
      if (fresh.length) {
        setEntries([...entries.filter((e) => !(sameAttr(e) && !String(e.value).trim())), ...fresh]);
      }
    }
    setSelAttr('');
    setSelVal('');
    setSelVals([]);
  };

  const removeEntry = (entry) => setEntries(entries.filter((e) => e !== entry));
  const removeAttribute = (attrId) => setEntries(entries.filter((e) => String(e.attribute_id) !== String(attrId)));

  const groupedEntries = useMemo(() => {
    const groups = [];
    for (const e of entries) {
      let g = groups.find((x) => String(x.attribute_id) === String(e.attribute_id));
      if (!g) {
        g = { attribute_id: e.attribute_id, attribute_name: e.attribute_name, items: [] };
        groups.push(g);
      }
      g.items.push(e);
    }
    return groups;
  }, [entries]);

  return (
    <div className="modal-overlay" style={{ zIndex: 400 }}>
      <div className="modal asset-priv-modal">
        <h2 style={{ fontSize: 15, marginBottom: 4 }}>Attribute based Asset Privilege</h2>
        <p style={{ fontSize: 12, color: '#888', marginBottom: 16 }}>
          Select an attribute and, optionally, its value(s). Without a value the attribute is added for any value.
          List attributes accept multiple values — an asset matches if it has any of them.
          Assets must match every attribute that has a value.
        </p>

        <div className="asset-priv-add-row">
          <select
            value={selAttr}
            onChange={e => { setSelAttr(e.target.value); setSelVal(''); setSelVals([]); }}
            aria-label="Select attribute"
          >
            <option value="">- Select attribute -</option>
            {allAttrs.map(a => (
              <option key={a.id} value={a.id}>
                {a.name}{a.attr_type ? ` (${a.attr_type})` : ''}
              </option>
            ))}
          </select>

          {selectedAttr && (
            isListAttr ? (
              <div className="asset-priv-list-values" role="group" aria-label="Attribute values">
                {listOptionsLoading && <div className="asset-priv-list-empty">Loading values…</div>}
                {!listOptionsLoading && !(selectedAttr.list_options || []).length && (
                  <div className="asset-priv-list-empty">No values configured</div>
                )}
                {!listOptionsLoading && (selectedAttr.list_options || []).map((o) => {
                  const already = hasEntry(selectedAttr.id, o.option_value);
                  return (
                    <label key={o.id} className={already ? 'is-added' : undefined}>
                      <input
                        type="checkbox"
                        checked={already || selVals.includes(o.option_value)}
                        disabled={already}
                        onChange={() => toggleListValue(o.option_value)}
                      />
                      <span>{o.option_value}</span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <input
                value={selVal}
                onChange={e => setSelVal(e.target.value)}
                placeholder="Value (optional)"
                type={selectedAttr.attr_type === 'double' ? 'number' : selectedAttr.attr_type === 'date' ? 'date' : 'text'}
                aria-label="Attribute value"
              />
            )
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm asset-priv-add-btn"
            onClick={addEntry}
            disabled={!selAttr}
          >
            {isListAttr && selVals.length > 1 ? `Add ${selVals.length} Values` : 'Add Attribute'}
          </button>
        </div>

        {loading && <div style={{ color: '#aaa', fontSize: 13, marginBottom: 12 }}>Loading attributes...</div>}

        {/* Added entries */}
        {entries.length > 0 && (
          <div style={{ border: '1px solid #e2e8f0', borderRadius: 6, marginBottom: 16, overflow: 'hidden' }}>
            <table style={{ width: '100%', fontSize: 13 }}>
              <thead>
                <tr style={{ background: '#f7f8fc' }}>
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Attribute</th>
                  <th style={{ padding: '8px 12px', textAlign: 'left' }}>Value</th>
                  <th style={{ width: 40 }} />
                </tr>
              </thead>
              <tbody>
                {groupedEntries.map((g) => (
                  <tr key={g.attribute_id} style={{ borderTop: '1px solid #f0f2f5' }}>
                    <td style={{ padding: '7px 12px', verticalAlign: 'top' }}>{g.attribute_name}</td>
                    <td style={{ padding: '7px 12px' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {g.items.map((e) => (
                          <span key={e.value || '__any__'} className="asset-priv-chip">
                            {e.value || 'Any value'}
                            {g.items.length > 1 && (
                              <button type="button" onClick={() => removeEntry(e)} aria-label={`Remove ${e.value}`}>×</button>
                            )}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td style={{ padding: '7px 12px', textAlign: 'center', verticalAlign: 'top' }}>
                      <button type="button" onClick={() => removeAttribute(g.attribute_id)} aria-label={`Remove ${g.attribute_name}`} style={{ background: 'none', border: 'none', color: '#e53e3e', cursor: 'pointer', fontSize: 16 }}>×</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={() => onSave(entries.length ? entries : null)}>OK</button>
        </div>
      </div>
    </div>
  );
}

// ── User Form ──────────────────────────────────────────────────
function UserForm({ user, locations, assetTypes, onClose, onSaved }) {
  const { showToast } = useToast();
  const { currentUser, applySessionUpdate } = useAuth();
  const isEdit = !!user;
  const initialProfileType = user?.profile_type || 'admin';
  const initialReadOnly = initialProfileType === 'normal';
  /** New users default to Administrator with modify/delete enabled on all privilege scopes. */
  const defaultPrivilegeActions = !user && !initialReadOnly;
  const [form, setForm] = useState({
    username: user?.username || '',
    email: user?.email || '',
    profile_type: initialProfileType,
    password: '',
    confirm_password: '',
    location_privileges: parsePriv(user?.location_privileges),
    location_can_modify: defaultPrivilegeActions || (!initialReadOnly && user?.location_can_modify !== 0),
    location_can_delete: defaultPrivilegeActions || (!initialReadOnly && user?.location_can_delete !== 0),
    asset_type_privileges: parsePriv(user?.asset_type_privileges),
    asset_type_can_modify: defaultPrivilegeActions || (!initialReadOnly && user?.asset_type_can_modify !== 0),
    asset_type_can_delete: defaultPrivilegeActions || (!initialReadOnly && user?.asset_type_can_delete !== 0),
    asset_privileges: user?.asset_privileges ? (typeof user.asset_privileges === 'string' ? JSON.parse(user.asset_privileges) : user.asset_privileges) : null,
    asset_can_modify: defaultPrivilegeActions || (!initialReadOnly && user?.asset_can_modify !== 0),
    asset_can_delete: defaultPrivilegeActions || (!initialReadOnly && user?.asset_can_delete !== 0),
  });
  const [errors, setErrors] = useState({});
  const [showLocPicker, setShowLocPicker] = useState(false);
  const [showAssetTypePicker, setShowAssetTypePicker] = useState(false);
  const [assetPrivPicker, setAssetPrivPicker] = useState(false);

  const isReadOnlyProfile = form.profile_type === 'normal';

  const fullPrivilegeActions = {
    location_can_modify: true,
    location_can_delete: true,
    asset_type_can_modify: true,
    asset_type_can_delete: true,
    asset_can_modify: true,
    asset_can_delete: true,
  };

  const handleProfileTypeChange = (profileType) => {
    if (profileType === 'normal') {
      setForm((f) => ({
        ...f,
        profile_type: profileType,
        location_can_modify: false,
        location_can_delete: false,
        asset_type_can_modify: false,
        asset_type_can_delete: false,
        asset_can_modify: false,
        asset_can_delete: false,
      }));
      return;
    }
    setForm((f) => ({
      ...f,
      profile_type: profileType,
      ...(f.profile_type === 'normal' ? fullPrivilegeActions : {}),
    }));
  };

  const PrivilegeModifyDelete = ({ modifyKey, deleteKey }) => {
    if (isReadOnlyProfile) return null;
    return (
      <>
        <label className="user-priv-action-label">
          <input
            type="checkbox"
            checked={form[modifyKey]}
            onChange={(e) => setForm({ ...form, [modifyKey]: e.target.checked })}
          />
          Modify
        </label>
        <label className="user-priv-action-label">
          <input
            type="checkbox"
            checked={form[deleteKey]}
            onChange={(e) => setForm({ ...form, [deleteKey]: e.target.checked })}
          />
          Delete
        </label>
      </>
    );
  };

  const isEditingSelf = isEdit && Number(user?.id) === Number(currentUser?.id);

  const validate = () => {
    const e = {};
    if (!form.username.trim()) e.username = 'Required';
    const emailTrim = form.email.trim();
    if (!emailTrim) e.email = 'Required';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim)) {
      e.email = 'Enter a valid email address';
    }
    if (!isEdit && !form.password) e.password = 'Required';
    if (form.password) {
      if (form.password.length < 8) e.password = 'At least 8 characters';
      else if (!/[A-Za-z]/.test(form.password) || !/[0-9]/.test(form.password)) {
        e.password = 'Must include letters and numbers';
      }
    }
    if (form.password && form.password !== form.confirm_password) e.confirm_password = 'Passwords do not match';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const save = async () => {
    if (!validate()) return;
    const payload = { ...form, email: form.email.trim() };
    delete payload.confirm_password;
    if (!payload.password) delete payload.password;
    if (payload.profile_type === 'normal') {
      payload.location_can_modify = false;
      payload.location_can_delete = false;
      payload.asset_type_can_modify = false;
      payload.asset_type_can_delete = false;
      payload.asset_can_modify = false;
      payload.asset_can_delete = false;
    }
    try {
      if (isEdit) {
        const res = await api.put(`/users/${user.id}`, payload);
        const data = res.data || {};
        // Self role/privilege change: refresh session so tabs/API auth match the new profile.
        if (
          data.mustRefreshSession
          && data.user
          && data.accessToken
          && data.refreshToken
          && Number(user.id) === Number(currentUser?.id)
        ) {
          applySessionUpdate(data.user, data.accessToken, data.refreshToken);
          showToast(
            data.roleChanged
              ? 'Role updated. Your access has been refreshed.'
              : 'User updated successfully',
            'success'
          );
        } else if (data.user && Number(user.id) === Number(currentUser?.id)) {
          applySessionUpdate(data.user);
          showToast('User updated successfully', 'success');
        } else {
          showToast('User updated successfully', 'success');
        }
      } else {
        await api.post('/users', payload);
        showToast('User created successfully', 'success');
      }
      onSaved();
      onClose();
    } catch (e) {
      toastApiFailure(e, 'Users');
      setErrors({ submit: e.response?.data?.message || e.message || 'Save failed' });
    }
  };

  const privLabel = (val, allLabel) => {
    if (!val) return allLabel;
    const arr = Array.isArray(val) ? val : [];
    if (!arr.length) return allLabel;
    return `${arr.length} selected`;
  };

  const locPrivLabel = (val) =>
    privilegeIdsToNamesLabel(val, locations, '— Any Location —');

  const assetPrivLabel = (val) => {
    if (!val || !val.length) return '-Any Asset-';
    const groups = new Map();
    val.forEach((e) => {
      const key = String(e.attribute_id ?? e.attribute_name);
      if (!groups.has(key)) groups.set(key, { name: e.attribute_name, values: [] });
      groups.get(key).values.push(e.value);
    });
    return [...groups.values()].map((g) => {
      const vals = g.values.filter((v) => String(v ?? '').trim());
      return vals.length ? `${g.name}=${vals.join(' / ')}` : `${g.name} (any value)`;
    }).join(', ');
  };

  const assetTypePrivLabel = (val) =>
    privilegeIdsToNamesLabel(val, assetTypes, '— Any Asset Type —');

  // Drop deleted / out-of-scope privilege ids so the edit field shows real names + correct counts
  useEffect(() => {
    if (!locations?.length && !assetTypes?.length) return;
    setForm((prev) => {
      const nextLoc = locations?.length
        ? prunePrivSelectionToItems(locations, prev.location_privileges)
        : prev.location_privileges;
      const nextTypes = assetTypes?.length
        ? prunePrivSelectionToItems(assetTypes, prev.asset_type_privileges)
        : prev.asset_type_privileges;
      const locSame =
        JSON.stringify(nextLoc) === JSON.stringify(prev.location_privileges);
      const typeSame =
        JSON.stringify(nextTypes) === JSON.stringify(prev.asset_type_privileges);
      if (locSame && typeSame) return prev;
      return {
        ...prev,
        location_privileges: nextLoc,
        asset_type_privileges: nextTypes,
      };
    });
  }, [locations, assetTypes]);

  return (
    <div className="modal-overlay" style={{ zIndex: 200 }}>
      <div className="modal add-asset-modal" style={{ width: 600, maxHeight: '90vh', overflowY: 'auto' }}>
        <h2>{isEdit ? 'Edit User' : 'Add User'}</h2>
        {errors.submit && <div style={{ color: '#e53e3e', fontSize: 13, marginBottom: 12 }}>{errors.submit}</div>}

        <form className="add-asset-form" autoComplete="off" onSubmit={(e) => e.preventDefault()}>
          {/* Username */}
          <div className="form-row">
            <label>User Name <span className="required">*</span></label>
            <div className="field-wrap">
              <input
                name="rfid-user-username"
                autoComplete="off"
                value={form.username}
                onChange={e => setForm({ ...form, username: e.target.value })}
                placeholder="Enter username"
              />
              {errors.username && <span className="field-error">{errors.username}</span>}
            </div>
          </div>

          {/* Email */}
          <div className="form-row">
            <label>Email <span className="required">*</span></label>
            <div className="field-wrap">
              <input
                type="email"
                inputMode="email"
                name="rfid-user-email"
                autoComplete="off"
                value={form.email}
                onChange={e => setForm({ ...form, email: e.target.value })}
                placeholder="Enter email"
              />
              {errors.email && <span className="field-error">{errors.email}</span>}
            </div>
          </div>

          {/* Profile Type */}
          <div className="form-row">
            <label>Profile Type <span className="required">*</span></label>
            <div className="field-wrap">
              <select
                value={form.profile_type}
                onChange={e => handleProfileTypeChange(e.target.value)}
                disabled={isEditingSelf}
              >
                <option value="super_admin">Super Administrator</option>
                <option value="admin">Administrator</option>
                <option value="normal">Normal</option>
              </select>
              <span style={{ fontSize: 12, color: '#888', marginTop: 4 }}>
                {isEditingSelf
                  ? 'You cannot change your own profile type'
                  : PROFILE_DESC[form.profile_type]}
              </span>
            </div>
          </div>

          {/* Password */}
          <div className="form-row">
            <label>Password{!isEdit && <span className="required"> *</span>}</label>
            <div className="field-wrap">
              <input
                type="password"
                name="rfid-user-password"
                autoComplete="new-password"
                value={form.password}
                onChange={e => setForm({ ...form, password: e.target.value })}
                placeholder={isEdit ? 'Leave blank to keep current' : 'Enter password'}
              />
              {errors.password && <span className="field-error">{errors.password}</span>}
            </div>
          </div>
          <div className="form-row">
            <label>Confirm Password</label>
            <div className="field-wrap">
              <input
                type="password"
                name="rfid-user-password-confirm"
                autoComplete="new-password"
                value={form.confirm_password}
                onChange={e => setForm({ ...form, confirm_password: e.target.value })}
                placeholder="Retype password"
              />
              {errors.confirm_password && <span className="field-error">{errors.confirm_password}</span>}
            </div>
          </div>

          {/* Privileges header */}
          <div className="form-row" style={{ marginTop: 8 }}>
            <label style={{ fontWeight: 700, color: '#333', fontSize: 14 }}>Privileges</label>
            <div className="field-wrap" />
          </div>

          {/* Location Privileges — tree picker */}
          <div className="form-row">
            <label>Location Privileges</label>
            <div className="field-wrap">
              <div className="user-priv-field-row">
                <input
                  readOnly
                  value={locPrivLabel(form.location_privileges)}
                  className="user-priv-picker-input"
                  onClick={() => setShowLocPicker(true)}
                />
                <PrivilegeModifyDelete modifyKey="location_can_modify" deleteKey="location_can_delete" />
              </div>
              {form.location_privileges && form.location_privileges.length > 0 && (
                <div style={{ marginTop: 6, fontSize: 11.5, color: '#2563EB', background: '#eff6ff', padding: '4px 8px', borderRadius: 5 }}>
                  ✓ Restricted to {form.location_privileges.length} location{form.location_privileges.length > 1 ? 's' : ''} — sub-locations are automatically included
                </div>
              )}
            </div>
          </div>

          {/* Asset Type Privileges — tree picker */}
          <div className="form-row">
            <label>Asset Type Privileges</label>
            <div className="field-wrap">
              <div className="user-priv-field-row">
                <input
                  readOnly
                  value={assetTypePrivLabel(form.asset_type_privileges)}
                  className="user-priv-picker-input"
                  onClick={() => setShowAssetTypePicker(true)}
                />
                <PrivilegeModifyDelete modifyKey="asset_type_can_modify" deleteKey="asset_type_can_delete" />
              </div>
              {form.asset_type_privileges && form.asset_type_privileges.length > 0 && (
                <div style={{ marginTop: 6, fontSize: 11.5, color: '#2563EB', background: '#eff6ff', padding: '4px 8px', borderRadius: 5 }}>
                  ✓ Restricted to {form.asset_type_privileges.length} asset type{form.asset_type_privileges.length > 1 ? 's' : ''}
                </div>
              )}
            </div>
          </div>

          {/* Asset Privileges — attribute-based */}
          <div className="form-row">
            <label>Asset Privileges</label>
            <div className="field-wrap">
              <div className="user-priv-field-row">
                <input
                  readOnly
                  value={assetPrivLabel(form.asset_privileges)}
                  className="user-priv-picker-input"
                />
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAssetPrivPicker(true)}>...</button>
                <PrivilegeModifyDelete modifyKey="asset_can_modify" deleteKey="asset_can_delete" />
              </div>
            </div>
          </div>
        </form>

        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save}>{isEdit ? 'Save' : 'Add User'}</button>
        </div>
      </div>

      {/* Location tree picker */}
      {showLocPicker && (
        <LocationTreePicker
          locations={locations}
          selected={form.location_privileges}
          onClose={() => setShowLocPicker(false)}
          onSave={val => { setForm({ ...form, location_privileges: val }); setShowLocPicker(false); }}
        />
      )}

      {/* Asset Type tree picker */}
      {showAssetTypePicker && (
        <AssetTypeTreePicker
          assetTypes={assetTypes}
          selected={form.asset_type_privileges}
          onClose={() => setShowAssetTypePicker(false)}
          onSave={val => { setForm({ ...form, asset_type_privileges: val }); setShowAssetTypePicker(false); }}
        />
      )}

      {/* Attribute-based asset privilege picker */}
      {assetPrivPicker && (
        <AssetPrivilegePicker
          assetTypes={assetTypes}
          current={form.asset_privileges}
          onClose={() => setAssetPrivPicker(false)}
          onSave={val => { setForm({ ...form, asset_privileges: val }); setAssetPrivPicker(false); }}
        />
      )}
    </div>
  );
}

function UserPageEmpty({ icon, title, hint }) {
  return (
    <div className="empty-state" role="status">
      <div className="empty-state-icon" aria-hidden>{icon}</div>
      <p className="empty-state-title">{title}</p>
      <p className="empty-state-hint">{hint}</p>
    </div>
  );
}

// ── User Detail Panel ──────────────────────────────────────────
/** Privilege labels: show names only — never raw IDs for missing/deleted rows. */
function formatPrivilegeNames(val, allLabel, items) {
  if (!val) return allLabel;
  let arr = val;
  if (typeof arr === 'string') {
    try { arr = JSON.parse(arr); } catch { return allLabel; }
  }
  if (!arr || !arr.length) return allLabel;
  if (items) {
    const names = arr
      .map((id) => items.find((i) => Number(i.id) === Number(id))?.name)
      .filter(Boolean);
    return names.length ? names.join(', ') : '—';
  }
  return arr
    .map((e) => (e.value ? `${e.attribute_name}=${e.value}` : `${e.attribute_name} (any value)`))
    .join(', ');
}

function UserDetail({ user, locations, assetTypes, onEdit, onDelete, isSelf }) {
  const privLabel = (val, allLabel, items) => formatPrivilegeNames(val, allLabel, items);

  return (
    <div className="location-types-main">
      <div className="location-types-main-body">
        <div style={{ fontWeight: 700, fontSize: 15, textAlign: 'center', marginBottom: 24, borderBottom: '1px solid #f0f2f5', paddingBottom: 12 }}>
          Details of User
        </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {[
          { label: 'User Name', value: user.username },
          { label: 'Email', value: user.email || '—' },
          { label: 'User Type', value: PROFILE_LABELS[user.profile_type] },
          { label: 'Last Logged', value: formatDateTime(user.last_logged_at) },
          { label: 'Location Privileges', value: privLabel(user.location_privileges, 'Any Location', locations) },
          { label: 'Asset Type Privileges', value: privLabel(user.asset_type_privileges, 'Any Asset Type', assetTypes) },
          { label: 'Asset Privileges', value: privLabel(user.asset_privileges, 'Any Asset', null) },
        ].map(({ label, value }) => (
          <div key={label} style={{ display: 'flex', fontSize: 14 }}>
            <span style={{ minWidth: 200, fontWeight: 500, color: '#555' }}>{label}</span>
            <span>: {value}</span>
          </div>
        ))}
      </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 32 }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onEdit}>Edit</button>
          {!isSelf && (
            <button type="button" className="btn btn-danger btn-sm" onClick={onDelete}>Delete</button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Main Users Page ────────────────────────────────────────────
export default function Users() {
  const [users, setUsers]         = useState([]);
  const [locations, setLocations] = useState([]);
  const [assetTypes, setAssetTypes] = useState([]);
  const [selected, setSelected]   = useState(null);
  const [showForm, setShowForm]   = useState(false);
  const [editUser, setEditUser]   = useState(null);
  const [myProfile, setMyProfile] = useState(null);
  const [userSearch, setUserSearch] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);

  const { currentUser } = useAuth();
  const isSuperAdmin = currentUser?.profile_type === 'super_admin';

  const userSearchQuery = userSearch.trim().toLowerCase();
  const filteredUsers = useMemo(
    () => users.filter((u) => userMatchesSearch(u, userSearchQuery)),
    [users, userSearchQuery],
  );

  useEffect(() => {
    if (isSuperAdmin) {
      Promise.all([
        api.get('/users'),
        api.get('/locations', { params: { catalog: 1 } }),
        api.get('/asset-types', { params: { catalog: 1 } }),
      ]).then(([u, l, at]) => {
        setUsers(asDataList(u.data));
        setMyProfile(null);
        setLocations(asDataList(l.data));
        setAssetTypes(asDataList(at.data));
      }).catch((e) => toastApiFailure(e, 'Users'));
    } else {
      Promise.all([
        api.get('/users'),
        api.get('/locations', { params: { catalog: 1 } }),
        api.get('/asset-types', { params: { catalog: 1 } }),
      ]).then(([u, l, at]) => {
        const list = asDataList(u.data);
        const me = list.find(x => x.id === currentUser?.id) || null;
        setMyProfile(me);
        setUsers([]);
        setSelected(null);
        setLocations(asDataList(l.data));
        setAssetTypes(asDataList(at.data));
      }).catch((e) => toastApiFailure(e, 'Users'));
    }
  }, [isSuperAdmin, currentUser?.id]);

  const reload = async () => {
    try {
      const [u, l, at] = await Promise.all([
        api.get('/users'),
        api.get('/locations', { params: { catalog: 1 } }),
        api.get('/asset-types', { params: { catalog: 1 } }),
      ]);
      setUsers(asDataList(u.data));
      setLocations(asDataList(l.data));
      setAssetTypes(asDataList(at.data));
      if (selected) {
        const updated = u.data.find(x => x.id === selected.id);
        setSelected(updated || null);
      }
    } catch (e) {
      toastApiFailure(e, 'Users');
    }
  };

  const handleDelete = () => {
    if (!selected || !isSuperAdmin) return;
    if (Number(selected.id) === Number(currentUser?.id)) {
      toastApiFailure({ response: { data: { message: 'You cannot delete your own account' } } }, 'Delete user');
      return;
    }
    const user = selected;
    setConfirmDialog({
      title: 'Delete User',
      message: `Are you sure you want to delete "${user.username}"?`,
      subMessage: 'This action cannot be undone. The user will lose access to the system immediately.',
      confirmLabel: 'Delete',
      confirmStyle: 'danger',
      onConfirm: async () => {
        try {
          await api.delete(`/users/${user.id}`);
          setSelected(null);
          reload();
        } catch (e) {
          toastApiFailure(e, 'Delete user');
        }
      },
    });
  };

  // ── Non-super-admin: show ONLY their own profile, read-only ──
  if (!isSuperAdmin) {
    const privLabel = (val, allLabel, items) => formatPrivilegeNames(val, allLabel, items);

    return (
      <div>
        <div className="page-header"><h1>My Profile</h1></div>
        {myProfile ? (
          <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 2px 8px rgba(0,0,0,0.06)', padding: 32, maxWidth: 600, border: '1px solid #e8edf2' }}>
            <div style={{ fontWeight: 700, fontSize: 16, textAlign: 'center', marginBottom: 24, borderBottom: '1px solid #f0f4f8', paddingBottom: 12 }}>
              My Account Details
            </div>
            {[
              { label: 'User Name',              value: myProfile.username },
              { label: 'Email',                  value: myProfile.email || '—' },
              { label: 'Profile Type',           value: PROFILE_LABELS[myProfile.profile_type] },
              { label: 'Last Logged',            value: formatDateTime(myProfile.last_logged_at) },
              { label: 'Location Privileges',    value: privLabel(myProfile.location_privileges, 'Any Location', locations) },
              { label: 'Asset Type Privileges',  value: privLabel(myProfile.asset_type_privileges, 'Any Asset Type', assetTypes) },
              { label: 'Asset Privileges',       value: privLabel(myProfile.asset_privileges, 'Any Asset', null) },
              { label: 'Can Modify Locations',   value: myProfile.location_can_modify  ? '✅ Yes' : '❌ No' },
              { label: 'Can Delete Locations',   value: myProfile.location_can_delete  ? '✅ Yes' : '❌ No' },
              { label: 'Can Modify Asset Types', value: myProfile.asset_type_can_modify ? '✅ Yes' : '❌ No' },
              { label: 'Can Delete Asset Types', value: myProfile.asset_type_can_delete ? '✅ Yes' : '❌ No' },
              { label: 'Can Modify Assets',      value: myProfile.asset_can_modify     ? '✅ Yes' : '❌ No' },
              { label: 'Can Delete Assets',      value: myProfile.asset_can_delete     ? '✅ Yes' : '❌ No' },
            ].map(({ label, value }) => (
              <div key={label} style={{ display: 'flex', fontSize: 14, padding: '8px 0', borderBottom: '1px solid #f8fafc' }}>
                <span style={{ minWidth: 220, fontWeight: 500, color: '#6b7280' }}>{label}</span>
                <span style={{ color: '#1a202c' }}>: {value}</span>
              </div>
            ))}
            <div style={{ marginTop: 16, padding: '12px 16px', background: '#fef3c7', borderRadius: 8, fontSize: 13, color: '#92400e' }}>
              ⚠️ User management is restricted to Super Administrators only. Contact your administrator to make changes.
            </div>
          </div>
        ) : (
          <div style={{ color: '#aaa', padding: 32 }}>Loading...</div>
        )}
      </div>
    );
  }

  // ── Super Admin: full user management ───────────────────────
  return (
    <div>
      <div className="page-header"><h1>Manage Users</h1></div>
      <div className="locations-layout">
        <div className="location-tree-panel">
          <div className="panel-header">
            <span>Users</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => { setEditUser(null); setShowForm(true); }}>+ Add</button>
          </div>
          <div style={{ padding: '8px 10px', borderBottom: '1px solid #e2e8f0', background: '#fafbfc' }}>
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: 8, top: '50%', transform: 'translateY(-50%)', color: '#9ca3af', pointerEvents: 'none', display: 'flex' }}>
                <svg width="13" height="13" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
                  <path fillRule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z" clipRule="evenodd" />
                </svg>
              </span>
              <input
                type="search"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search users…"
                aria-label="Search users"
                style={{ width: '100%', boxSizing: 'border-box', padding: '6px 8px 6px 28px', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 12 }}
              />
            </div>
            {userSearchQuery && (
              <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 6, width: '100%' }} onClick={() => setUserSearch('')}>
                Clear search
              </button>
            )}
          </div>
          <div className="tree-container">
            {users.length > 0 && filteredUsers.length === 0 && userSearchQuery && (
              <p style={{ color: '#aaa', padding: 12, fontSize: 13, margin: 0 }}>No users match your search.</p>
            )}
            {filteredUsers.map((u) => (
              <div key={u.id} onClick={() => setSelected(u)}
                style={{ padding: '9px 14px', cursor: 'pointer', fontSize: 14, background: selected?.id === u.id ? '#dbeafe' : 'inherit', color: selected?.id === u.id ? '#1d4ed8' : '#374151', fontWeight: selected?.id === u.id ? 600 : 400, borderBottom: '1px solid #f8fafc' }}>
                {u.username}
                <div style={{ fontSize: 11, color: '#9ca3af', fontWeight: 400 }}>{PROFILE_LABELS[u.profile_type]}</div>
              </div>
            ))}
            {users.length === 0 && <p style={{ color: '#aaa', padding: 12, fontSize: 13, margin: 0 }}>No users yet</p>}
          </div>
        </div>

        <div className="location-detail-panel">
          {selected ? (
            <UserDetail
              user={selected}
              locations={locations}
              assetTypes={assetTypes}
              onEdit={() => { setEditUser(selected); setShowForm(true); }}
              onDelete={handleDelete}
              isSelf={Number(selected.id) === Number(currentUser?.id)}
            />
          ) : (
            <UserPageEmpty
              title="Select a user from the list to view details"
              hint="Choose a user on the left to see profile, privileges, and actions."
              icon={(
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
              )}
            />
          )}
        </div>
      </div>

      {showForm && (
        <UserForm user={editUser} locations={locations} assetTypes={assetTypes}
          onClose={() => setShowForm(false)}
          onSaved={() => { reload(); setShowForm(false); }} />
      )}

      {confirmDialog && (
        <ConfirmModal
          title={confirmDialog.title}
          message={confirmDialog.message}
          subMessage={confirmDialog.subMessage}
          confirmLabel={confirmDialog.confirmLabel}
          confirmStyle={confirmDialog.confirmStyle}
          onConfirm={() => { confirmDialog.onConfirm(); setConfirmDialog(null); }}
          onCancel={() => setConfirmDialog(null)}
        />
      )}
    </div>
  );
}
