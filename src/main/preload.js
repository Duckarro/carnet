// Preload: exposes a narrow, promise-based API to the renderer as window.carnet.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (ch, ...args) => ipcRenderer.invoke(ch, ...args);
const on = (ch, cb) => {
  const listener = (_e, payload) => cb(payload);
  ipcRenderer.on(ch, listener);
  return () => ipcRenderer.removeListener(ch, listener);
};

// Close handshake: if the interface failed to start before registering its close handler, no
// document exists yet, so a close request is confirmed directly (the window would never close).
let closeHandlers = 0;
ipcRenderer.on('window:closeRequested', () => {
  if (closeHandlers === 0) invoke('window:confirmClose', { keepSession: true }).catch(() => {});
});
const onCloseRequested = (cb) => {
  closeHandlers += 1;
  const off = on('window:closeRequested', cb);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    closeHandlers -= 1;
    off();
  };
};

contextBridge.exposeInMainWorld('carnet', {
  isElectron: true,
  getInitialFiles: () => invoke('files:initial'),
  onOpenFiles: (cb) => on('files:open', cb),
  openFileDialog: () => invoke('files:openDialog'),
  readFile: (path) => invoke('files:read', path),
  saveFile: (opts) => invoke('files:save', opts),
  saveFileDialog: (opts) => invoke('files:saveDialog', opts),
  openExternal: (url) => invoke('shell:openExternal', url),
  openPath: (path) => invoke('shell:openPath', path),
  showInFolder: (path) => invoke('shell:showInFolder', path),
  pathInfo: (path) => invoke('paths:info', path),
  resolvePathCandidate: (text) => invoke('paths:resolveCandidate', text),
  getFileIcon: (path) => invoke('paths:icon', path),
  fetchLinkMeta: (url, opts) => invoke('links:meta', url, opts || {}),
  loadState: (key) => invoke('state:load', key),
  saveState: (key, value) => invoke('state:save', key, value),
  // Settings shared by all windows: only the changed keys are sent (main merges them into the file and
  // forwards them to the other windows through onSettingsChanged).
  saveSettings: (patch) => invoke('settings:save', patch),
  onSettingsChanged: (cb) => on('settings:changed', cb),
  setTitle: (title) => invoke('window:setTitle', title),
  setTitleBarOverlay: (opts) => invoke('window:setTitleBarOverlay', opts),
  getSystemInfo: () => invoke('system:info'),
  onSystemThemeChanged: (cb) => on('system:themeChanged', cb),
  onCloseRequested,
  confirmClose: (opts) => invoke('window:confirmClose', opts && typeof opts === 'object' ? { keepSession: !!opts.keepSession } : {}),
  ackClose: () => ipcRenderer.send('window:closeAck'),
  reportStatus: (status) => ipcRenderer.send('window:status', {
    mustAsk: !!(status && status.mustAsk), persisted: !!(status && status.persisted),
  }),
  onSessionFlush: (cb) => on('session:flush', cb),
  newWindow: () => invoke('window:new'),
  print: () => invoke('window:print'),
  onMenuCommand: (cb) => on('menu:command', cb),
  getPathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  // Spell checking (src/main/spell.js). spellCheck → the misspelled words of the list (null: unavailable).
  spellCheck: (lang, words) => invoke('spell:check', String(lang ?? ''), Array.isArray(words) ? words.map(String) : []),
  spellSuggest: (lang, word) => invoke('spell:suggest', String(lang ?? ''), String(word ?? '')),
  addToDictionary: (word) => invoke('spell:addWord', String(word ?? '')),
  // The user's own icons (src/main/icons.js): paths → [{ svg } | { png } | { error }].
  loadIcons: (paths) => invoke('icons:load', Array.isArray(paths) ? paths.map(String) : []),
  saveIcon: (icon) => invoke('icons:save', icon), // { name, folder, source, png, svg } → { path } | { canceled } | { error }
  onIconsChanged: (cb) => on('icons:changed', () => cb()),
  // Updates (src/main/updater.js): state { status, version?, percent? }.
  updateGet: () => invoke('update:get'),
  updateNotes: () => invoke('update:notes'), // [{ version, html }] of the versions not installed yet
  updateCheck: () => invoke('update:check'),
  updateDownload: () => invoke('update:download'),
  updateInstall: () => invoke('update:install'),
  onUpdateState: (cb) => on('update:state', cb),
  // UI language ('fr' | 'en'), fire and forget: main's native dialogs and error texts follow it.
  setLanguage: (lang) => ipcRenderer.send('app:setLanguage', String(lang ?? '')),
});
