// Session persistence (restore tabs between launches, including unsaved ones) and window closing.
import { bridge, takeCloseReason } from '../bridge.js';
import { textToDocJSON, parseCarnet } from '../editor/serialize.js';
import { getCarnetSchema } from '../editor/createEditor.js';
import { toast } from '../ui/dialogs.js';
import { getSetting } from './settings.js';
import { state, on } from './state.js';
import * as docs from './documents.js';
import { debounce, extname } from './util.js';
import { t } from '../i18n.js';

const SESSION_VERSION = 1;
const MAX_CACHED_TEXT = 3 * 1024 * 1024;
const READ_TIMEOUT = 4000;       // restore: slower files (offline drive, sleeping NAS) are restored later
const PATH_CHECK_TIMEOUT = 1500; // close: existence check of clean files

/**
 * Every window has its own session slot, given by main in the query string: 'session' for the
 * primary window, 'session-<n>' for the others ("Nouvelle fenêtre"). A window without a slot
 * (old `?secondary=1` URL, browser mock) neither restores nor writes a session.
 */
const SESSION_KEY_RE = /^session(-\d{1,4})?$/;
export const sessionKey = (() => {
  try {
    const q = new URLSearchParams(location.search);
    const k = q.get('session');
    if (k && SESSION_KEY_RE.test(k)) return k;
    if (q.get('secondary') === '1' || q.has('new') || location.hash === '#new') return null;
  } catch { /* default slot */ }
  return 'session';
})();
export const isSessionWindow = sessionKey !== null;
const isPrimary = sessionKey === 'session';

function sessionEnabled() {
  return isSessionWindow && getSetting('restoreSession') !== false;
}

/**
 * Whether closing keeps the tabs in the session instead of asking. The primary window always does
 * (when the setting is on); secondary windows only when the whole app ends (quit, logoff, shutdown):
 * a secondary window closed by the user asks like Notepad and clears its slot.
 */
function keepOnClose(reason) {
  return sessionEnabled() && (isPrimary || reason === 'quit' || reason === 'session-end');
}

/** Content that only exists in this window (unsaved edits, or a file deleted from disk). */
const atRisk = (tab) => tab.dirty || tab.missing;

function docJSON(tab) {
  if (tab.jsonCache && tab.jsonCache.version === tab.docVersion && tab.jsonCache.editor === tab.editor) return tab.jsonCache.json;
  const json = tab.editor.getJSON();
  tab.jsonCache = { version: tab.docVersion, editor: tab.editor, json };
  return json;
}

/** True when the tab content can be stored in the session (so closing does not need to ask). */
export function canCache(tab) {
  if (!tab.large) return true;
  return tab.large.textarea.value.length <= MAX_CACHED_TEXT;
}

function snapshotTab(tab, { discard = false } = {}) {
  if (discard && !tab.path) return null;
  // A clean tab whose file vanished is the only remaining copy: cache it like a dirty one.
  const dirty = atRisk(tab) && !discard;
  const entry = {
    path: tab.path,
    title: tab.title,
    kind: tab.kind,
    mode: discard ? tab.savedMode : tab.mode,
    savedMode: tab.savedMode,
    encoding: tab.encoding,
    eol: tab.eol,
    bom: tab.bom,
    spellLang: tab.spellLang || undefined,
    dirty,
    metaDirty: dirty && tab.metaDirty,
    mtimeMs: tab.mtimeMs,
    scroll: tab.host && !tab.host.hidden ? { top: tab.host.scrollTop, left: tab.host.scrollLeft } : tab.scroll,
    large: !!tab.large,
  };
  if (tab.large) {
    const ta = tab.large.textarea;
    entry.selection = { anchor: ta.selectionStart, head: ta.selectionEnd };
    if ((dirty || !tab.path) && ta.value.length <= MAX_CACHED_TEXT) entry.text = ta.value;
  } else if (tab.editor && !tab.editor.isDestroyed) {
    const { anchor, head } = tab.editor.state.selection;
    entry.selection = { anchor, head };
    if (dirty || !tab.path) entry.doc = docJSON(tab);
  }
  if (!entry.path && !entry.doc && entry.text === undefined) return null;
  if (entry.doc && typeof tab.mdDisk === 'string') {
    entry.mdDisk = tab.mdDisk;
    if (tab.md) entry.mdSource = tab.md.source; // text the formatted draft was made from
  }
  return entry;
}

