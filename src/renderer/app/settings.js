// Settings store. Persistence through bridge.saveSettings(patch) (shared by every window).
import { bridge } from '../bridge.js';
import { IS_POSIX } from '../platform.js';

export const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system',            // 'system' | 'light' | 'dark'
  accentMode: 'carnet',       // 'carnet' (Carnet blue) | 'system' (Windows accent) | 'custom' (accentColor) — app/theme.js
  accentColor: null,          // '#rrggbb' used when accentMode is 'custom'
  // Detailed colors per theme: { light: { <token id>: '#rrggbb' }, dark: { … } } (ids: THEME_TOKENS in app/theme.js)
  themeOverrides: Object.freeze({ light: Object.freeze({}), dark: Object.freeze({}) }),
  language: 'fr',             // UI language: 'fr' | 'en' (src/renderer/i18n.js). First launch: main.js saves Windows' one
  titleCase: true,            // English interface: "Save As…" instead of "Save as…" (src/renderer/titleCase.js)
  fontFamily: IS_POSIX ? 'system-ui' : 'Segoe UI Variable Text',
  fontSize: 11,               // points (like Notepad); CSS px = pt * 4 / 3
  zoom: 100,                  // percent, 10..500
  wordWrap: true,
  statusBar: true,
  outline: false,             // "Plan" side panel visible
  markdownShortcuts: true,    // typing **x**, # … converts automatically (rich docs)
  markdownFormatted: true,    // `.md` files open with their formatting (false: their source text)
  fetchLinkTitles: true,      // fetch page titles for URL buttons (network)
  restoreSession: true,       // keep tabs (including unsaved ones) between launches
  askBeforeRich: true,        // confirmation dialog before a plain document gets formatting
  spellcheck: true,
  searchUnfold: true,         // searching unfolds the groups, dividers and code blocks holding the result
  autoUpdateCheck: true,      // ask GitHub for a newer version at startup (src/main/updater.js)
  showSpoilers: false,        // reveal all ||hidden|| text
  customIcons: Object.freeze({}), // { <icon name> (24 px) or <icon name>@16: path of the user's SVG or PNG file } — app/customIcons.js
  rememberRecent: true,       // off: "Fichiers récents" is hidden, its list emptied and nothing is added to it
  recentFiles: [],            // most recent first, max 15 absolute paths
});

let current = { ...DEFAULT_SETTINGS };
const listeners = new Set();
let saveTimer = null;
let pendingPatch = {};   // keys changed in this window and not written yet

// Several windows share one settings file. Each window writes only the keys it changed (main merges them
// into the file, so a window never writes back another window's stale values), and main sends every change
// to the other windows, which apply it live without saving it again.
// Window-local keys are still saved (the next launch uses the last value) but are not pushed to the
// other open windows: zooming one window must not zoom the others.
const WINDOW_LOCAL_KEYS = new Set(['zoom']);

function notify(changed) {
  current = { ...current };
  listeners.forEach((cb) => { try { cb(current, changed); } catch (err) { console.error(err); } });
}

async function writePatch(patch) {
  if (!Object.keys(patch).length) return;
  try {
    if (bridge.saveSettings) { await bridge.saveSettings(patch); return; }
    // Older preload: read-merge-write keeps the keys other windows changed.
    const saved = await bridge.loadState('settings');
    const base = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    await bridge.saveState('settings', { ...base, ...patch });
  } catch (err) {
    console.warn('settings save failed', err);
  }
}

function flushSettings() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const patch = pendingPatch;
  pendingPatch = {};
  return writePatch(patch);
}

/** Changes made by another window (already saved by it): applied here, never saved again. */
function applyRemoteSettings(patch) {
  if (!patch || typeof patch !== 'object') return;
  const changed = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS) || WINDOW_LOCAL_KEYS.has(k)) continue;
    delete pendingPatch[k]; // the other window's value is the newer one
    if (JSON.stringify(current[k]) !== JSON.stringify(v)) { current[k] = v; changed[k] = v; }
  }
  if (Object.keys(changed).length) notify(changed);
}

export async function loadSettings() {
  try {
    const saved = await bridge.loadState('settings');
    if (saved && typeof saved === 'object') {
      for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in saved) current[k] = saved[k];
    }
  } catch (err) {
    console.warn('settings load failed', err);
  }
  try { bridge.onSettingsChanged?.(applyRemoteSettings); } catch (err) { console.warn('settings sync unavailable', err); }
  // A change made just before the window closes is still written.
  window.addEventListener('pagehide', () => { if (saveTimer) flushSettings(); });
  return current;
}

export function getSettings() { return current; }
export function getSetting(key) { return current[key]; }

/** setSetting('zoom', 120) or setSetting({ zoom: 120, wordWrap: false }) */
export function setSetting(keyOrPatch, value) {
  const patch = typeof keyOrPatch === 'string' ? { [keyOrPatch]: value } : keyOrPatch;
  const changed = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    if (JSON.stringify(current[k]) !== JSON.stringify(v)) { current[k] = v; changed[k] = v; }
  }
  if (!Object.keys(changed).length) return;
  Object.assign(pendingPatch, changed);
  notify(changed);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSettings, 300);
}

/** cb(settings, changedPatch); returns unsubscribe */
export function onSettingsChange(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function addRecentFile(path) {
  if (!path || !getSetting('rememberRecent')) return;
  const list = [path, ...getSetting('recentFiles').filter((p) => p.toLowerCase() !== path.toLowerCase())].slice(0, 15);
  setSetting('recentFiles', list);
}
