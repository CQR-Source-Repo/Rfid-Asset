import { useEffect, useRef } from 'react';
import { getSiteSettings } from './api';
import { useAuth } from './AuthContext';

const ACTIVITY_KEY = 'rfid_last_activity';
const DEFAULT_IDLE_MINUTES = 15;
const CHECK_EVERY_MS = 5000;
const ACTIVITY_WRITE_MS = 1000;
const IDLE_LOGOUT_REASON = 'You were signed out because the screen was idle. Please sign in again.';

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll', 'wheel', 'mousemove'];

function readLastActivity() {
  const raw = Number(localStorage.getItem(ACTIVITY_KEY));
  return Number.isFinite(raw) && raw > 0 ? raw : Date.now();
}

function writeLastActivity(at = Date.now()) {
  try {
    localStorage.setItem(ACTIVITY_KEY, String(at));
  } catch {
    /* ignore quota / private mode */
  }
}

/**
 * Signs the user out and returns them to the login page after the configured
 * idle time. Activity in any tab of this browser resets the timer.
 */
export default function IdleSession() {
  const { currentUser, logout } = useAuth();
  const timeoutMinutesRef = useRef(DEFAULT_IDLE_MINUTES);
  const lastWriteRef = useRef(0);
  const loggingOutRef = useRef(false);

  useEffect(() => {
    if (!currentUser) return undefined;

    loggingOutRef.current = false;
    writeLastActivity();

    let cancelled = false;
    const loadTimeout = () => {
      getSiteSettings()
        .then((res) => {
          if (cancelled) return;
          const minutes = Number(res.data?.idle_timeout_minutes);
          timeoutMinutesRef.current = Number.isInteger(minutes) && minutes >= 0
            ? minutes
            : DEFAULT_IDLE_MINUTES;
        })
        .catch(() => {
          if (!cancelled) timeoutMinutesRef.current = DEFAULT_IDLE_MINUTES;
        });
    };
    loadTimeout();

    const markActivity = () => {
      const now = Date.now();
      if (now - lastWriteRef.current < ACTIVITY_WRITE_MS) return;
      lastWriteRef.current = now;
      writeLastActivity(now);
    };

    const signOutIfIdle = async () => {
      if (loggingOutRef.current) return;
      const minutes = timeoutMinutesRef.current;
      if (!minutes) return;
      const idleMs = Date.now() - readLastActivity();
      if (idleMs < minutes * 60 * 1000) return;
      loggingOutRef.current = true;
      try {
        sessionStorage.setItem('rfid_logout_reason', IDLE_LOGOUT_REASON);
      } catch {
        /* ignore */
      }
      await logout();
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') signOutIfIdle();
    };

    const onSettingsChanged = () => loadTimeout();

    ACTIVITY_EVENTS.forEach((eventName) => {
      window.addEventListener(eventName, markActivity, { passive: true });
    });
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', loadTimeout);
    window.addEventListener('rfid-idle-timeout-changed', onSettingsChanged);
    const timer = window.setInterval(signOutIfIdle, CHECK_EVERY_MS);

    return () => {
      cancelled = true;
      ACTIVITY_EVENTS.forEach((eventName) => {
        window.removeEventListener(eventName, markActivity);
      });
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', loadTimeout);
      window.removeEventListener('rfid-idle-timeout-changed', onSettingsChanged);
      window.clearInterval(timer);
    };
  }, [currentUser, logout]);

  return null;
}