/** Entries of the stored session not restored yet: kept verbatim so an early close never drops them. */
let pendingEntries = [];
let snapshotReady = null;

function buildSnapshot(opts = {}) {
  const tabs = [];
  let activeIndex = 0;
  for (const tab of state.tabs) {
    const e = snapshotTab(tab, { discard: opts.discardIds?.has(tab.id) });
    if (!e) continue;
    if (tab.id === state.activeId) activeIndex = tabs.length;
    tabs.push(e);
  }
  for (const p of pendingEntries) tabs.push(p.entry);
  return { version: SESSION_VERSION, savedAt: Date.now(), activeIndex, tabs };
}

let finalized = false;
let lastSaveFailed = false;

/**
 * Writes this window's session slot now. Resolves true when the write succeeded (or there was
 * nothing to write), false when it failed. `clear: true` empties the slot.
 */
export async function saveSessionNow(opts = {}) {
  scheduleSave.cancel();
  if (!isSessionWindow || finalized) return true;
  // Never overwrite the stored session before it has been read (close during startup).
  if (snapshotReady) await snapshotReady;
  if (finalized) return true;
  let ok = false;
  try {
    const value = opts.clear || !sessionEnabled() ? null : buildSnapshot(opts);
    ok = (await bridge.saveState(sessionKey, value)) === true;
  } catch (err) {
    console.warn('[carnet] session save failed', err);
    ok = false;
  }
  lastSaveFailed = !ok;
  reportStatus();
  return ok;
}

let failureShown = false;
async function backgroundSave() {
  const ok = await saveSessionNow();
  if (ok) { failureShown = false; return; }
  if (failureShown || !state.tabs.some(atRisk)) return;
  failureShown = true;
  toast(t("La session n'a pas pu être enregistrée : vos documents non enregistrés ne seront pas conservés si Carnet se ferme. Enregistrez-les."), { kind: 'error', timeout: 10000 });
}

const SAVE_DELAY = 1500;
const MAX_WAIT = 10000; // continuous typing still saves at least every 10 s
let firstPending = 0;
const debounced = debounce(() => { firstPending = 0; backgroundSave(); }, SAVE_DELAY);
const scheduleSave = Object.assign(() => {
  const now = Date.now();
  if (!firstPending) firstPending = now;
  if (now - firstPending >= MAX_WAIT) { firstPending = 0; debounced.cancel(); backgroundSave(); return; }
  debounced();
}, { cancel: () => { firstPending = 0; debounced.cancel(); } });

// Main needs to know, synchronously at logoff/shutdown, whether this window holds content that the
// session cannot keep (it then blocks the shutdown and asks), and whether a crash reload can recover it.
let lastStatus = '';
const reportStatus = debounce(() => {
  if (!bridge.reportStatus) return;
  const enabled = sessionEnabled() && !lastSaveFailed;
  const status = {
    mustAsk: state.tabs.some((t) => atRisk(t) && (!enabled || !canCache(t))),
    persisted: enabled,
  };
  const key = JSON.stringify(status);
  if (key === lastStatus) return;
  lastStatus = key;
  try { bridge.reportStatus(status); } catch { /* ignore */ }
}, 200);

let restoring = false;
let watching = false;

/** Subscribes to state events so the session is saved (debounced) after every change. */
export function watchSession() {
  if (watching) return;
  watching = true;
  const kick = () => {
    reportStatus();
    if (!restoring && sessionEnabled()) scheduleSave();
  };
  for (const evt of ['tabs', 'tab', 'docinfo', 'active', 'changed', 'content', 'scroll']) on(evt, kick);
  // Logoff / shutdown: main asks every window to write its session immediately.
  bridge.onSessionFlush?.(() => { if (sessionEnabled()) saveSessionNow(); });
  reportStatus();
}

// ---------------------------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------------------------

