// Single access point to the OS. In Electron, `window.carnet` is provided by the preload script.
// In a plain browser (used for UI testing), a mock implementation is used instead.
import { t, onLanguageChange } from './i18n.js';

function createMockBridge() {
  const store = (k) => `carnet:${k}`;
  const listeners = { open: [], theme: [], close: [], menu: [] };
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  mq?.addEventListener?.('change', () =>
    listeners.theme.forEach((cb) => cb({ shouldUseDarkColors: mq.matches, accentColor: '#005fb8' })));

  const pickFile = () =>
    new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = '.txt,.carnet,.md,*/*';
      input.onchange = async () => {
        const out = [];
        for (const f of input.files) {
          const content = (await f.text()).replace(/\r\n?/g, '\n');
          out.push({
            path: `C:\\Mock\\${f.name}`, name: f.name, content, encoding: 'utf8', bom: false,
            eol: 'crlf', size: f.size, mtimeMs: f.lastModified,
            kind: f.name.toLowerCase().endsWith('.carnet') ? 'carnet' : 'text', tooLarge: f.size > 3 * 1024 * 1024,
          });
        }
        resolve(out);
      };
      input.click();
    });

  const KNOWN = { 'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'github.com': 'GitHub', 'wikipedia.org': 'Wikipédia' };

  return {
    isElectron: false,
    async getInitialFiles() { return []; },
    onOpenFiles(cb) { listeners.open.push(cb); return () => {}; },
    openFileDialog: pickFile,
    async readFile(path) { throw new Error(t('Lecture impossible dans le navigateur : {path}', { path })); },
    async saveFile({ path, content }) {
      localStorage.setItem(store(`file:${path}`), content);
      return { ok: true, path, mtimeMs: Date.now() };
    },
    async saveFileDialog({ defaultPath, kind }) {
      const ext = { carnet: '.carnet', markdown: '.md' }[kind] ?? '.txt';
      const base = (defaultPath || t('Sans titre')).replace(/\.[^.\\/]+$/, '');
      return `C:\\Mock\\${base.split(/[\\/]/).pop()}${ext}`;
    },
    async openExternal(url) { window.open(url, '_blank', 'noopener'); return { ok: true }; },
    async openPath(path) { console.info('[mock] openPath', path); return { ok: true }; },
    async showInFolder(path) { console.info('[mock] showInFolder', path); return { ok: true }; },
    async pathInfo(path) { return { exists: /^[a-z]:\\/i.test(path), isDir: !/\.[a-z0-9]{1,8}$/i.test(path), size: 0, mtimeMs: 0 }; },
    async resolvePathCandidate(text) {
      const m = /^(?:[a-zA-Z]:\\|\\\\)[^\n"<>|*?]*?\.[A-Za-z0-9]{1,8}(?=\s|$|["»)\],;])/.exec(text)
        || /^(?:[a-zA-Z]:\\|\\\\)[^\s"<>|*?]*/.exec(text);
      return m ? { path: m[0], length: m[0].length } : null;
    },
    async getFileIcon() { return null; },
    async fetchLinkMeta(url) {
      try {
        const u = new URL(url);
        const host = u.hostname.replace(/^www\./, '');
        const known = Object.entries(KNOWN).find(([d]) => host === d || host.endsWith(`.${d}`))?.[1];
        const site = known === 'Wikipédia' ? t('Wikipédia') : known || host;
        if (site === 'YouTube' && /jNQXAC9IVRw/.test(url)) return { site, title: 'Me at the zoo', label: 'YouTube - Me at the zoo' };
        return { site, title: null, label: site };
      } catch { return { site: url, title: null, label: url }; }
    },
    async loadState(key) { try { return JSON.parse(localStorage.getItem(store(key))); } catch { return null; } },
    async saveState(key, value) {
      try { localStorage.setItem(store(key), JSON.stringify(value)); return true; } catch { return false; }
    },
    // Settings shared by every window: the patch is merged into the stored settings; the other windows of
    // the same origin hear it through the 'storage' event (they get only the keys that changed).
    async saveSettings(patch) {
      try {
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(store('settings'))); } catch { /* unreadable */ }
        const base = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
        localStorage.setItem(store('settings'), JSON.stringify({ ...base, ...patch }));
        return true;
      } catch { return false; }
    },
    onSettingsChanged(cb) {
      const onStorage = (e) => {
        if (e.key !== store('settings') || !e.newValue) return;
        let next; let prev;
        try { next = JSON.parse(e.newValue); prev = JSON.parse(e.oldValue || '{}') || {}; } catch { return; }
        if (!next || typeof next !== 'object') return;
        const patch = {};
        for (const [k, v] of Object.entries(next)) if (JSON.stringify(prev[k]) !== JSON.stringify(v)) patch[k] = v;
        if (Object.keys(patch).length) cb(patch);
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
    },
    async setTitle(title) { document.title = title; },
    async setTitleBarOverlay() {},
    async getSystemInfo() { return { accentColor: '#005fb8', shouldUseDarkColors: !!mq?.matches, platform: 'browser' }; },
    onSystemThemeChanged(cb) { listeners.theme.push(cb); return () => {}; },
    onCloseRequested(cb) { listeners.close.push(cb); return () => {}; },
    async confirmClose() { console.info('[mock] window closed'); },
    ackClose() {},
    reportStatus() {},
    onSessionFlush() { return () => {}; },
    async newWindow() { window.open(location.href, '_blank'); },
    async print() { window.print(); },
    onMenuCommand(cb) { listeners.menu.push(cb); return () => {}; },
    getPathForFile(file) { return file?.name ? `C:\\Mock\\${file.name}` : ''; },
    // Fake spell checker for the browser preview: words holding "zz" are misspelled.
    async spellCheck(_lang, words) { return words.filter((w) => w.includes('zz')); },
    async spellSuggest(_lang, word) { return [word.replace(/zz/g, 'z'), word.replace(/zz/g, '')]; },
    async addToDictionary() { return false; },
    // Icon files of the preview: window.__carnetIcons = { path: svg text }.
    async loadIcons(paths) { return paths.map((p) => (window.__carnetIcons?.[p] ? { svg: window.__carnetIcons[p] } : { error: 'missing' })); },
    async saveIcon() { return { canceled: true }; },
    onIconsChanged(cb) { window.__carnetIconsChanged = cb; return () => {}; },
    async updateGet() { return { status: 'unsupported' }; },
    async updateNotes() { return window.__carnetNotes || []; },
    onUpdateState(cb) { listeners.update = cb; window.__carnetUpdate = cb; return () => {}; },
    // UI language for main's native dialogs: nothing to tell in a browser.
    setLanguage() {},
  };
}

