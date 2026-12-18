/**
 * App-wide date/time display.
 * Date:      yyyy-mm-dd
 * Date+time: yyyy-mm-dd hh:mm:ss
 */

function toValidDate(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(value.trim())) {
    const normalized = value.trim().length === 16 ? `${value.trim()}:00` : value.trim();
    const d = new Date(normalized.replace(' ', 'T'));
    if (!Number.isNaN(d.getTime())) return d;
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Format as yyyy-mm-dd, or "—" when empty/invalid. */
export function formatDate(value) {
  const d = toValidDate(value);
  if (!d) return '—';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Format as yyyy-mm-dd hh:mm:ss, or "—" when empty/invalid. */
export function formatDateTime(value) {
  const d = toValidDate(value);
  if (!d) return '—';
  return `${formatDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Alias used where callers already expect a datetime formatter name. */
export function formatAppDateTime(value) {
  return formatDateTime(value);
}

/** Value for `<input type="datetime-local">` (yyyy-mm-ddThh:mm). */
export function toDateTimeLocalValue(value) {
  const d = toValidDate(value);
  if (!d) return '';
  return `${formatDate(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Convert datetime-local / free-text input to API format `yyyy-mm-dd hh:mm:ss`.
 * Accepts `yyyy-mm-dd`, `yyyy-mm-ddThh:mm`, `yyyy-mm-ddThh:mm:ss`, or `yyyy-mm-dd hh:mm:ss`.
 */
export function fromDateTimeLocalValue(value, { endOfDayIfDateOnly = false } = {}) {
  if (value == null || String(value).trim() === '') return '';
  const raw = String(value).trim().replace('T', ' ');
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return endOfDayIfDateOnly ? `${raw} 23:59:59` : `${raw} 00:00:00`;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(raw)) return `${raw}:00`;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return raw;
  const d = toValidDate(value);
  if (!d) return '';
  return formatDateTime(d);
}

/** Default From for report ranges: 30 days ago at 00:00 (datetime-local). */
export function defaultReportFromLocal() {
  const d = new Date();
  d.setDate(d.getDate() - 30);
  d.setHours(0, 0, 0, 0);
  return toDateTimeLocalValue(d);
}

/** Default To for report ranges: today at 23:59 (datetime-local). */
export function defaultReportToLocal() {
  const d = new Date();
  d.setHours(23, 59, 0, 0);
  return toDateTimeLocalValue(d);
}
