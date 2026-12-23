// Small shared helpers for the app shell (paths, formatting, throttling, icons with fallbacks).
import { icon } from '../ui/icons.js';
import { t, tp, getLanguage, getLocale } from '../i18n.js';
import { IS_MAC, IS_POSIX } from '../platform.js';

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// ---- paths ------------------------------------------------------------------------------------

export function basename(path) {
  if (!path) return '';
  const parts = String(path).split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || String(path);
}

export function dirname(path) {
  if (!path) return '';
  const s = String(path);
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return i <= 0 ? (s[0] === '/' ? '/' : '') : s.slice(0, i);
}

export function extname(path) {
  const name = basename(path);
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i).toLowerCase() : '';
}

export function stripExt(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

/** Same folder + same base name with another extension (ext includes the dot). */
export function withExt(path, ext) {
  const dir = dirname(path);
  const base = stripExt(basename(path)) || t('Sans titre');
  const sep = dir.includes('/') && !dir.includes('\\') ? '/' : '\\';
  return dir ? `${dir === '/' ? '' : dir}${sep}${base}${ext}` : `${base}${ext}`;
}

export function normPath(p) {
  if (IS_POSIX) { // Linux tells "a.txt" from "A.txt"
    const s = String(p || '').replace(/\/+$/, '');
    return IS_MAC ? s.toLowerCase() : s;
  }
  return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function samePath(a, b) {
  return !!a && !!b && normPath(a) === normPath(b);
}

// ---- locale formatting (UI language, src/renderer/i18n.js) -------------------------------------

const formatters = new Map();
/** Number formatted for the UI language (1 234 in French, 1,234 in English). */
export function formatNumber(n) {
  const loc = getLocale();
  let nf = formatters.get(loc);
  if (!nf) { nf = new Intl.NumberFormat(loc); formatters.set(loc, nf); }
  return nf.format(n);
}
/** @deprecated kept for older callers: formats in the UI language. */
export const frNumber = (n) => formatNumber(n);

/**
 * "{n} word" with the plural of the UI language. `one` / `other` are French source texts WITHOUT the number
 * (they are translated): plural(3, 'caractère', 'caractères') → "3 caractères" / "3 characters".
 */
export function plural(n, singular, pluralForm) {
  return `${formatNumber(n)} ${tp(n, singular, pluralForm)}`;
}

/**
 * Translation with a context, for French source texts that mean different things in another language
 * (« Annuler » = Cancel in a dialog, Undo in the Edit menu). The dictionary key is "context|French text";
 * French shows the French text itself.
 */
export function tc(context, fr, vars) {
  return getLanguage() === 'fr' ? t(fr, vars) : t(`${context}|${fr}`, vars);
}

/**
 * Time/date inserted by F5 (document text), like Notepad in the UI language:
 * "15:45 19/12/2026" in French, "3:45 PM 12/19/2026" in English.
 */
export function formatTimeDate(d = new Date()) {
  const loc = getLocale();
  if (getLanguage() === 'fr') {
    const p2 = (n) => String(n).padStart(2, '0');
    return `${p2(d.getHours())}:${p2(d.getMinutes())} ${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`;
  }
  const time = d.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' });
  const date = d.toLocaleDateString(loc, { year: 'numeric', month: 'numeric', day: 'numeric' });
  // ICU puts a narrow no-break space before AM/PM: write a plain space into the document.
  return `${time} ${date}`.replace(/[\u202f\u00a0]/g, ' ');
}

// ---- timing -----------------------------------------------------------------------------------

export function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => { t = null; fn(...args); }, ms);
  };
  wrapped.flush = (...args) => { clearTimeout(t); t = null; return fn(...args); };
  wrapped.cancel = () => { clearTimeout(t); t = null; };
  return wrapped;
}

export function rafThrottle(fn) {
  let id = 0;
  return () => {
    if (id) return;
    id = requestAnimationFrame(() => { id = 0; fn(); });
  };
}

// ---- icons ------------------------------------------------------------------------------------

const S = 'fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"';
const FALLBACK = {
  add: `<path d="M8 2.5v11M2.5 8h11" ${S}/>`,
  close: `<path d="M3.5 3.5l9 9M12.5 3.5l-9 9" ${S}/>`,
  back: `<path d="M13.5 8h-11M7 3.5L2.5 8 7 12.5" ${S}/>`,
  settings: `<circle cx="8" cy="8" r="2.25" ${S}/><circle cx="8" cy="8" r="5.75" ${S}/>`,
  chevronDown: `<path d="M4 6l4 4 4-4" ${S}/>`,
  chevronLeft: `<path d="M10 4L6 8l4 4" ${S}/>`,
  chevronRight: `<path d="M6 4l4 4-4 4" ${S}/>`,
  info: `<circle cx="8" cy="8" r="6" ${S}/><path d="M8 7.25v4M8 5v.01" ${S}/>`,
  warning: `<path d="M8 2l6.5 11.5h-13zM8 6.5v3.25M8 11.75v.01" ${S}/>`,
};

/** icon() from ui/icons.js with a local fallback for the few glyphs the shell cannot live without. */
export function ic(name, size = 16) {
  let svg = '';
  try { svg = icon(name, size); } catch { svg = ''; }
  if (svg) return svg;
  const body = FALLBACK[name];
  return body ? `<svg width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true">${body}</svg>` : '';
}

/** Creates an element from an HTML string (single root). */
export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
