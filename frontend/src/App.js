import { useState, useRef, useEffect } from 'react';
import { BrowserRouter, Routes, Route, NavLink, useNavigate, Navigate, useLocation } from 'react-router-dom';
import {
  LayoutDashboard, Package, Tag, MapPin, Users, History,
  Bell, BarChart2, ClipboardList, Upload, ChevronDown,
  Menu, X, LogOut, Settings as SettingsIcon, Truck, TrendingDown, Smartphone, Building2, ScanLine, KeyRound,
} from 'lucide-react';
import AppBrand from './components/AppBrand';
import { BrandingProvider, useBranding } from './BrandingContext';
import { SIDEBAR_CHROME, getTheme } from './themes';
import Dashboard         from './pages/Dashboard';
import Locations         from './pages/Locations';
import AssetTypes        from './pages/AssetTypes';
import Assets            from './pages/Assets';
import Movements         from './pages/Movements';
import Import            from './pages/Import';
import UsersPage         from './pages/Users';
import Login             from './pages/Login';
import RulesAlerts       from './pages/RulesAlerts';
import Reports           from './pages/Reports';
import AuditLog          from './pages/AuditLog';
import TagTypesSettings  from './pages/TagTypesSettings';
import VendorsSettings   from './pages/VendorsSettings';
import AppSettings       from './pages/Settings';
import ProfileSettings   from './pages/ProfileSettings';
import Depreciation      from './pages/Depreciation';
import HandheldDevices   from './pages/HandheldDevices';
import UnassignedTags    from './pages/UnassignedTags';
import LicenseSettings   from './pages/LicenseSettings';
import RolesPage         from './pages/Roles';
import { canTab, canManageUsers, canAnySettings, firstAllowedPath } from './access';
import IdleSession       from './IdleSession';
import { AuthProvider, useAuth } from './AuthContext';
import { ToastProvider }         from './Toast';
import ToastRouteSync            from './ToastRouteSync';
import SelectEnhancer            from './components/SelectEnhancer';
import { getAlerts, getAlertsUnreadCount, markAlertRead, getSiteLicense } from './api';
import { formatDateTime } from './utils/dateFormat';
import './App.css';

/* ─── Design tokens (theme-aware sidebar chrome) ─────────────── */
const S = SIDEBAR_CHROME;

function useChromeTheme() {
  const { branding } = useBranding();
  return getTheme(branding?.theme);
}

const PROFILE_LABELS = {
  super_admin: 'Super Administrator',
  admin:       'Administrator',
  normal:      'Normal User',
};

/* ─── Avatar ─────────────────────────────────────────────────── */
function Avatar({ name = '?', size = 34 }) {
  const initials = name.split(/\s+/).map(w => w[0]).join('').toUpperCase().slice(0, 2);
  return (
    <div style={{
      width: size, height: size, borderRadius: '50%', flexShrink: 0,
      background: 'rgba(255,255,255,0.25)',
      backdropFilter: 'blur(6px)',
      border: '1.5px solid rgba(255,255,255,0.4)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: size * 0.36, fontWeight: 700, color: '#fff',
      letterSpacing: '0.03em',
    }}>
      {initials}
    </div>
  );
}

/* ─── Sidebar helpers ────────────────────────────────────────── */
function SidebarDivider() {
  return <div style={{ height: 1, background: S.divider, margin: '6px 18px' }} />;
}

function SectionLabel({ label }) {
  return (
    <div style={{
      padding: '10px 20px 4px', fontSize: 10, fontWeight: 700,
      letterSpacing: '0.12em', textTransform: 'uppercase',
      color: S.muted, userSelect: 'none',
    }}>
      {label}
    </div>
  );
}