// Close requests from main carry a reason ('user' | 'quit' | 'session-end'). The app's close handler
// may ignore the payload, so the reason of the request being handled is kept here for session.js.
let lastCloseRequest = null;

/** Reason of the close request main has just sent (consumed once), or null for a close started by the user. */
export function takeCloseReason() {
  const r = lastCloseRequest;
  lastCloseRequest = null;
  return r && Date.now() - r.at < 2000 ? r.reason : null;
}

// ipcRenderer.invoke wraps an error thrown in main as "Error invoking remote method 'files:read': Error: <text>".
// Main's text is already user-facing (and in the UI language): give it back alone.
const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/;
function cleanIpcError(err) {
  const msg = err && typeof err.message === 'string' ? err.message : '';
  if (!IPC_ERROR_PREFIX.test(msg)) return err;
  const clean = new Error(msg.replace(IPC_ERROR_PREFIX, ''));
  clean.ipcMessage = msg;
  return clean;
}

function withCloseReason(raw) {
  return {
    ...raw,
    async readFile(path) {
      try { return await raw.readFile(path); } catch (err) { throw cleanIpcError(err); }
    },
    onCloseRequested(cb) {
      return raw.onCloseRequested((payload) => {
        const reason = payload && typeof payload.reason === 'string' ? payload.reason : null;
        lastCloseRequest = reason ? { reason, at: Date.now() } : null;
        cb(payload);
      });
    },
  };
}

export const bridge = withCloseReason(window.carnet ?? createMockBridge());

// Safety net: main follows every UI language change even if a caller forgets bridge.setLanguage (idempotent).
onLanguageChange((lang) => { try { bridge.setLanguage?.(lang); } catch { /* old preload */ } });