function cleanJSONFromFile(fd, mode) {
  if (!fd || typeof fd.content !== 'string') return null;
  try {
    if (fd.kind === 'carnet' || extname(fd.path) === '.carnet') return parseCarnet(fd.content, getCarnetSchema()).doc;
    if (fd.tooLarge) return null;
    if (mode === 'rich' && docs.isMarkdownPath(fd.path)) return docs.formattedMarkdown(fd.content, fd.path)?.content ?? null;
    return textToDocJSON(fd.content);
  } catch { return null; }
}

const TIMED_OUT = Symbol('timeout');
function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), Math.max(0, ms));
    promise.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}

/** Reads an entry's file. Resolves to the FileData, or null when it is missing / unreadable. */
function readEntryFile(entry) {
  if (!entry.path) return Promise.resolve(null);
  return Promise.resolve().then(() => bridge.readFile(entry.path)).catch(() => null);
}

const hasCache = (entry) => entry.doc != null || typeof entry.text === 'string';

/**
 * Rebuilds a tab from a session entry and the current file (`fd`, null when it could not be read).
 * `unknown`: the read timed out, so the file state is unknown (not treated as missing).
 * Returns { tab, diskChanged } or null.
 */
function restoreEntry(entry, fd, { unknown = false } = {}) {
  // Clean file: re-read from disk.
  if (entry.path && fd && !entry.dirty) {
    const tab = docs.tabFromFileData(fd, { view: entry.kind === 'markdown' ? entry.mode : undefined });
    if (entry.spellLang) docs.setDocumentLanguage(tab, entry.spellLang);
    return { tab, diskChanged: false };
  }
  if (!hasCache(entry)) {
    if (entry.path && fd) return { tab: docs.tabFromFileData(fd), diskChanged: false };
    return null; // missing file with nothing cached: drop
  }

  const unreachable = !!entry.path && !fd;
  // The file changed on disk since the draft was cached: keep the draft's baseline mtime so the
  // external change is reported (checkDiskChanges) instead of being silently overwritten later.
  const diskChanged = !!(entry.dirty && fd && entry.mtimeMs && fd.mtimeMs && Math.abs(fd.mtimeMs - entry.mtimeMs) > 1);
  const fileIsCarnet = fd ? (fd.kind === 'carnet' || extname(fd.path) === '.carnet') : entry.kind === 'carnet';
  // A draft of a `.txt` or `.carnet` file never becomes one, whatever its mode.
  const isMd = entry.kind !== 'carnet' && typeof entry.text !== 'string' && !!entry.path && docs.isMarkdownPath(entry.path)
    && (entry.kind === 'markdown' || entry.mode !== 'rich');
  const mdDisk = isMd ? fd?.content ?? entry.mdDisk : undefined;
  const mdSource = entry.mdSource ?? entry.mdDisk ?? mdDisk;
  const common = {
    path: entry.path || null,
    title: entry.title,
    kind: entry.kind === 'carnet' ? 'carnet' : isMd ? 'markdown' : 'text',
    encoding: entry.encoding,
    eol: entry.eol,
    bom: entry.bom,
    mtimeMs: (fd && !diskChanged ? fd.mtimeMs : entry.mtimeMs) || 0,
    metaDirty: !!entry.metaDirty,
    spellLang: entry.spellLang,
  };
  let tab;
  if (typeof entry.text === 'string') {
    tab = docs.createTab({
      ...common, mode: 'plain', largeText: entry.text,
      savedText: fd && typeof fd.content === 'string' ? fd.content : undefined,
      forceDirty: !!entry.dirty || unreachable,
    });
    // No readable file: the cached text is the only copy, so the tab stays dirty.
    if (unreachable) tab.large.savedText = null;
  } else {
    const savedContent = fd ? cleanJSONFromFile(fd, isMd ? entry.mode : null) : null;
    tab = docs.createTab({
      ...common,
      mode: entry.mode === 'rich' ? 'rich' : 'plain',
      content: entry.doc,
      mdDisk,
      markdown: isMd && entry.mode === 'rich' && typeof mdSource === 'string' ? docs.formattedMarkdown(mdSource, entry.path)?.markdown : undefined,
      savedContent: entry.path ? savedContent : null,
      savedMode: isMd ? entry.mode : fd ? (fileIsCarnet ? 'rich' : 'plain') : (entry.savedMode || entry.mode),
      forceDirty: (!!entry.dirty || unreachable) && !(entry.path && savedContent),
    });
  }
  if (unreachable && !unknown) tab.missing = true;
  docs.recomputeDirty(tab);
  return { tab, diskChanged };
}