function NavItem({ to, icon: Icon, label, end, indent = false }) {
  const [hovered, setHovered] = useState(false);
  return (
    <NavLink
      to={to} end={end}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={({ isActive }) => ({
        display: 'flex', alignItems: 'center', gap: 10,
        margin: '2px 10px',
        padding: indent ? '8px 12px 8px 36px' : '9px 12px',
        borderRadius: S.radius, fontSize: 13.5,
        fontWeight: isActive ? 600 : 500, color: S.text,
        background: isActive ? S.active : hovered ? S.hover : 'transparent',
        borderLeft: isActive ? `3px solid ${S.activeBorder}` : '3px solid transparent',
        textDecoration: 'none', transition: S.transition,
        backdropFilter: isActive ? 'blur(8px)' : 'none',
        boxShadow: isActive ? 'inset 0 1px 0 rgba(255,255,255,0.15)' : 'none',
        letterSpacing: '0.01em',
      })}
    >
      {({ isActive }) => (
        <>
          <Icon size={15} strokeWidth={isActive ? 2.2 : 1.8} style={{ flexShrink: 0, opacity: isActive ? 1 : 0.85 }} />
          <span style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
        </>
      )}
    </NavLink>
  );
}

function NavGroup({ label, icon: Icon, children, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  const [hovered, setHovered] = useState(false);
  const contentRef = useRef(null);
  const [height, setHeight] = useState(defaultOpen ? 'auto' : 0);

  useEffect(() => {
    if (!contentRef.current) return;
    if (open) {
      const h = contentRef.current.scrollHeight;
      setHeight(h);
      const t = setTimeout(() => setHeight('auto'), 260);
      return () => clearTimeout(t);
    } else {
      setHeight(contentRef.current.scrollHeight);
      requestAnimationFrame(() => setHeight(0));
    }
  }, [open]);

  return (
    <div style={{ margin: '2px 0' }}>
      <button
        onClick={() => setOpen(o => !o)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          display: 'flex', alignItems: 'center', gap: 10,
          width: 'calc(100% - 20px)', margin: '2px 10px',
          padding: '9px 12px', borderRadius: S.radius,
          background: hovered ? S.hover : 'transparent',
          border: 'none', cursor: 'pointer', color: S.text,
          fontSize: 13.5, fontWeight: 600, transition: S.transition,
          letterSpacing: '0.01em',
        }}
      >
        <Icon size={15} strokeWidth={1.8} style={{ flexShrink: 0, opacity: 0.85 }} />
        <span style={{ flex: 1, textAlign: 'left', whiteSpace: 'nowrap' }}>{label}</span>
        <ChevronDown size={13} style={{
          flexShrink: 0, opacity: 0.7,
          transition: 'transform 0.22s ease',
          transform: open ? 'rotate(0deg)' : 'rotate(-90deg)',
        }} />
      </button>
      <div ref={contentRef} style={{
        overflow: 'hidden',
        height: typeof height === 'number' ? `${height}px` : height,
        opacity: open ? 1 : 0,
        transition: 'height 0.25s ease, opacity 0.2s ease',
      }}>
        {children}
      </div>
    </div>
  );
}

function IconBtn({ onClick, title, children }) {
  const [hovered, setHovered] = useState(false);
  return (
    <button onClick={onClick} title={title}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        background: hovered ? S.hover : 'transparent',
        border: 'none', cursor: 'pointer', color: S.text,
        padding: 6, borderRadius: 7,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        transition: S.transition, flexShrink: 0,
      }}
    >
      {children}
    </button>
  );
}

const ALERT_FILTER_LABELS = { asset: 'Asset', inventory: 'Inventory', attribute: 'Attribute', maintenance: 'Maintenance' };

