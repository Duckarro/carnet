// Theme (light / dark / system), accent color, per-theme color overrides and the editor font / zoom CSS variables.
//
// Accent: settings.accentMode 'carnet' (default: the Windows 11 blue of Carnet's icons, #0067c0 / #4cc2ff),
// 'system' (the Windows accent color, through bridge.getSystemInfo) or 'custom' (settings.accentColor). From one
// accent color, the light-theme and dark-theme variants are derived like Windows does (AccentDark1 / Dark2 for
// the light theme, AccentLight2 / Light3 for the dark theme), so both themes stay legible.
// Overrides: settings.themeOverrides = { light: { <token id>: '#rrggbb' }, dark: { … } } (token ids: THEME_TOKENS),
// written as CSS custom properties on <html> for the theme being shown (inline style wins over base.css).
import { bridge } from '../bridge.js';
import { getSettings, onSettingsChange } from './settings.js';

const root = document.documentElement;
let system = { shouldUseDarkColors: false, accentColor: '#0078d4' };

// ---------------------------------------------------------------------------------------------
// Color helpers

export function normalizeHex(input) {
  let s = String(input ?? '').trim().toLowerCase();
  if (s.startsWith('#')) s = s.slice(1);
  if (/^[0-9a-f]{3}$/.test(s)) s = s.replace(/./g, (c) => c + c);
  if (/^[0-9a-f]{8}$/.test(s)) s = s.slice(0, 6);
  return /^[0-9a-f]{6}$/.test(s) ? `#${s}` : null;
}

function hexToRgb(hex) {
  const h = normalizeHex(hex);
  return h ? [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) : null;
}

const toHex = (rgb) => `#${rgb.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('')}`;

function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let hue;
  if (max === r) hue = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  return [hue * 60, s, l];
}

function hslToRgb(hh, s, l) {
  const k = (n) => (n + hh / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)].map((x) => x * 255);
}