function applyViewState(tab, entry) {
  if (entry.scroll && typeof entry.scroll.top === 'number') tab.scroll = { top: entry.scroll.top || 0, left: entry.scroll.left || 0 };
  const sel = entry.selection;
  if (!sel) return;
  try {
    if (tab.large) {
      const len = tab.large.textarea.value.length;
      const a = Math.min(sel.anchor ?? 0, len);
      const b = Math.min(sel.head ?? 0, len);
      tab.large.textarea.setSelectionRange(Math.min(a, b), Math.max(a, b));
    } else if (tab.editor) {
      const max = tab.editor.state.doc.content.size;
      const clamp = (n) => Math.max(0, Math.min(Number(n) || 0, max));
      tab.editor.commands.setTextSelection({ from: clamp(sel.anchor), to: clamp(sel.head) });
    }
  } catch { /* invalid position */ }
}

function dropPending(item) {
  pendingEntries = pendingEntries.filter((p) => p !== item);
}

/** Builds and inserts the tab of a pending entry. Returns { tab, diskChanged } or null. */
function restoreItem(item, fd, opts) {
  dropPending(item);
  let res = null;
  try { res = restoreEntry(item.entry, fd, opts); } catch (err) {
    console.warn('[carnet] tab restore failed', err);
    const e = item.entry;
    const name = (!e.path && e.title === docs.UNTITLED ? t(docs.UNTITLED) : e.title) || e.path || t('document');
    toast(t('Impossible de restaurer « {name} » : {error}', { name, error: err?.message || err }), { kind: 'error', timeout: 8000 });
  }
  if (!res) return null;
  if (res.tab.path && docs.findTabByPath(res.tab.path)) { docs.destroyTab(res.tab); return null; }
  docs.insertTab(res.tab, { activate: false });
  applyViewState(res.tab, item.entry);
  return res;
}

/** Restores the previous session. Resolves true if at least one tab was restored. */
export async function restoreSession() {
  if (!sessionEnabled()) return false;
  snapshotReady = (async () => {
    let snap = null;
    try { snap = await bridge.loadState(sessionKey); } catch { snap = null; }
    if (snap && Array.isArray(snap.tabs)) {
      pendingEntries = snap.tabs.filter((e) => e && typeof e === 'object').map((entry, i) => ({ entry, i }));
    }
    return snap;
  })();
  const snap = await snapshotReady;
  if (!pendingEntries.length) return false;
  restoring = true;
  let diskChanged = false;
  try {
    const items = [...pendingEntries];
    // All files are read in parallel; files still unread at the deadline do not block the window.
    const reads = items.map((item) => readEntryFile(item.entry));
    const deadline = Date.now() + READ_TIMEOUT;
    const restored = [];
    for (const [k, item] of items.entries()) {
      if (finalized) return restored.length > 0; // window closing: the rest stays in pendingEntries
      const fd = await withTimeout(reads[k], deadline - Date.now(), TIMED_OUT);
      if (finalized) return restored.length > 0;
      if (fd === TIMED_OUT) {
        if (!hasCache(item.entry)) {
          // Clean file on a slow drive: insert its tab when (if) the read completes.
          reads[k].then((late) => {
            if (finalized || !pendingEntries.includes(item)) return;
            restoreItem(item, late);
          });
          continue;
        }
        const res = restoreItem(item, null, { unknown: true });
        if (res) restored.push({ tab: res.tab, i: item.i });
        continue;
      }
      const res = restoreItem(item, fd);
      if (!res) continue;
      if (res.diskChanged) diskChanged = true;
      restored.push({ tab: res.tab, i: item.i });
    }
    if (!restored.length) return false;
    const wanted = restored.find((r) => r.i === snap.activeIndex) || restored[restored.length - 1];
    docs.activateTab(wanted.tab.id);
    return true;
  } finally {
    restoring = false;
    // Drafts whose file was changed by another program meanwhile: report it now (existing warning).
    if (diskChanged && !finalized) setTimeout(() => { docs.checkDiskChanges(); }, 0);
  }
}