/* ─── Alerts dropdown (header) ───────────────────────────────── */
function AlertsDropdown() {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(false);
  const ref = useRef(null);
  const navigate = useNavigate();
  const theme = useChromeTheme();

  const refreshCount = async () => {
    try {
      const r = await getAlertsUnreadCount();
      setUnread(Number(r.data?.count) || 0);
    } catch {
      /* ignore polling errors */
    }
  };

  const loadAlerts = async () => {
    setLoading(true);
    try {
      const r = await getAlerts();
      const rows = Array.isArray(r.data) ? r.data : [];
      setAlerts(rows.slice(0, 20));
      setUnread(rows.filter((a) => !a.is_read).length);
    } catch {
      setAlerts([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refreshCount();
    const id = setInterval(refreshCount, 30000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (next) await loadAlerts();
  };

  const openAlert = async (alert) => {
    if (!alert.is_read) {
      try {
        await markAlertRead(alert.id);
        setAlerts((prev) => prev.map((a) => (a.id === alert.id ? { ...a, is_read: 1 } : a)));
        setUnread((n) => Math.max(0, n - 1));
      } catch {
        /* ignore */
      }
    }
  };

  const goToAlerts = () => {
    setOpen(false);
    navigate('/rules-alerts');
  };

  const badgeLabel = unread > 99 ? '99+' : String(unread);

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        type="button"
        onClick={toggle}
        title={unread > 0 ? `${unread} unread alert${unread === 1 ? '' : 's'}` : 'Alerts'}
        className={`alerts-bell-btn${unread > 0 ? ' alert-bell-shake' : ''}`}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 36, height: 36, borderRadius: 9, position: 'relative',
          background: open ? `${theme.accent}1f` : 'transparent',
          border: `1.5px solid ${open ? theme.accent : '#e2e8f0'}`,
          cursor: 'pointer', color: open ? theme.accent : '#64748b',
          transition: 'all 0.15s ease',
        }}
      >
        <Bell size={17} strokeWidth={2} />
        {unread > 0 && (
          <span className="alerts-bell-badge" aria-label={`${unread} unread`}>
            {badgeLabel}
          </span>
        )}
      </button>

      {open && (
        <div className="alerts-dropdown-panel" style={{
          position: 'absolute', top: 'calc(100% + 8px)', right: 0,
          width: 360, maxHeight: 420,
          background: '#fff', borderRadius: 12,
          boxShadow: '0 8px 32px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.06)',
          border: '1px solid #e2e8f0', overflow: 'hidden', zIndex: 200,
          animation: 'settingsDropIn 0.18s ease',
          display: 'flex', flexDirection: 'column',
        }}>
          <div style={{
            padding: '10px 14px 8px', borderBottom: '1px solid #f1f5f9',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          }}>
            <div style={{
              fontSize: 11, fontWeight: 700, letterSpacing: '0.08em',
              textTransform: 'uppercase', color: '#94a3b8',
            }}>
              Alerts{unread > 0 ? ` (${unread})` : ''}
            </div>
            <button
              type="button"
              onClick={goToAlerts}
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                color: theme.accent, fontSize: 12, fontWeight: 600, padding: 0,
              }}
            >
              View all
            </button>
          </div>

          <div style={{ overflowY: 'auto', flex: 1 }}>
            {loading && (
              <div style={{ padding: 24, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>Loading…</div>
            )}
            {!loading && alerts.length === 0 && (
              <div style={{ padding: 28, textAlign: 'center', color: '#94a3b8', fontSize: 13 }}>No alerts</div>
            )}
            {!loading && alerts.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => openAlert(a)}
                className="alerts-dropdown-item"
                style={{
                  display: 'block', width: '100%', textAlign: 'left',
                  padding: '10px 14px', border: 'none', cursor: 'pointer',
                  background: a.is_read ? '#fff' : '#fffbeb',
                  borderBottom: '1px solid #f8fafc',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                  <span style={{ fontSize: 13, fontWeight: a.is_read ? 500 : 650, color: '#1e293b' }}>
                    {a.rule_name || 'Alert'}
                  </span>
                  <span style={{ fontSize: 11, color: '#94a3b8', flexShrink: 0 }}>
                    {ALERT_FILTER_LABELS[a.filter_type] || a.filter_type || ''}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#64748b', lineHeight: 1.4 }}>
                  {a.description || '—'}
                </div>
                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>
                  {formatDateTime(a.alert_time)}
                  {a.asset_serial ? ` · ${a.asset_serial}` : ''}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Settings dropdown ──────────────────────────────────────── */
function SettingsDropdown() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const navigate = useNavigate();
  const theme = useChromeTheme();
  const { currentUser } = useAuth();

  // Close on outside click
  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const items = [
    { tab: 'settings_profile', icon: Building2, label: 'Profile', path: '/settings/profile', desc: 'Logo, favicon, app name, theme & idle time' },
    { tab: 'settings_license', icon: KeyRound, label: 'License', path: '/settings/license', desc: 'Tagged asset limit, handheld approvals & expiry' },
    { tab: 'settings_tag_types', icon: Tag, label: 'Tag Management', path: '/settings', desc: 'Manage tag types & tag recommendations' },
    { tab: 'settings_vendors', icon: Truck, label: 'Vendors', path: '/settings/vendors', desc: 'Manage asset vendors & suppliers' },
  ].filter((item) => canTab(currentUser, item.tab));

  const go = (path) => { navigate(path); setOpen(false); };

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {/* Gear button */}
      <button
        onClick={() => setOpen(o => !o)}
        title="Settings"
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 36, height: 36, borderRadius: 9,
          background: open ? `${theme.accent}1f` : 'transparent',
          border: `1.5px solid ${open ? theme.accent : '#e2e8f0'}`,
          cursor: 'pointer', color: open ? theme.accent : '#64748b',
          transition: 'all 0.15s ease',
        }}
        className="settings-gear-btn"
      >
        <SettingsIcon
          size={17}
          strokeWidth={2}
          style={{
            transition: 'transform 0.4s ease',
            transform: open ? 'rotate(60deg)' : 'rotate(0deg)',
          }}
        />
      </button>

      {/* Dropdown panel */}
      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 8px)', right: 0,
          width: 240,
          background: '#fff',
          borderRadius: 12,
          boxShadow: '0 8px 32px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.06)',
          border: '1px solid #e2e8f0',
          overflow: 'hidden',
          zIndex: 200,
          animation: 'settingsDropIn 0.18s ease',
        }}>
          {/* Header */}
          <div style={{
            padding: '10px 14px 8px',
            borderBottom: '1px solid #f1f5f9',
            fontSize: 11, fontWeight: 700,
            letterSpacing: '0.08em', textTransform: 'uppercase',
            color: '#94a3b8',
          }}>
            Settings
          </div>

          {/* Items */}
          {items.map(({ icon: Icon, label, path, desc }) => (
            <button
              key={path}
              onClick={() => go(path)}
              className="settings-dropdown-item"
              style={{
                display: 'flex', alignItems: 'center', gap: 12,
                width: '100%', padding: '10px 14px',
                background: 'none', border: 'none', cursor: 'pointer',
                textAlign: 'left', transition: 'background 0.12s',
              }}
            >
              <div style={{
                width: 32, height: 32, borderRadius: 8, flexShrink: 0,
                background: `${theme.accent}18`,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <Icon size={15} strokeWidth={2} color={theme.accent} />
              </div>
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: '#1e293b' }}>{label}</div>
                <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 1 }}>{desc}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ─── Top bar (inside main content) ─────────────────────────── */
function TopBar() {
  const { currentUser } = useAuth();
  const showSettings = canAnySettings(currentUser);

  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
      padding: '10px 28px',
      borderBottom: '1px solid #e8edf2',
      background: '#fff',
      flexShrink: 0,
      gap: 8,
      boxSizing: 'border-box',
      minHeight: 56,
      height: 56,
    }}>
      <AlertsDropdown />
      <div
        style={{
          width: 36,
          height: 36,
          flexShrink: 0,
          visibility: showSettings ? 'visible' : 'hidden',
          pointerEvents: showSettings ? 'auto' : 'none',
        }}
        aria-hidden={!showSettings}
      >
        <SettingsDropdown />
      </div>
    </div>
  );
}

