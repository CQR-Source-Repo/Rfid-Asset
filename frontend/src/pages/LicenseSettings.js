import { useCallback, useEffect, useState } from 'react';
import { KeyRound, AlertTriangle, Calendar } from 'lucide-react';
import {
  getSiteLicense,
  updateSiteLicense,
  getHandheldLicenseRequests,
  getHandheldLicenses,
  approveHandheldLicenseRequest,
  rejectHandheldLicenseRequest,
  revokeHandheldLicense,
  issueHandheldLicense,
  updateHandheldLicense,
  getReaders,
  issueReaderLicense,
  revokeReaderLicense,
} from '../api';
import { toastApiFailure } from '../apiErrorHandling';
import { useToast } from '../Toast';
import { useAuth } from '../AuthContext';
import { canPerm, isSuperAdmin } from '../access';
import './settings/ProfileTab.css';
import './LicenseSettings.css';

function LicenseDateInput({ value, onChange, min, disabled = false, wide = false, ariaLabel = 'Expiry date' }) {
  const openPicker = (event) => {
    const input = event.currentTarget.querySelector('input.license-date');
    if (!input || input.disabled || typeof input.showPicker !== 'function') return;
    try {
      input.showPicker();
    } catch (_) { /* Picker already open, or the browser blocked a second open. */ }
  };

  return (
    <label
      className={`license-date-field${wide ? ' is-wide' : ''}${disabled ? ' is-disabled' : ''}`}
      onClick={openPicker}
    >
      <Calendar className="license-date-icon" size={15} strokeWidth={2} aria-hidden />
      <input
        type="date"
        className="license-date"
        aria-label={ariaLabel}
        min={min}
        value={value}
        disabled={disabled}
        onChange={onChange}
      />
    </label>
  );
}

function fmtLimit(n) {
  return n == null ? 'Unlimited' : String(n);
}

function todayInput() {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

function formatWhen(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString();
}

function licenseStatus(device) {
  if (device?.licensed) return 'Licensed';
  if (device?.expired) return 'Expired';
  return 'Unlicensed';
}

function LicenseStatusBadge({ status }) {
  const tone = status === 'Licensed'
    ? { background: '#dcfce7', color: '#166534', border: '#86efac' }
    : status === 'Expired'
      ? { background: '#fef3c7', color: '#92400e', border: '#fcd34d' }
      : { background: '#fee2e2', color: '#991b1b', border: '#fecaca' };
  return (
    <span style={{
      display: 'inline-block',
      minWidth: 92,
      textAlign: 'center',
      fontSize: 12,
      fontWeight: 700,
      padding: '4px 10px',
      borderRadius: 999,
      background: tone.background,
      color: tone.color,
      border: `1px solid ${tone.border}`,
    }}>
      {status}
    </span>
  );
}

function matchesSearch(query, values) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return values.some((value) => String(value || '').toLowerCase().includes(q));
}

function readerRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data?.readers)) return payload.data.readers;
  if (Array.isArray(payload?.readers)) return payload.readers;
  return [];
}