/** WCAG relative luminance of '#rrggbb' (0 = black, 1 = white). */
export function luminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const lin = rgb.map((c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Same hue and saturation as `hex`, lightness moved until the luminance is `target`. */
function shadeToLuminance(hex, target) {
  const [h, s] = rgbToHsl(hexToRgb(hex) || [0, 120, 212]);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 26; i += 1) {
    const mid = (lo + hi) / 2;
    if (luminance(toHex(hslToRgb(h, s, mid))) < target) lo = mid; else hi = mid;
  }
  return toHex(hslToRgb(h, s, (lo + hi) / 2));
}

/** Mixes `a` with `b` (`amount` of b, 0..1). */
function mix(a, b, amount) {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  if (!x || !y) return a;
  return toHex(x.map((c, i) => c + (y[i] - c) * amount));
}

// ---------------------------------------------------------------------------------------------
// Accent

export const ACCENT_MODES = Object.freeze(['carnet', 'system', 'custom']);
/** Carnet's own blue: the Windows 11 default accent palette (also used by the two-tone menu icons). */
export const CARNET_ACCENT = Object.freeze({ base: '#0078d4', dark1: '#0067c0', dark2: '#003e92', light2: '#4cc2ff', light3: '#99ebff' });

// Luminance targets of the Windows 11 default palette (Dark1 / Dark2 / Light2 / Light3 of #0078d4).
const LUM = { dark1: 0.135, dark2: 0.055, light2: 0.47, light3: 0.73 };
// White text on the light-theme fill needs luminance <= 0.183 (4.5:1); black text on the dark-theme fill and
// the fill on the dark surfaces need >= 0.3 to stay comfortable.
const LIGHT_FILL_MAX = 0.183;
const LIGHT_FILL_MIN = 0.03;
const DARK_FILL_MIN = 0.3;
const DARK_FILL_MAX = 0.85;

/** The 4 accent shades for a base color. `keepIfLegible`: a custom color is used as is when it is readable. */
export function accentShades(base, { keepIfLegible = false } = {}) {
  const hex = normalizeHex(base);
  if (!hex || hex === CARNET_ACCENT.base) return { ...CARNET_ACCENT, base: CARNET_ACCENT.base };
  const lum = luminance(hex);
  const dark1 = keepIfLegible && lum <= LIGHT_FILL_MAX && lum >= LIGHT_FILL_MIN ? hex : shadeToLuminance(hex, LUM.dark1);
  const light2 = keepIfLegible && lum >= DARK_FILL_MIN && lum <= DARK_FILL_MAX ? hex : shadeToLuminance(hex, LUM.light2);
  const dark2 = luminance(dark1) <= LUM.dark2 ? dark1 : shadeToLuminance(hex, LUM.dark2);
  const light3 = luminance(light2) >= LUM.light3 ? light2 : shadeToLuminance(hex, LUM.light3);
  return { base: hex, dark1, dark2, light2, light3 };
}

/**
 * Fluent accent tokens of one theme: light theme = Dark1 fill (white text on it), Dark2 text; dark theme =
 * Light2 fill (black text on it), Light3 text. Hover / pressed = the fill at 90 % / 80 % opacity.
 */
export function accentPalette(base, dark, opts) {
  const sh = accentShades(base, opts);
  if (dark) {
    return {
      accent: sh.light2,
      hover: mix(sh.light2, '#202020', 0.1),
      pressed: mix(sh.light2, '#202020', 0.2),
      text: sh.light3,
      link: sh.light3,
      onAccent: '#000000',
      icon: sh.light2,
      iconInset: sh.dark1,
    };
  }
  return {
    accent: sh.dark1,
    hover: mix(sh.dark1, '#ffffff', 0.1),
    pressed: mix(sh.dark1, '#ffffff', 0.2),
    text: sh.dark2,
    link: sh.dark1,
    onAccent: '#ffffff',
    icon: sh.dark1,
    iconInset: sh.light2,
  };
}

export function getSystemAccent() { return normalizeHex(system.accentColor) || CARNET_ACCENT.base; }

/** { base, opts } of the accent chosen in the settings. */
function accentChoice(s = getSettings()) {
  const mode = ACCENT_MODES.includes(s.accentMode) ? s.accentMode : 'carnet';
  if (mode === 'system') return { mode, base: getSystemAccent(), opts: {} };
  if (mode === 'custom' && normalizeHex(s.accentColor)) return { mode, base: normalizeHex(s.accentColor), opts: { keepIfLegible: true } };
  return { mode: 'carnet', base: CARNET_ACCENT.base, opts: {} };
}

export function getAccentMode(s = getSettings()) { return accentChoice(s).mode; }

/** Accent palette of `themeName` ('light' | 'dark') for the current settings. */
export function currentAccentPalette(themeName, s = getSettings()) {
  const { base, opts } = accentChoice(s);
  return accentPalette(base, themeName === 'dark', opts);
}

// ---------------------------------------------------------------------------------------------
// Detailed colors (overrides)

/** Editable tokens: id (settings key), French label (translated when drawn), group, CSS variables it sets. */
export const THEME_TOKENS = Object.freeze([
  { id: 'bg-chrome', group: 'window', label: "Barre d'onglets", vars: ['--bg-chrome'] },
  { id: 'bg-menurow', group: 'window', label: 'Barre de menus et onglet actif', vars: ['--bg-menurow', '--bg-selected-tab'] },
  { id: 'bg-surface', group: 'window', label: "Arrière-plan de l'éditeur", vars: ['--bg-surface'] },
  { id: 'bg-statusbar', group: 'window', label: "Barre d'état", vars: ['--bg-statusbar'] },
  { id: 'bg-layer', group: 'window', label: 'Menus et boîtes de dialogue', vars: ['--bg-layer'] },
  { id: 'bg-settings', group: 'window', label: 'Page des paramètres et pied des boîtes de dialogue', vars: ['--bg-settings', '--bg-dialog-footer'] },
  { id: 'border', group: 'window', label: 'Bordures et lignes de séparation', vars: ['--border-strong', '--border', '--divider'] },
  { id: 'text', group: 'text', label: 'Texte', vars: ['--text'] },
  { id: 'text-secondary', group: 'text', label: 'Texte secondaire', vars: ['--text-secondary'] },
  { id: 'selection', group: 'text', label: 'Sélection', vars: ['--selection-bg'] },
  { id: 'link', group: 'text', label: 'Liens web', vars: ['--link'] },
  { id: 'file-link', group: 'text', label: 'Liens de fichiers', vars: ['--file-link'] },
  { id: 'file-link-bg', group: 'text', label: 'Fond des liens de fichiers', vars: ['--file-link-bg'] },
  { id: 'inline-code-bg', group: 'format', label: 'Fond du code en ligne', vars: ['--inline-code-bg'] },
  { id: 'code-bg', group: 'format', label: 'Fond des blocs de code', vars: ['--code-bg'] },
  { id: 'quote-bar', group: 'format', label: 'Barre des citations', vars: ['--quote-bar'] },
  { id: 'spoiler-bg', group: 'format', label: 'Texte masqué', vars: ['--spoiler-bg'] },
  { id: 'highlight-yellow', group: 'highlight', label: 'Jaune', vars: ['--highlight-yellow'] },
  { id: 'highlight-green', group: 'highlight', label: 'Vert', vars: ['--highlight-green'] },
  { id: 'highlight-blue', group: 'highlight', label: 'Bleu', vars: ['--highlight-blue'] },
  { id: 'highlight-pink', group: 'highlight', label: 'Rose', vars: ['--highlight-pink'] },
  { id: 'highlight-purple', group: 'highlight', label: 'Violet', vars: ['--highlight-purple'] },
  { id: 'highlight-orange', group: 'highlight', label: 'Orange', vars: ['--highlight-orange'] },
]);
export const THEME_TOKEN_GROUPS = Object.freeze([
  { id: 'window', label: 'Fenêtre' },
  { id: 'text', label: 'Texte et liens' },
  { id: 'format', label: 'Mise en forme' },
  { id: 'highlight', label: 'Couleurs de surlignage' },
]);
const TOKEN_BY_ID = new Map(THEME_TOKENS.map((tk) => [tk.id, tk]));
export const THEME_NAMES = Object.freeze(['light', 'dark']);

/** Sanitized overrides of one theme: { tokenId: '#rrggbb' } (unknown ids / invalid colors dropped). */
export function getThemeOverrides(themeName, s = getSettings()) {
  const all = s.themeOverrides && typeof s.themeOverrides === 'object' ? s.themeOverrides : {};
  const src = all[themeName] && typeof all[themeName] === 'object' ? all[themeName] : {};
  const out = {};
  for (const [id, v] of Object.entries(src)) {
    const hex = normalizeHex(v);
    if (TOKEN_BY_ID.has(id) && hex) out[id] = hex;
  }
  return out;
}

/** New themeOverrides value with `id` of `themeName` set to `color` (null = back to the default). */
export function withThemeOverride(themeName, id, color, s = getSettings()) {
  const next = { light: getThemeOverrides('light', s), dark: getThemeOverrides('dark', s) };
  const hex = normalizeHex(color);
  if (hex && TOKEN_BY_ID.has(id)) next[themeName][id] = hex;
  else delete next[themeName][id];
  return next;
}

export function hasThemeCustomizations(s = getSettings()) {
  return accentChoice(s).mode !== 'carnet'
    || Object.keys(getThemeOverrides('light', s)).length > 0 || Object.keys(getThemeOverrides('dark', s)).length > 0;
}

/** Every CSS variable Carnet writes for `themeName`: accent tokens + the overrides of that theme. */
export function themeVarsFor(themeName, s = getSettings()) {
  const pal = currentAccentPalette(themeName, s);
  const vars = {
    '--accent': pal.accent,
    '--accent-hover': pal.hover,
    '--accent-pressed': pal.pressed,
    '--accent-text': pal.text,
    '--text-on-accent': pal.onAccent,
    '--link': pal.link,
    '--icon-accent': pal.icon,
    '--icon-accent-inset': pal.iconInset,
  };
  for (const [id, hex] of Object.entries(getThemeOverrides(themeName, s))) {
    for (const v of TOKEN_BY_ID.get(id).vars) vars[v] = hex;
  }
  return vars;
}

// ---- Resolving the default colors of a theme (probe element with the base.css values) -------------------

let probe = null;
let canvasCtx = null;

/** Any CSS color → '#rrggbb', composited over `under` ('#rrggbb') when it is translucent. */
function cssColorToHex(css, under = '#ffffff') {
  if (!canvasCtx) {
    const c = document.createElement('canvas');
    c.width = 1; c.height = 1;
    canvasCtx = c.getContext('2d', { willReadFrequently: true });
  }
  const ctx = canvasCtx;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = under;
  ctx.fillRect(0, 0, 1, 1);
  ctx.fillStyle = '#000000';
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return toHex([r, g, b]);
}

function resolveVar(themeName, cssVar, accentVars) {
  if (!probe) {
    probe = document.createElement('div');
    probe.className = 'theme-scope theme-probe';
    probe.setAttribute('aria-hidden', 'true');
    probe.hidden = true;
    document.body.appendChild(probe);
  }
  probe.dataset.theme = themeName;
  probe.removeAttribute('style');
  for (const [k, v] of Object.entries(accentVars)) probe.style.setProperty(k, v);
  probe.style.color = `var(${cssVar})`;
  return getComputedStyle(probe).color;
}

/**
 * Default color of a token in `themeName` (what it looks like without an override), as an opaque '#rrggbb'
 * (translucent defaults are composited over that theme's editor background).
 */
export function tokenDefault(themeName, id, s = getSettings()) {
  const tk = TOKEN_BY_ID.get(id);
  if (!tk) return '#000000';
  const pal = currentAccentPalette(themeName, s);
  const accentVars = { '--accent': pal.accent, '--link': pal.link, '--text-on-accent': pal.onAccent };
  const surface = cssColorToHex(resolveVar(themeName, '--bg-surface', accentVars), themeName === 'dark' ? '#272727' : '#ffffff');
  const under = tk.vars[0] === '--bg-surface' ? (themeName === 'dark' ? '#000000' : '#ffffff') : surface;
  return cssColorToHex(resolveVar(themeName, tk.vars[0], accentVars), under);
}

/** { value, overridden, defaultValue } of a token in `themeName`. */
export function tokenState(themeName, id, s = getSettings()) {
  const over = getThemeOverrides(themeName, s)[id] || null;
  const defaultValue = tokenDefault(themeName, id, s);
  return { value: over || defaultValue, overridden: !!over, defaultValue };
}

// ---------------------------------------------------------------------------------------------
// Applying

export function isDark() {
  const theme = getSettings().theme;
  return theme === 'dark' || (theme !== 'light' && !!system.shouldUseDarkColors);
}

export function currentThemeName() { return isDark() ? 'dark' : 'light'; }

const themeListeners = new Set();
/** cb({ theme }) after every applyTheme (theme / accent / overrides / Windows accent change); returns unsubscribe. */
export function onThemeApplied(cb) {
  themeListeners.add(cb);
  return () => themeListeners.delete(cb);
}

let appliedVars = new Set();
let lastOverlay = '';

export function applyTheme() {
  const name = currentThemeName();
  root.dataset.theme = name;
  const vars = themeVarsFor(name);
  for (const p of appliedVars) if (!(p in vars)) root.style.removeProperty(p);
  for (const [p, v] of Object.entries(vars)) root.style.setProperty(p, v);
  appliedVars = new Set(Object.keys(vars));

  // Native caption buttons: transparent background (the tab strip shows through), glyphs readable on it.
  const over = getThemeOverrides(name);
  let symbolColor = name === 'dark' ? '#ffffff' : '#1a1a1a';
  if (over.text && (!over['bg-chrome'] || contrastRatio(over.text, over['bg-chrome']) >= 3)) symbolColor = over.text;
  else if (over['bg-chrome']) symbolColor = luminance(over['bg-chrome']) > 0.4 ? '#1a1a1a' : '#ffffff';
  const overlay = `${symbolColor}`;
  if (overlay !== lastOverlay) {
    lastOverlay = overlay;
    try { bridge.setTitleBarOverlay({ color: '#00000000', symbolColor }); } catch { /* not supported */ }
  }
  themeListeners.forEach((cb) => { try { cb({ theme: name }); } catch (err) { console.error(err); } });
}

function cssFamily(name) {
  const n = String(name || '').trim();
  if (!n) return '';
  return /^[\w-]+$/.test(n) && !/^\d/.test(n) ? n : `"${n.replace(/["\\]/g, '')}"`;
}

export function applyEditorVars() {
  const s = getSettings();
  const fam = cssFamily(s.fontFamily);
  root.style.setProperty('--editor-font', `${fam ? `${fam}, ` : ''}'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif`);
  const pt = Math.max(4, Math.min(96, Number(s.fontSize) || 11));
  root.style.setProperty('--editor-size', `${(pt * 4) / 3}px`);
  const z = Math.max(10, Math.min(500, Number(s.zoom) || 100));
  root.style.setProperty('--zoom', String(z / 100));
}

function setSystemInfo(info) {
  system = { ...system, ...(info || {}) };
  applyTheme();
}

const THEME_KEYS = ['accentMode', 'accentColor', 'themeOverrides'];

export async function initTheme() {
  try {
    const info = await bridge.getSystemInfo();
    if (info) system = { ...system, ...info };
  } catch { /* defaults */ }
  applyTheme();
  applyEditorVars();
  bridge.onSystemThemeChanged?.(setSystemInfo);
  // Paper is white: printed with the default light colors, whatever the theme on screen (app.css, @media print).
  window.addEventListener('beforeprint', () => {
    for (const p of appliedVars) root.style.removeProperty(p);
    root.dataset.theme = 'light';
  });
  window.addEventListener('afterprint', applyTheme);
  // Accent / detailed colors (this window or another one): applied live. The 'theme' key is applied by app.js.
  onSettingsChange((_s, changed) => {
    if (changed && THEME_KEYS.some((k) => k in changed) && !('theme' in changed)) applyTheme();
  });
  // Development only (mock bridge, headless checks): simulate a Windows accent / theme change.
  if (!bridge.isElectron) window.__carnetTheme = { setSystemInfo, accentShades, tokenState, themeVarsFor };
}