function TabRoute({ tab, children }) {
  const { currentUser } = useAuth();
  if (!canTab(currentUser, tab)) {
    return <Navigate to={firstAllowedPath(currentUser)} replace />;
  }
  return children;
}

function RequireAuth({ children }) {
  const { currentUser } = useAuth();
  if (!currentUser) return <Navigate to="/login" replace />;
  return children;
}

function RedirectIfAuthenticated({ children }) {
  const { currentUser } = useAuth();
  if (currentUser) return <Navigate to="/" replace />;
  return children;
}

/* ─── Sidebar ────────────────────────────────────────────────── */
function Sidebar({ mobileOpen, onMobileClose }) {
  const { currentUser, logout } = useAuth();
  const { branding } = useBranding();
  const theme = useChromeTheme();
  const location = useLocation();
  const manageUsers = canManageUsers(currentUser);
  const [license, setLicense] = useState(null);

  useEffect(() => {
    let cancelled = false;
    getSiteLicense()
      .then((r) => { if (!cancelled) setLicense(r.data); })
      .catch(() => { if (!cancelled) setLicense(null); });
    return () => { cancelled = true; };
  }, [currentUser?.id, location.pathname]);

  const assetCount = Number(license?.asset_count) || 0;
  const assetLimit = license?.asset_limit;
  const hasAssetCap = assetLimit != null;
  const assetPct = hasAssetCap && assetLimit > 0
    ? Math.min(100, Math.round((assetCount / assetLimit) * 100))
    : 0;
  const assetLimitReached = hasAssetCap && assetCount >= assetLimit;
  const licenseExpired = Boolean(license?.expired);
  const barColor = assetLimitReached ? '#f87171' : assetPct >= 85 ? '#fbbf24' : '#34d399';

  return (
    <nav style={{
      width: S.sidebarW, minWidth: S.sidebarW, height: '100vh',
      background: theme.sidebarBg, display: 'flex', flexDirection: 'column',
      boxShadow: theme.sidebarShadow,
      position: 'relative', overflow: 'hidden',
    }}>
      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 0,
        background: 'linear-gradient(135deg, rgba(255,255,255,0.07) 0%, transparent 60%)' }} />

      <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', height: '100%' }}>

        {/* Logo */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          gap: 8,
          padding: '12px 12px 10px', borderBottom: '1px solid ' + S.divider, flexShrink: 0,
        }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <AppBrand
              appName={branding.app_name}
              appSubtitle={branding.app_subtitle}
              logoUrl={branding.logo_url}
              variant="sidebar"
            />
            {license && (
              <div style={{
                marginTop: 10,
                padding: '8px 10px',
                borderRadius: 10,
                background: 'rgba(255,255,255,0.08)',
                border: `1px solid ${assetLimitReached || licenseExpired ? 'rgba(251,191,36,0.35)' : 'rgba(255,255,255,0.12)'}`,
              }}>
                <div style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
                  gap: 8, marginBottom: 6,
                }}>
                  <span style={{ fontSize: 10.5, fontWeight: 600, color: S.muted, letterSpacing: 0.3 }}>
                    TAGGED ASSETS
                  </span>
                  <span style={{
                    fontSize: 11.5, fontWeight: 700,
                    color: assetLimitReached ? '#fca5a5' : '#fff',
                  }}>
                    {hasAssetCap ? `${assetCount} / ${assetLimit}` : `${assetCount} · Unlimited`}
                  </span>
                </div>
                {hasAssetCap && (
                  <div style={{
                    height: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)',
                    overflow: 'hidden', marginBottom: 6,
                  }}>
                    <div style={{
                      height: '100%', width: `${assetPct}%`, borderRadius: 999,
                      background: barColor, transition: 'width 0.25s ease',
                    }} />
                  </div>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {assetLimitReached && (
                    <span style={{
                      fontSize: 10, fontWeight: 600, padding: '2px 7px', borderRadius: 999,
                      background: 'rgba(248,113,113,0.25)', color: '#fecaca',
                    }}>
                      Tag limit reached
                    </span>
                  )}
                  {licenseExpired && (
                    <span style={{
                      fontSize: 10, fontWeight: 600, padding: '2px 7px', borderRadius: 999,
                      background: 'rgba(251,191,36,0.25)', color: '#fde68a',
                    }}>
                      License expired
                    </span>
                  )}
                  {!assetLimitReached && !licenseExpired && hasAssetCap && (
                    <span style={{ fontSize: 10, color: S.muted }}>
                      {Math.max(0, assetLimit - assetCount)} remaining
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
          {mobileOpen !== undefined && (
            <IconBtn onClick={onMobileClose} title="Close"><X size={16} /></IconBtn>
          )}
        </div>

        {/* Nav */}
        <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: '10px 0 8px' }} className="sidebar-scroll">
          {canTab(currentUser, 'dashboard') && <NavItem to="/" icon={LayoutDashboard} label="Dashboard" end />}

          <SidebarDivider />
          <SectionLabel label="Manage" />
          <NavGroup label="Assets" icon={Package} defaultOpen>
            {canTab(currentUser, 'assets') && <NavItem to="/assets"            icon={Package}   label="Assets"            indent />}
            {canTab(currentUser, 'asset_types') && <NavItem to="/asset-types"       icon={Tag}       label="Asset Types"       indent />}
            {canTab(currentUser, 'locations') && <NavItem to="/locations"         icon={MapPin}    label="Locations"         indent />}
            {canTab(currentUser, 'unassigned_tags') && <NavItem to="/unassigned-tags"   icon={ScanLine}  label="Unassigned Tags"   indent />}
            {canTab(currentUser, 'users') && <NavItem to="/users"             icon={Users}     label={manageUsers ? 'Users' : 'My Profile'} indent />}
            {canTab(currentUser, 'roles') && <NavItem to="/roles"             icon={Users}     label="Roles"             indent />}
          </NavGroup>

          {canTab(currentUser, 'movements') || canTab(currentUser, 'rules_alerts') ? (
            <>
              <SidebarDivider />
              <SectionLabel label="Tracking" />
              {canTab(currentUser, 'movements') && <NavItem to="/movements"    icon={History} label="Trace History"  />}
              {canTab(currentUser, 'rules_alerts') && <NavItem to="/rules-alerts" icon={Bell}    label="Rules & Alerts" />}
            </>
          ) : null}

          {canTab(currentUser, 'import') && (
            <>
              <SidebarDivider />
              <SectionLabel label="Import Manager" />
              <NavItem to="/import" icon={Upload} label="Import" />
            </>
          )}

          {canTab(currentUser, 'handheld_devices') && (
            <>
              <SidebarDivider />
              <SectionLabel label="Mobile Readers" />
              <NavItem to="/handheld-devices" icon={Smartphone} label="Reader Setup" />
            </>
          )}

          {canTab(currentUser, 'reports') || canTab(currentUser, 'audit_log') ? (
            <>
              <SidebarDivider />
              <SectionLabel label="Reports" />
              {canTab(currentUser, 'reports') && <NavItem to="/reports"       icon={BarChart2}     label="Reports"        />}
              {canTab(currentUser, 'audit_log') && <NavItem to="/audit-log" icon={ClipboardList} label="User Audit Log" />}
            </>
          ) : null}

          {canTab(currentUser, 'depreciation') && (
            <>
              <SidebarDivider />
              <SectionLabel label="Finance" />
              <NavItem to="/depreciation"  icon={TrendingDown}  label="Depreciation"   />
            </>
          )}
        </div>

        {/* User card */}
        <div style={{ borderTop: '1px solid ' + S.divider, padding: '12px', flexShrink: 0 }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 10,
            padding: '8px 10px', borderRadius: 10,
            background: S.glass, backdropFilter: 'blur(8px)',
            border: '1px solid rgba(255,255,255,0.12)',
          }}>
            <Avatar name={currentUser?.username} size={34} />
            <div style={{ flex: 1, overflow: 'hidden' }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {currentUser?.username}
              </div>
              <div style={{ fontSize: 10.5, color: S.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 }}>
                {currentUser?.role_name || PROFILE_LABELS[currentUser?.profile_type]}
              </div>
            </div>
            <IconBtn onClick={logout} title="Sign out"><LogOut size={14} /></IconBtn>
          </div>
        </div>
      </div>
    </nav>
  );
}