export default function LicenseSettings() {
  const { showToast } = useToast();
  const { currentUser } = useAuth();
  const canIssue = isSuperAdmin(currentUser) || canPerm(currentUser, 'license_issue');
  const [usage, setUsage] = useState(null);
  const [requests, setRequests] = useState([]);
  const [handhelds, setHandhelds] = useState([]);
  const [readers, setReaders] = useState([]);
  const [handheldSearch, setHandheldSearch] = useState('');
  const [readerSearch, setReaderSearch] = useState('');
  const [expiryById, setExpiryById] = useState({});
  const [issueExpiryById, setIssueExpiryById] = useState({});
  const [editingId, setEditingId] = useState(null);
  const [editExpiry, setEditExpiry] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [form, setForm] = useState({
    asset_limit: '',
    expires_at: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [{ data }, requestRes, handheldRes, readerRes] = await Promise.all([
        getSiteLicense(),
        getHandheldLicenseRequests(),
        getHandheldLicenses(),
        getReaders(),
      ]);
      setUsage(data);
      setRequests(Array.isArray(requestRes.data) ? requestRes.data : []);
      setHandhelds(Array.isArray(handheldRes.data) ? handheldRes.data : []);
      setReaders(readerRows(readerRes.data).map((reader) => ({
        ...reader,
        licensed: Boolean(reader.licensed || reader.licenseIssuedAt || reader.license_issued_at),
      })));
      setForm({
        asset_limit: data.asset_limit ?? '',
        expires_at: data.expires_at || '',
      });
    } catch (e) {
      toastApiFailure(e, 'License');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      const payload = {
        asset_limit: form.asset_limit === '' ? null : Number(form.asset_limit),
        expires_at: form.expires_at || null,
      };
      const { data } = await updateSiteLicense(payload);
      setUsage(data);
      showToast('License saved', 'success');
    } catch (e) {
      toastApiFailure(e, 'License');
    } finally {
      setSaving(false);
    }
  };

  const approve = async (request) => {
    const expires_at = expiryById[request.id] || '';
    if (!expires_at) {
      showToast('Choose an expiry date before approving', 'error');
      return;
    }
    setBusyId(`approve-${request.id}`);
    try {
      await approveHandheldLicenseRequest(request.id, expires_at);
      showToast(`License approved for ${request.device_name}`, 'success');
      await load();
    } catch (e) {
      toastApiFailure(e, 'License');
    } finally {
      setBusyId(null);
    }
  };

  const reject = async (request) => {
    setBusyId(`reject-${request.id}`);
    try {
      await rejectHandheldLicenseRequest(request.id);
      showToast(`License request rejected for ${request.device_name}`, 'success');
      await load();
    } catch (e) {
      toastApiFailure(e, 'License');
    } finally {
      setBusyId(null);
    }
  };

  const issue = async (device) => {
    const expires_at = issueExpiryById[device.id] || '';
    if (!expires_at) {
      showToast('Choose an expiry date before issuing the license', 'error');
      return;
    }
    setBusyId(`issue-${device.id}`);
    try {
      await issueHandheldLicense(device.id, expires_at);
      showToast(`License issued for ${device.name}`, 'success');
      await load();
    } catch (e) {
      toastApiFailure(e, 'License');
    } finally {
      setBusyId(null);
    }
  };

  const saveEdit = async (device) => {
    if (!editExpiry) {
      showToast('Choose an expiry date', 'error');
      return;
    }
    setBusyId(`edit-${device.id}`);
    try {
      await updateHandheldLicense(device.id, editExpiry);
      showToast(`License updated for ${device.name}`, 'success');
      setEditingId(null);
      await load();
    } catch (e) {
      toastApiFailure(e, 'License');
    } finally {
      setBusyId(null);
    }
  };

  const revoke = async (device) => {
    setBusyId(`revoke-${device.id}`);
    try {
      await revokeHandheldLicense(device.id);
      showToast(`License revoked for ${device.name}`, 'success');
      await load();
    } catch (e) {
      toastApiFailure(e, 'License');
    } finally {
      setBusyId(null);
    }
  };

  const toggleReader = async (reader) => {
    setBusyId(`reader-${reader.id}`);
    try {
      if (reader.licensed) {
        await revokeReaderLicense(reader.id);
        showToast(`License revoked for ${reader.name}`, 'success');
      } else {
        await issueReaderLicense(reader.id);
        showToast(`License issued for ${reader.name}`, 'success');
      }
      await load();
    } catch (e) {
      toastApiFailure(e, 'License');
    } finally {
      setBusyId(null);
    }
  };

  const warnings = usage?.warnings || [];
  const assetLimitReached =
    usage?.asset_limit != null && (usage?.asset_count ?? 0) >= usage.asset_limit;
  const licenseExpired = Boolean(usage?.expired);
  const licensedCount = handhelds.filter((device) => device.licensed).length;
  const visibleHandhelds = handhelds.filter((device) => matchesSearch(handheldSearch, [
    device.name,
    device.device_uid,
    licenseStatus(device),
    device.license_expires_at,
  ]));
  const visibleReaders = readers.filter((reader) => matchesSearch(readerSearch, [
    reader.name,
    reader.readerType,
    reader.ipAddress,
    reader.licensed ? 'Licensed' : 'Unlicensed',
  ]));

  return (
    <div className="profile-settings-page">
      <header className="profile-settings-header">
        <div className="profile-settings-header-text">
          <h1>Site License</h1>
          <p>
            The asset limit counts only assets that have an RFID value. Untagged assets stay outside the limit.
            Handhelds request a license from the Android app. Approve a pending request and set its expiry date here.
          </p>
        </div>
        <div className="profile-settings-header-badge" aria-hidden>
          <KeyRound size={14} strokeWidth={2} />
          <span>License</span>
        </div>
      </header>

      {warnings.length > 0 && (
        <div style={{
          marginBottom: 16, padding: '12px 14px', borderRadius: 10,
          background: assetLimitReached ? '#fef2f2' : '#fffbeb',
          border: `1px solid ${assetLimitReached ? '#fecaca' : '#fcd34d'}`,
          color: assetLimitReached ? '#991b1b' : '#92400e',
          display: 'flex', gap: 10, alignItems: 'flex-start',
        }}>
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {warnings.map((w) => (
              <div key={w.code}>
                <strong style={{ marginRight: 6 }}>
                  {w.code === 'ASSET_LIMIT_REACHED' ? 'Tagged asset limit'
                    : w.code === 'LICENSE_EXPIRED' ? 'Expiry'
                      : w.code === 'LICENSE_NOT_CONFIGURED' ? 'Not configured'
                        : 'Notice'}:
                </strong>
                {w.message}
              </div>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <p style={{ color: '#94a3b8' }}>Loading…</p>
      ) : (
        <>
          <div style={{
            display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: 12, marginBottom: 20,
          }}>
            {[
              {
                label: 'Tagged asset usage',
                value: `${usage?.asset_count ?? 0} / ${fmtLimit(usage?.asset_limit)}`,
                hint: assetLimitReached ? 'Limit reached' : 'Counts RFID-tagged assets only',
                alert: assetLimitReached,
              },
              {
                label: 'Pending handheld requests',
                value: String(requests.length),
                hint: 'Waiting for approval',
              },
              {
                label: 'Licensed handhelds',
                value: String(licensedCount),
                hint: 'Approved and not expired',
              },
              {
                label: 'Expiry date',
                value: usage?.expires_at || 'No expiry',
                hint: licenseExpired ? 'Expired — soft warning' : 'Soft warning only',
                alert: licenseExpired,
              },
            ].map((c) => (
              <div key={c.label} style={{
                background: '#fff',
                border: `1px solid ${c.alert ? (c.label === 'Tagged asset usage' ? '#fecaca' : '#fcd34d') : '#e2e8f0'}`,
                borderRadius: 10,
                padding: '14px 16px',
              }}>
                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 4 }}>{c.label}</div>
                <div style={{
                  fontSize: 18, fontWeight: 700,
                  color: c.alert ? (c.label === 'Tagged asset usage' ? '#b91c1c' : '#b45309') : '#0f172a',
                }}>
                  {c.value}
                </div>
                {c.hint && (
                  <div style={{
                    fontSize: 11, marginTop: 4,
                    color: c.alert ? (c.label === 'Tagged asset usage' ? '#b91c1c' : '#b45309') : '#94a3b8',
                    fontWeight: c.alert ? 600 : 400,
                  }}>
                    {c.hint}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div style={{
            background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12,
            padding: 20, maxWidth: 520, marginBottom: 20,
          }}>
            <div className="add-asset-form">
              <div className="form-row">
                <label>Tagged asset limit</label>
                <div className="field-wrap">
                  <input
                    type="number"
                    min="0"
                    value={form.asset_limit}
                    onChange={(e) => setForm({ ...form, asset_limit: e.target.value })}
                    placeholder="Unlimited"
                  />
                  <span style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                    When reached, assets without an RFID value can still be added. Tagging an asset is blocked until the limit is increased.
                  </span>
                </div>
              </div>
              <div className="form-row">
                <label>Expires on</label>
                <div className="field-wrap">
                  <LicenseDateInput
                    wide
                    ariaLabel="Site license expiry"
                    value={form.expires_at}
                    onChange={(e) => setForm({ ...form, expires_at: e.target.value })}
                  />
                  <span style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                    Soft warning only after this date — does not block assets or readers. Leave empty for no expiry.
                  </span>
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
                {saving ? 'Saving…' : 'Save license'}
              </button>
              <button type="button" className="btn btn-secondary" onClick={load} disabled={saving}>
                Refresh
              </button>
            </div>
          </div>

          <section style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 20, marginBottom: 20 }}>
            <h2 style={{ margin: '0 0 6px', fontSize: 16 }}>Pending handheld requests</h2>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: '#64748b' }}>
              Android sends the registered device name and unique device id. Approve with an expiry date, or reject the request.
            </p>
            {requests.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#94a3b8' }}>No pending requests.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: '#64748b' }}>
                      <th style={{ padding: '8px 6px' }}>Device name</th>
                      <th style={{ padding: '8px 6px' }}>Device id</th>
                      <th style={{ padding: '8px 6px' }}>Requested</th>
                      <th style={{ padding: '8px 6px' }}>Expiry date</th>
                      <th style={{ padding: '8px 6px' }} />
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((request) => (
                      <tr key={request.id} style={{ borderTop: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '10px 6px', fontWeight: 600 }}>{request.device_name}</td>
                        <td style={{ padding: '10px 6px' }}>{request.device_uid}</td>
                        <td style={{ padding: '10px 6px' }}>{formatWhen(request.requested_at)}</td>
                        <td style={{ padding: '10px 6px' }}>
                          <LicenseDateInput
                            min={todayInput()}
                            value={expiryById[request.id] || ''}
                            disabled={!canIssue}
                            ariaLabel={`Expiry date for ${request.device_name}`}
                            onChange={(e) => setExpiryById({ ...expiryById, [request.id]: e.target.value })}
                          />
                        </td>
                        <td style={{ padding: '10px 6px', whiteSpace: 'nowrap' }}>
                          {canIssue && (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busyId != null}
                                onClick={() => approve(request)}
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                style={{ marginLeft: 6 }}
                                disabled={busyId != null}
                                onClick={() => reject(request)}
                              >
                                Reject
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 20, marginBottom: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <div>
                <h2 style={{ margin: '0 0 6px', fontSize: 16 }}>Handheld licenses</h2>
                <p style={{ margin: '0 0 14px', fontSize: 13, color: '#64748b' }}>
                  Handheld readers only. A handheld stays licensed until its expiry date. After that date it must request a license again.
                </p>
              </div>
              <input
                type="search"
                value={handheldSearch}
                onChange={(e) => setHandheldSearch(e.target.value)}
                placeholder="Search handhelds"
                aria-label="Search handheld licenses"
                style={{ width: 220, padding: '7px 10px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 13 }}
              />
            </div>
            {handhelds.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#94a3b8' }}>No handheld devices registered.</p>
            ) : visibleHandhelds.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#94a3b8' }}>No handhelds match this search.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: '#64748b' }}>
                      <th style={{ padding: '8px 6px' }}>Device name</th>
                      <th style={{ padding: '8px 6px' }}>Device id</th>
                      <th style={{ padding: '8px 6px', background: '#f8fafc' }}>Status</th>
                      <th style={{ padding: '8px 6px' }}>Expiry</th>
                      <th style={{ padding: '8px 6px' }} />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleHandhelds.map((device) => (
                      <tr key={device.id} style={{ borderTop: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '10px 6px', fontWeight: 600 }}>{device.name}</td>
                        <td style={{ padding: '10px 6px' }}>{device.device_uid || '—'}</td>
                        <td style={{ padding: '10px 6px', background: '#f8fafc' }}>
                          <LicenseStatusBadge status={licenseStatus(device)} />
                        </td>
                        <td style={{ padding: '10px 6px' }}>
                          {editingId === device.id ? (
                            <LicenseDateInput
                              min={todayInput()}
                              value={editExpiry}
                              ariaLabel={`Edit expiry for ${device.name}`}
                              onChange={(e) => setEditExpiry(e.target.value)}
                            />
                          ) : canIssue && !device.license_issued_at ? (
                            <LicenseDateInput
                              min={todayInput()}
                              value={issueExpiryById[device.id] || ''}
                              ariaLabel={`Issue expiry for ${device.name}`}
                              onChange={(e) => setIssueExpiryById({ ...issueExpiryById, [device.id]: e.target.value })}
                            />
                          ) : (
                            device.license_expires_at || '—'
                          )}
                        </td>
                        <td style={{ padding: '10px 6px', whiteSpace: 'nowrap' }}>
                          {canIssue && !device.license_issued_at && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busyId != null}
                              onClick={() => issue(device)}
                            >
                              Issue license
                            </button>
                          )}
                          {canIssue && device.license_issued_at && editingId !== device.id && (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                disabled={busyId != null}
                                onClick={() => {
                                  setEditingId(device.id);
                                  setEditExpiry(device.license_expires_at || '');
                                }}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                style={{ marginLeft: 6 }}
                                disabled={busyId != null}
                                onClick={() => revoke(device)}
                              >
                                Revoke
                              </button>
                            </>
                          )}
                          {canIssue && editingId === device.id && (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busyId != null}
                                onClick={() => saveEdit(device)}
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ marginLeft: 6 }}
                                disabled={busyId != null}
                                onClick={() => setEditingId(null)}
                              >
                                Cancel
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <div>
                <h2 style={{ margin: '0 0 6px', fontSize: 16 }}>Fixed reader licenses</h2>
                <p style={{ margin: '0 0 14px', fontSize: 13, color: '#64748b' }}>
                  Fixed readers are listed separately from handhelds. Issue or revoke a fixed reader license here.
                </p>
              </div>
              <input
                type="search"
                value={readerSearch}
                onChange={(e) => setReaderSearch(e.target.value)}
                placeholder="Search fixed readers"
                aria-label="Search fixed reader licenses"
                style={{ width: 220, padding: '7px 10px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 13 }}
              />
            </div>
            {readers.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#94a3b8' }}>No fixed readers registered.</p>
            ) : visibleReaders.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#94a3b8' }}>No fixed readers match this search.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: '#64748b' }}>
                      <th style={{ padding: '8px 6px' }}>Reader name</th>
                      <th style={{ padding: '8px 6px' }}>Type</th>
                      <th style={{ padding: '8px 6px' }}>IP address</th>
                      <th style={{ padding: '8px 6px', background: '#f8fafc' }}>Status</th>
                      <th style={{ padding: '8px 6px' }} />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleReaders.map((reader) => (
                      <tr key={reader.id} style={{ borderTop: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '10px 6px', fontWeight: 600 }}>{reader.name}</td>
                        <td style={{ padding: '10px 6px' }}>{reader.readerType || '—'}</td>
                        <td style={{ padding: '10px 6px' }}>{reader.ipAddress || '—'}</td>
                        <td style={{ padding: '10px 6px', background: '#f8fafc' }}>
                          <LicenseStatusBadge status={reader.licensed ? 'Licensed' : 'Unlicensed'} />
                        </td>
                        <td style={{ padding: '10px 6px' }}>
                          {canIssue && (
                            <button
                              type="button"
                              className={`btn btn-sm ${reader.licensed ? 'btn-secondary' : 'btn-primary'}`}
                              disabled={busyId != null}
                              onClick={() => toggleReader(reader)}
                            >
                              {reader.licensed ? 'Revoke' : 'Issue license'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
