// Shared app-shell state: the list of tabs, the active tab, UI service instances and a tiny event bus.
//
// Tab = { id, path|null, title, kind 'text'|'carnet', mode 'plain'|'rich', encoding, eol, bom, dirty,
//         editor|null, large: { textarea, savedText }|null, host (HTMLElement), mtimeMs, scroll: {top,left},
//         savedDoc (PM Node), savedMode, metaDirty, meta (carnet meta), missing }
//
// Events:
//   'tabs'      ()      tab list or order changed
//   'tab'       (tab)   a tab's title / dirty / path / kind changed
//   'docinfo'   (tab)   mode / encoding / eol changed
//   'active'    (tab)   active tab changed
//   'content'   (tab)   document or selection changed (status bar, toolbar, session)
//   'view'      ()      settings view opened / closed

export const state = {
  tabs: [],
  activeId: null,
  settingsOpen: false,
};

/** Instances created by app.js; other shell modules read them lazily (may be null). */
export const services = {
  toolbar: null,
  outline: null,
  findbar: null,
  statusbar: null,
  tabstrip: null,
  menus: null,
  settingsView: null,
};

const listeners = new Map();

export function on(evt, cb) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(cb);
  return () => listeners.get(evt)?.delete(cb);
}

export function emit(evt, ...args) {
  const set = listeners.get(evt);
  if (!set) return;
  for (const cb of [...set]) {
    try { cb(...args); } catch (err) { console.error(`[carnet] listener "${evt}" failed`, err); }
  }
}

export function getTab(id) {
  return state.tabs.find((t) => t.id === id) || null;
}

export function activeTab() {
  return getTab(state.activeId);
}

/** The TipTap editor of the active tab, or null (large-file tab, no tab, destroyed editor). */
export function getEditor() {
  const t = activeTab();
  const ed = t?.editor;
  return ed && !ed.isDestroyed ? ed : null;
}

let seq = 0;
export function nextTabId() {
  seq += 1;
  return `t${Date.now().toString(36)}${seq}`;
}