/* ─── Mobile overlay ─────────────────────────────────────────── */
function MobileOverlay({ open, onClose }) {
  if (!open) return null;
  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
      zIndex: 99, backdropFilter: 'blur(2px)',
    }} />
  );
}

/* ─── App Shell ──────────────────────────────────────────────── */
function AppShell() {
  const { branding } = useBranding();
  const theme = useChromeTheme();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div style={{ display: 'flex', height: '100vh', overflow: 'hidden', background: theme.contentBg }}>
      <IdleSession />

      {/* Desktop sidebar */}
      <div style={{ flexShrink: 0, height: '100vh', position: 'sticky', top: 0 }} className="sidebar-desktop">
        <Sidebar />
      </div>

      {/* Mobile drawer */}
      <MobileOverlay open={mobileOpen} onClose={() => setMobileOpen(false)} />
      <div className="sidebar-mobile" style={{
        position: 'fixed', top: 0, left: 0, zIndex: 100,
        transform: mobileOpen ? 'translateX(0)' : `translateX(-${S.sidebarW}px)`,
        transition: 'transform 0.25s ease',
      }}>
        <Sidebar mobileOpen={mobileOpen} onMobileClose={() => setMobileOpen(false)} />
      </div>

      {/* Main content */}
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden' }}>

        {/* Mobile top bar */}
        <div className="mobile-topbar" style={{
          display: 'none', alignItems: 'center', gap: 12,
          padding: '12px 16px', background: theme.sidebarBg,
          boxShadow: theme.sidebarShadow, flexShrink: 0,
        }}>
          <button onClick={() => setMobileOpen(true)} style={{
            background: 'rgba(255,255,255,0.15)', border: 'none',
            borderRadius: 8, padding: 8, cursor: 'pointer', color: '#fff', display: 'flex',
          }}>
            <Menu size={18} />
          </button>
          <span style={{ fontSize: 15, fontWeight: 700, color: '#fff' }}>{branding.app_name}</span>
        </div>

        {/* Desktop top bar with settings gear */}
        <TopBar />

        <main className="main-content" style={{ flex: 1, overflowY: 'auto', height: 0 }}>
          <Routes>
            <Route path="/"                      element={<TabRoute tab="dashboard"><Dashboard /></TabRoute>} />
            <Route path="/assets"                element={<TabRoute tab="assets"><Assets /></TabRoute>} />
            <Route path="/asset-types"           element={<TabRoute tab="asset_types"><AssetTypes /></TabRoute>} />
            <Route path="/locations"             element={<TabRoute tab="locations"><Locations /></TabRoute>} />
            <Route path="/unassigned-tags"       element={<TabRoute tab="unassigned_tags"><UnassignedTags /></TabRoute>} />
            <Route path="/movements"             element={<TabRoute tab="movements"><Movements /></TabRoute>} />
            <Route path="/import"                element={<TabRoute tab="import"><Import /></TabRoute>} />
            <Route path="/users"                 element={<TabRoute tab="users"><UsersPage /></TabRoute>} />
            <Route path="/roles"                 element={<TabRoute tab="roles"><RolesPage /></TabRoute>} />
            <Route path="/handheld-devices"      element={<TabRoute tab="handheld_devices"><HandheldDevices /></TabRoute>} />
            <Route path="/rules-alerts"          element={<TabRoute tab="rules_alerts"><RulesAlerts /></TabRoute>} />
            <Route path="/reports"               element={<TabRoute tab="reports"><Reports /></TabRoute>} />
            <Route path="/audit-log"             element={<TabRoute tab="audit_log"><AuditLog /></TabRoute>} />
            <Route path="/settings"             element={<TabRoute tab="settings_tag_types"><AppSettings /></TabRoute>} />
            <Route path="/settings/profile"   element={<TabRoute tab="settings_profile"><ProfileSettings /></TabRoute>} />
            <Route path="/settings/session"   element={<Navigate to="/settings/profile" replace />} />
            <Route path="/settings/license"   element={<TabRoute tab="settings_license"><LicenseSettings /></TabRoute>} />
            <Route path="/settings/tag-types" element={<TabRoute tab="settings_tag_types"><TagTypesSettings /></TabRoute>} />
            <Route path="/settings/vendors"   element={<TabRoute tab="settings_vendors"><VendorsSettings /></TabRoute>} />
            <Route path="/depreciation"          element={<TabRoute tab="depreciation"><Depreciation /></TabRoute>} />
            <Route path="*"                      element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrandingProvider>
        <ToastProvider>
          <BrowserRouter>
            <ToastRouteSync />
            <SelectEnhancer />
            <Routes>
              <Route
                path="/login"
                element={(
                  <RedirectIfAuthenticated>
                    <Login />
                  </RedirectIfAuthenticated>
                )}
              />
              <Route
                path="/*"
                element={(
                  <RequireAuth>
                    <AppShell />
                  </RequireAuth>
                )}
              />
            </Routes>
          </BrowserRouter>
        </ToastProvider>
      </BrandingProvider>
    </AuthProvider>
  );
}
