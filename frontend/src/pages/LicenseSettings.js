import { useCallback, useEffect, useState } from 'react';
import { KeyRound, AlertTriangle } from 'lucide-react';
import { getSiteLicense, updateSiteLicense } from '../api';
import { toastApiFailure } from '../apiErrorHandling';
import { useToast } from '../Toast';
import './settings/ProfileTab.css';

function fmtLimit(n) {
  return n == null ? 'Unlimited' : String(n);
}

export default function LicenseSettings() {
  const { showToast } = useToast();
  const [usage, setUsage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    asset_limit: '',
    max_handheld: '',
    max_fixed: '',
    expires_at: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await getSiteLicense();
      setUsage(data);
      setForm({
        asset_limit: data.asset_limit ?? '',
        max_handheld: data.max_handheld ?? '',
        max_fixed: data.max_fixed ?? '',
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
        max_handheld: form.max_handheld === '' ? null : Number(form.max_handheld),
        max_fixed: form.max_fixed === '' ? null : Number(form.max_fixed),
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

  const warnings = usage?.warnings || [];

  const assetLimitReached =
    usage?.asset_limit != null && (usage?.asset_count ?? 0) >= usage.asset_limit;
  const licenseExpired = Boolean(usage?.expired);

  return (
    <div className="profile-settings-page">
      <header className="profile-settings-header">
        <div className="profile-settings-header-text">
          <h1>Site License</h1>
          <p>
            Asset limit blocks new assets when full. Reader slots control Issue license.
            Expiry date is a soft warning only — it does not lock the system.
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
                  {w.code === 'ASSET_LIMIT_REACHED' ? 'Asset limit'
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
                label: 'Asset usage',
                value: `${usage?.asset_count ?? 0} / ${fmtLimit(usage?.asset_limit)}`,
                hint: assetLimitReached ? 'Limit reached' : 'Blocks add when full',
                alert: assetLimitReached,
              },
              {
                label: 'Handheld slots',
                value: `${usage?.handheld_licensed ?? 0} / ${fmtLimit(usage?.max_handheld)}`,
                hint: 'Issued devices',
              },
              {
                label: 'Fixed reader slots',
                value: `${usage?.fixed_licensed ?? 0} / ${fmtLimit(usage?.max_fixed)}`,
                hint: 'Issued readers',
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
                border: `1px solid ${c.alert ? (c.label === 'Asset usage' ? '#fecaca' : '#fcd34d') : '#e2e8f0'}`,
                borderRadius: 10,
                padding: '14px 16px',
              }}>
                <div style={{ fontSize: 12, color: '#64748b', marginBottom: 4 }}>{c.label}</div>
                <div style={{
                  fontSize: 18, fontWeight: 700,
                  color: c.alert ? (c.label === 'Asset usage' ? '#b91c1c' : '#b45309') : '#0f172a',
                }}>
                  {c.value}
                </div>
                {c.hint && (
                  <div style={{
                    fontSize: 11, marginTop: 4,
                    color: c.alert ? (c.label === 'Asset usage' ? '#b91c1c' : '#b45309') : '#94a3b8',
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
            padding: 20, maxWidth: 520,
          }}>
            <div className="add-asset-form">
              <div className="form-row">
                <label>Asset limit</label>
                <div className="field-wrap">
                  <input
                    type="number"
                    min="0"
                    value={form.asset_limit}
                    onChange={(e) => setForm({ ...form, asset_limit: e.target.value })}
                    placeholder="Unlimited"
                  />
                  <span style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                    When reached, new assets cannot be added (web, import, or mobile).
                  </span>
                </div>
              </div>
              <div className="form-row">
                <label>Max handheld licenses</label>
                <div className="field-wrap">
                  <input
                    type="number"
                    min="0"
                    value={form.max_handheld}
                    onChange={(e) => setForm({ ...form, max_handheld: e.target.value })}
                    placeholder="Unlimited"
                  />
                  <span style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                    How many handheld devices can have Issue license.
                  </span>
                </div>
              </div>
              <div className="form-row">
                <label>Max fixed reader licenses</label>
                <div className="field-wrap">
                  <input
                    type="number"
                    min="0"
                    value={form.max_fixed}
                    onChange={(e) => setForm({ ...form, max_fixed: e.target.value })}
                    placeholder="Unlimited"
                  />
                  <span style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                    How many fixed readers can have Issue license.
                  </span>
                </div>
              </div>
              <div className="form-row">
                <label>Expires on</label>
                <div className="field-wrap">
                  <input
                    type="date"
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
        </>
      )}
    </div>
  );
}