// ---------------------------------------------------------------------------------------------
// Closing the window
// ---------------------------------------------------------------------------------------------

let closing = false;

/** Marks clean tabs whose file no longer exists (deleted / moved while Carnet was in the background). */
async function detectMissingFiles() {
  const tabs = state.tabs.filter((t) => t.path && !t.dirty && !t.missing && !t.saving);
  await Promise.all(tabs.map(async (t) => {
    const probe = Promise.resolve().then(() => bridge.pathInfo(t.path));
    const info = await withTimeout(probe, PATH_CHECK_TIMEOUT, null);
    if (info && info.exists === false && state.tabs.includes(t)) { t.missing = true; docs.recomputeDirty(t); }
  }));
}

/** Asks save / discard / cancel for every tab matching `pred`. Resolves false when cancelled. */
async function promptTabs(pred, discardIds) {
  for (const tab of [...state.tabs]) {
    if (!state.tabs.includes(tab) || discardIds.has(tab.id) || !pred(tab)) continue;
    docs.activateTab(tab.id, { focus: false });
    const r = await docs.askSaveChanges(tab);
    if (r === 'cancel') return false;
    if (r === 'save' && !(await docs.saveTab(tab))) return false;
    if (r === 'discard') discardIds.add(tab.id);
  }
  return true;
}

/**
 * Window close (X button, Ctrl+Maj+W, Quitter, app quit, logoff). Asks about unsaved changes when needed.
 * `reason`: 'user' | 'quit' | 'session-end' (main passes it with its close request).
 */
export async function requestWindowClose({ reason } = {}) {
  const why = (typeof reason === 'string' && reason) || takeCloseReason?.() || 'user';
  // Tells main the window is alive and handling the request (cancels its "ne répond pas" timer).
  try { bridge.ackClose?.(); } catch { /* ignore */ }
  if (closing) return false;
  closing = true;
  try {
    if (snapshotReady) await snapshotReady;
    await detectMissingFiles();
    const keep = keepOnClose(why);
    const discardIds = new Set();
    if (!(await promptTabs((t) => atRisk(t) && !(keep && canCache(t)), discardIds))) return false;
    let ok = await saveSessionNow({ discardIds, clear: !keep });
    if (keep && !ok && state.tabs.some((t) => atRisk(t) && !discardIds.has(t.id))) {
      // The session cannot hold the unsaved documents: do not close silently, ask for each one.
      toast(t("La session n'a pas pu être enregistrée. Enregistrez vos documents avant de fermer Carnet."), { kind: 'error', timeout: 10000 });
      if (!(await promptTabs((t) => atRisk(t), discardIds))) return false;
      ok = await saveSessionNow({ discardIds }); // best effort (keeps the tab list)
    }
    await finalizeClose({ keepSession: keep && ok });
    return true;
  } finally {
    closing = false;
  }
}

/** Last tab closed: the window closes too (like Notepad). */
export async function closeWindowWhenEmpty() {
  if (closing) return;
  if (snapshotReady) await snapshotReady;
  // A secondary window clears its slot, unless tabs are still being restored into it.
  const keep = sessionEnabled() && (isPrimary || pendingEntries.length > 0);
  const ok = await saveSessionNow({ clear: !keep });
  await finalizeClose({ keepSession: keep && ok });
}

/** After the final session write nothing else may overwrite it (beforeunload, pending debounce). */
async function finalizeClose({ keepSession = false } = {}) {
  finalized = true;
  reportStatus.cancel();
  try {
    await bridge.confirmClose({ keepSession });
  } finally {
    // In a plain browser (mock bridge) the page stays open: keep the session alive.
    if (!bridge.isElectron) finalized = false;
  }
}
