'use strict';
// Carnet — Electron main process: single instance, windows (Mica, title bar overlay), command line,
// close flow, system theme, permissions and IPC wiring.

const {
  app, BrowserWindow, ipcMain, nativeTheme, systemPreferences, session, screen, Menu, dialog, net, shell, utilityProcess,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { fileURLToPath } = require('node:url');
const files = require('./files');
const paths = require('./paths');
const linkmeta = require('./linkmeta');
const i18n = require('./i18n');
const icons = require('./icons');
const spell = require('./spell');
const updater = require('./updater');
const packs = require('./packs');
const dictation = require('./dictation');
const writing = require('./writing');

const { t } = i18n;

const IS_MAC = process.platform === 'darwin';
const APP_ID = 'com.carnet.notepad';
const IS_DEV = !app.isPackaged;
const SMOKE_TEST = process.env.CARNET_SMOKE_TEST === '1';
const INDEX_HTML = path.join(__dirname, '..', '..', 'dist', 'index.html');
const PRELOAD = path.join(__dirname, 'preload.js');
const TITLE_BAR_HEIGHT = 40;
const MIN_WIDTH = 480;
const MIN_HEIGHT = 320;
const DEFAULT_WIDTH = 1000;
const DEFAULT_HEIGHT = 720;

if (SMOKE_TEST) {
  // Isolated profile so a smoke test never touches (or locks against) the user's real instance.
  app.setPath('userData', path.join(os.tmpdir(), `carnet-smoke-${process.pid}`));
}

app.setAppUserModelId(APP_ID);
app.enableSandbox();
Menu.setApplicationMenu(null); // no default menu (and none of its Ctrl+R / zoom accelerators)

/**
 * macOS always shows a menu bar, and copy / paste / quit only work through it. Carnet's own menus stay in its
 * window: this one holds what the system expects. ⌘ shortcuts reach the page first (app/shortcuts.js).
 */
function setMacMenu() {
  if (!IS_MAC) return;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Carnet', submenu: [
      { role: 'about', label: t('À propos de Carnet') },
      { type: 'separator' },
      { role: 'hide', label: t('Masquer Carnet') },
      { role: 'hideOthers', label: t('Masquer les autres') },
      { role: 'unhide', label: t('Tout afficher') },
      { type: 'separator' },
      { role: 'quit', label: t('Quitter Carnet') },
    ] },
    { label: t('Édition'), submenu: [
      { role: 'undo', label: t('Annuler la frappe') },
      { role: 'redo', label: t('Rétablir') },
      { type: 'separator' },
      { role: 'cut', label: t('Couper') },
      { role: 'copy', label: t('Copier') },
      { role: 'paste', label: t('Coller') },
      { role: 'selectAll', label: t('Tout sélectionner') },
    ] },
    { role: 'window', label: t('Fenêtre'), submenu: [
      { role: 'minimize', label: t('Placer dans le Dock') },
      { role: 'zoom', label: t('Réduire/Agrandir') },
      { role: 'togglefullscreen', label: t('Plein écran') },
      { type: 'separator' },
      { role: 'front', label: t('Tout ramener au premier plan') },
    ] },
  ]));
}

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

/** Extracts the file arguments from an argv array (Electron/Chromium switches and notepad.exe skipped). */
function fileArgsFrom(argv, isDefaultApp = !!process.defaultApp) {
  if (!Array.isArray(argv)) return [];
  let args = argv.slice(1).filter((a) => typeof a === 'string');
  if (isDefaultApp) {
    // `electron [switches] <appPath> [files]`: drop the app path.
    const idx = args.findIndex((a) => !a.startsWith('-'));
    if (idx !== -1) args.splice(idx, 1);
  }
  args = args
    .map((a) => a.trim().replace(/^"(.*)"$/, '$1'))
    .filter((a) => a && !a.startsWith('--') && !/^-[a-z]/i.test(a) && !/^\/(a|w|p|pt)$/i.test(a));
  // Launched through an IFEO "Debugger" redirect: argv = [Carnet.exe, "...\notepad.exe", file…]
  if (args.length && /(^|[\\/])notepad(\.exe)?$/i.test(args[0])) args.shift();
  return args;
}

function existsAsFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** Resolves the file arguments to absolute paths (handles unquoted paths containing spaces). */
function resolveFileArgs(args, cwd) {
  const base = cwd && path.isAbsolute(cwd) ? cwd : process.cwd();
  const toAbs = (a) => {
    if (/^file:\/\//i.test(a)) {
      try { return fileURLToPath(a); } catch { return null; }
    }
    // The literal path wins: `notes%OS%.txt` is a valid file name. %VAR% expansion is only used
    // when the literal path does not exist and the expanded one does (or, for a new file, only the
    // expanded folder exists: `carnet %TEMP%\nouveau.txt`).
    const literal = path.resolve(base, a);
    if (!/%[^%\\/]+%/.test(a) || fs.existsSync(literal)) return literal;
    const expanded = path.resolve(base, paths.expandEnv(a));
    if (fs.existsSync(expanded)) return expanded;
    const dirExists = (p) => { try { return fs.statSync(path.dirname(p)).isDirectory(); } catch { return false; } };
    return !dirExists(literal) && dirExists(expanded) ? expanded : literal;
  };
  const out = [];
  for (let i = 0; i < args.length;) {
    const single = toAbs(args[i]);
    if (single && fs.existsSync(single)) { out.push(single); i++; continue; }
    // `notepad C:\Mes documents\notes.txt` without quotes: join following tokens.
    let joined = null;
    for (let j = args.length; j > i + 1; j--) {
      const cand = toAbs(args.slice(i, j).join(' '));
      if (cand && existsAsFile(cand)) { joined = cand; i = j; break; }
    }
    if (joined) { out.push(joined); continue; }
    if (single) {
      // Like Notepad: "carnet notes" opens/creates notes.txt.
      out.push(path.extname(single) ? single : `${single}.txt`);
    }
    i++;
  }
  return [...new Map(out.map((p) => [process.platform === 'linux' ? p : p.toLowerCase(), p])).values()];
}

/** Reads the given paths for the renderer. Missing files become empty "new" documents. */
async function loadFileList(list, win) {
  const result = [];
  const errors = [];
  for (const p of list) {
    try {
      let st = null;
      try { st = fs.statSync(p); } catch { /* missing */ }
      if (!st) {
        result.push(files.newFileData(p));
      } else if (st.isDirectory()) {
        errors.push(t('Ce chemin désigne un dossier, pas un fichier : {path}', { path: p }));
      } else {
        result.push(await files.readTextFile(p));
        if (readSettingsSync().rememberRecent !== false) app.addRecentDocument(p);
      }
    } catch (err) {
      errors.push(err.carnetMessage || t('{error} : {path}', { error: files.frenchError(err), path: p }));
    }
  }
  if (errors.length) files.showErrorBox(win, t('Impossible d\'ouvrir certains fichiers'), errors.join('\n'));
  return result;
}

// ---------------------------------------------------------------------------------------------
// Window state
// ---------------------------------------------------------------------------------------------

const windowStateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function readWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(windowStateFile(), 'utf8'));
    const ok = ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(s[k]));
    return ok ? s : null;
  } catch {
    return null;
  }
}

function writeWindowState(win) {
  if (!win || win.isDestroyed() || SMOKE_TEST) return;
  try {
    const b = win.getNormalBounds();
    const state = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
    const file = windowStateFile();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  } catch { /* not critical */ }
}

/** Keeps saved bounds only if a usable part of the window (its title strip) is on a current display. */
function validateBounds(b) {
  if (!b) return null;
  const displays = screen.getAllDisplays();
  const maxW = Math.max(...displays.map((d) => d.workArea.width));
  const maxH = Math.max(...displays.map((d) => d.workArea.height));
  const width = Math.min(Math.max(Math.round(b.width), MIN_WIDTH), maxW);
  const height = Math.min(Math.max(Math.round(b.height), MIN_HEIGHT), maxH);
  const x = Math.round(b.x);
  const y = Math.round(b.y);
  const visible = displays.some(({ workArea: a }) => {
    const ix = Math.min(x + width, a.x + a.width) - Math.max(x, a.x);
    const titleVisible = y >= a.y - 8 && y + TITLE_BAR_HEIGHT <= a.y + a.height;
    return ix >= 120 && titleVisible;
  });
  return visible ? { x, y, width, height } : null;
}

function initialBounds(secondary) {
  if (secondary) {
    const ref = BrowserWindow.getFocusedWindow() || [...windows].pop();
    if (ref && !ref.isDestroyed()) {
      const b = ref.isMaximized() ? ref.getNormalBounds() : ref.getBounds();
      const cascaded = validateBounds({ ...b, x: b.x + 32, y: b.y + 32 });
      if (cascaded) return { bounds: cascaded, maximized: false };
      const a = screen.getDisplayMatching(b).workArea;
      return { bounds: { x: a.x + 24, y: a.y + 24, width: b.width, height: b.height }, maximized: false };
    }
  }
  const saved = readWindowState();
  const bounds = validateBounds(saved);
  if (bounds) return { bounds, maximized: !!saved.maximized };
  const size = saved ? { width: saved.width, height: saved.height } : {};
  const a = screen.getPrimaryDisplay().workArea;
  const width = Math.min(Math.max(size.width || DEFAULT_WIDTH, MIN_WIDTH), a.width);
  const height = Math.min(Math.max(size.height || DEFAULT_HEIGHT, MIN_HEIGHT), a.height);
  return {
    bounds: { width, height, x: Math.round(a.x + (a.width - width) / 2), y: Math.round(a.y + (a.height - height) / 2) },
    maximized: !!(saved && saved.maximized),
  };
}

// ---------------------------------------------------------------------------------------------
// System theme
// ---------------------------------------------------------------------------------------------

function accentColor() {
  try {
    const c = systemPreferences.getAccentColor();
    if (typeof c === 'string' && /^[0-9a-f]{6,8}$/i.test(c)) return `#${c.slice(0, 6).toLowerCase()}`;
  } catch { /* unsupported */ }
  return '#005fb8';
}

function systemInfo() {
  return { accentColor: accentColor(), shouldUseDarkColors: nativeTheme.shouldUseDarkColors, platform: process.platform };
}

const symbolColorFor = (dark) => (dark ? '#ffffff' : '#1b1b1b');

function supportsMica() {
  if (process.platform !== 'win32') return false;
  const build = Number((os.release().split('.')[2]) || 0);
  return build >= 22621;
}

let themeTimer = null;
function broadcastTheme() {
  clearTimeout(themeTimer);
  themeTimer = setTimeout(() => {
    const info = systemInfo();
    for (const win of windows) {
      if (!win.isDestroyed()) win.webContents.send('system:themeChanged', { shouldUseDarkColors: info.shouldUseDarkColors, accentColor: info.accentColor });
    }
  }, 80);
}

// ---------------------------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------------------------

const windows = new Set();
const pendingInitial = new Map(); // webContents id -> { paths: string[], consumed: boolean }
let lastFocused = null;

// ---------------------------------------------------------------------------------------------
// Session slots: every window persists its tabs under its own state key ('session' for the primary
// window, 'session-<n>' for the others). The keys of secondary windows that must be reopened at the
// next launch (app quit, logoff, crash…) are persisted in the 'windows' state key.
// ---------------------------------------------------------------------------------------------

const PRIMARY_SESSION = 'session';
const SESSION_KEY_RE = /^session(-\d{1,4})?$/;
const WINDOW_LIST_KEY = 'windows';
let secondaryKeys = [];
let secondaryKeysReady = Promise.resolve();
/** Last session value received per key whose write has not succeeded yet (rewritten at logoff). */
const pendingSessionWrites = new Map();

function loadSecondaryKeys() {
  secondaryKeysReady = files.readState(WINDOW_LIST_KEY).then((v) => {
    const list = v && Array.isArray(v.secondary) ? v.secondary : [];
    const valid = list.filter((k) => typeof k === 'string' && SESSION_KEY_RE.test(k) && k !== PRIMARY_SESSION);
    secondaryKeys = [...new Set([...valid, ...secondaryKeys])];
  }).catch(() => {});
  return secondaryKeysReady;
}

function persistSecondaryKeys() {
  if (SMOKE_TEST) return;
  files.writeState(WINDOW_LIST_KEY, { secondary: secondaryKeys });
}

function openSessionKeys() {
  return new Set([...windows].filter((w) => !w.isDestroyed()).map((w) => w.carnet.sessionKey));
}

function allocateSessionKey(secondary) {
  const used = openSessionKeys();
  if (!secondary && !used.has(PRIMARY_SESSION)) return PRIMARY_SESSION;
  for (let n = 2; n < 10000; n++) {
    const key = `session-${n}`;
    if (!used.has(key) && !secondaryKeys.includes(key)) return key;
  }
  return null;
}

/** Reopens the secondary windows of the previous run that still hold a session. */
async function restoreSecondaryWindows() {
  await secondaryKeysReady;
  const kept = new Set();
  for (const key of [...secondaryKeys]) {
    if (openSessionKeys().has(key)) { kept.add(key); continue; }
    const snap = await files.readState(key).catch(() => null);
    if (snap && Array.isArray(snap.tabs) && snap.tabs.length) {
      kept.add(key);
      createWindow({ secondary: true, sessionKey: key });
    }
  }
  const open = openSessionKeys();
  secondaryKeys = secondaryKeys.filter((k) => kept.has(k) || open.has(k));
  persistSecondaryKeys();
}

/** Logoff / shutdown: synchronously rewrites the session values whose async write is not done. */
function flushSessionsSync() {
  for (const [key, value] of pendingSessionWrites) {
    if (files.writeStateSync(key, value)) pendingSessionWrites.delete(key);
  }
  if (!SMOKE_TEST) files.writeStateSync(WINDOW_LIST_KEY, { secondary: secondaryKeys });
}

// ---------------------------------------------------------------------------------------------
// Close handshake: main asks the renderer (window:closeRequested), the renderer acknowledges at once
// (window:closeAck), then prompts / writes its session and calls window:confirmClose.
// ---------------------------------------------------------------------------------------------

const CLOSE_ACK_TIMEOUT = 8000;

function clearCloseTimer(win) {
  if (!win || win.isDestroyed() || !win.carnet) return;
  clearTimeout(win.carnet.closeTimer);
  win.carnet.closeTimer = null;
}

/** The renderer does not answer: let the user force the close or keep waiting. */
async function askForceClose(win) {
  if (win.isDestroyed() || win.carnet.forceDialog) return;
  win.carnet.forceDialog = true;
  const res = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Carnet',
    message: t('Carnet ne répond pas'),
    detail: t('Cette fenêtre ne répond pas à la demande de fermeture. Si vous la fermez maintenant, les modifications faites depuis le dernier enregistrement automatique de la session risquent d\'être perdues.'),
    buttons: [t('Fermer'), t('Attendre')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }).catch(() => ({ response: 1 }));
  if (win.isDestroyed()) return;
  win.carnet.forceDialog = false;
  if (res.response !== 0) return;
  writeWindowState(win);
  win.carnet.allowClose = true;
  win.destroy(); // a hung renderer would never run its unload handlers
}

/** Asks the renderer to close the window. reason: 'user' | 'quit' | 'session-end'. */
function requestRendererClose(win, reason) {
  if (!win || win.isDestroyed()) return;
  const c = win.carnet;
  const wc = win.webContents;
  if (wc.isDestroyed() || wc.isCrashed() || !c.loaded) {
    // No live page (still loading or crashed): nothing to ask.
    c.allowClose = true;
    win.close();
    return;
  }
  c.closeReason = reason;
  if (c.unresponsive) { askForceClose(win); return; }
  clearCloseTimer(win);
  c.closeTimer = setTimeout(() => {
    c.closeTimer = null;
    askForceClose(win);
  }, CLOSE_ACK_TIMEOUT);
  wc.send('window:closeRequested', { reason });
}

function createWindow({ files: fileList = [], secondary = false, sessionKey = null } = {}) {
  const key = (typeof sessionKey === 'string' && SESSION_KEY_RE.test(sessionKey)) ? sessionKey : allocateSessionKey(secondary);
  const isSecondarySlot = key !== PRIMARY_SESSION;
  const { bounds, maximized } = initialBounds(secondary || isSecondarySlot);
  const dark = nativeTheme.shouldUseDarkColors;
  const mica = supportsMica();
  const devIcon = path.join(__dirname, '..', '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon-512.png');

  const win = new BrowserWindow({
    ...bounds,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    show: false,
    title: 'Carnet',
    icon: IS_DEV && fs.existsSync(devIcon) ? devIcon : undefined,
    titleBarStyle: 'hidden',
    titleBarOverlay: IS_MAC ? { height: TITLE_BAR_HEIGHT }
      : { color: '#00000000', symbolColor: symbolColorFor(dark), height: TITLE_BAR_HEIGHT },
    trafficLightPosition: IS_MAC ? { x: 14, y: 13 } : undefined,
    backgroundMaterial: mica ? 'mica' : undefined,
    // The renderer paints the chrome opaque (Notepad's dark strip #101010); Mica only shows while resizing.
    backgroundColor: mica ? '#00000000' : (dark ? '#101010' : '#eeeeee'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      spellcheck: false, // Carnet's own checker: src/main/spell.js
      devTools: IS_DEV,
      zoomFactor: 1,
      navigateOnDragDrop: false,
      safeDialogs: true,
    },
  });
  if (!IS_MAC) win.setMenu(null);
  windows.add(win);
  const wc = win.webContents;
  const wcId = wc.id;
  pendingInitial.set(wcId, { paths: fileList, consumed: false });
  win.carnet = {
    allowClose: false, loaded: false, unresponsive: false, customTitle: false, maximized,
    sessionKey: key, status: null, closeReason: null, closeTimer: null, forceDialog: false,
    confirmed: false, keepSession: false,
  };
  if (key && isSecondarySlot && !secondaryKeys.includes(key)) {
    secondaryKeys.push(key);
    persistSecondaryKeys();
  }

  // --- showing -------------------------------------------------------------------------------
  let shown = false;
  const reveal = () => {
    if (shown || win.isDestroyed() || SMOKE_TEST) return;
    shown = true;
    if (maximized) win.maximize();
    else win.show();
    win.focus();
  };
  win.once('ready-to-show', reveal);
  setTimeout(reveal, 4000); // never stay invisible if the renderer is slow to paint

  // --- zoom: the app implements its own editor zoom -----------------------------------------
  const lockZoom = () => {
    if (wc.isDestroyed()) return;
    wc.setZoomFactor(1);
    Promise.resolve(wc.setVisualZoomLevelLimits(1, 1)).catch(() => {});
  };
  wc.on('did-finish-load', () => {
    win.carnet.loaded = true;
    lockZoom();
  });
  wc.on('zoom-changed', lockZoom);

  // --- keyboard: DevTools in development only ------------------------------------------------
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !IS_DEV) return;
    const key = (input.key || '').toLowerCase();
    if (key === 'f12' || (input.control && input.shift && key === 'i')) {
      event.preventDefault();
      wc.toggleDevTools();
    }
  });

  win.on('page-title-updated', (e) => { if (win.carnet.customTitle) e.preventDefault(); });

  // --- focus / state persistence ----------------------------------------------------------
  win.on('focus', () => { lastFocused = win; });
  let stateTimer = null;
  const saveStateSoon = () => {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(() => writeWindowState(win), 600);
  };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, saveStateSoon);

  // --- renderer health ----------------------------------------------------------------------
  win.on('unresponsive', () => { win.carnet.unresponsive = true; });
  win.on('responsive', () => { win.carnet.unresponsive = false; });
  wc.on('render-process-gone', async (_e, details) => {
    win.carnet.loaded = false;
    clearCloseTimer(win);
    if (details.reason === 'clean-exit' || win.isDestroyed() || win.carnet.allowClose) return;
    const persisted = !!(win.carnet.status && win.carnet.status.persisted);
    const res = await dialog.showMessageBox(win, {
      type: 'error',
      title: 'Carnet',
      message: t('Carnet a rencontré un problème'),
      detail: persisted
        ? t('L\'affichage de cette fenêtre s\'est arrêté de façon inattendue. Ses documents non enregistrés seront restaurés au rechargement (les toutes dernières secondes de saisie peuvent manquer).')
        : t('L\'affichage de cette fenêtre s\'est arrêté de façon inattendue. Ses modifications non enregistrées n\'ont pas pu être conservées.'),
      buttons: [t('Recharger'), t('Fermer la fenêtre')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    }).catch(() => ({ response: 1 }));
    if (win.isDestroyed()) return;
    if (res.response === 0) wc.reload();
    else { win.carnet.allowClose = true; win.close(); }
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = aborted (navigation we blocked)
    console.error(`[carnet] load failed (${code} ${desc}): ${url}`);
  });

  // --- close flow ------------------------------------------------------------------------------
  win.on('close', (e) => {
    writeWindowState(win);
    if (win.carnet.allowClose) return;
    if (wc.isDestroyed() || wc.isCrashed() || !win.carnet.loaded) return; // no live page: nothing to ask
    e.preventDefault();
    requestRendererClose(win, 'user'); // also handles a renderer that is busy / hung
  });
  // Logoff, shutdown, Windows Update restart.
  win.on('query-session-end', (e) => {
    const c = win.carnet;
    if (c.allowClose || wc.isDestroyed() || wc.isCrashed() || !c.loaded) return;
    if (c.status && c.status.mustAsk && !c.unresponsive) {
      // Content the session cannot keep: block the session end and ask, like Notepad.
      e.preventDefault();
      requestRendererClose(win, 'session-end');
    } else {
      wc.send('session:flush'); // write the latest edits now (finished synchronously at 'session-end')
    }
  });
  win.on('session-end', () => {
    win.carnet.allowClose = true;
    flushSessionsSync();
  });
  win.on('closed', () => {
    clearTimeout(stateTimer);
    clearTimeout(win.carnet.closeTimer);
    // A secondary window closed by the user cleared its session: forget its slot. Otherwise (app
    // quit, logoff, crash, forced close) keep it so the next launch reopens the window.
    if (key && isSecondarySlot && win.carnet.confirmed && !win.carnet.keepSession) {
      secondaryKeys = secondaryKeys.filter((k) => k !== key);
      persistSecondaryKeys();
    }
    windows.delete(win);
    pendingInitial.delete(wcId);
    if (lastFocused === win) lastFocused = null;
  });

  if (!fs.existsSync(INDEX_HTML) && !SMOKE_TEST) {
    dialog.showErrorBox('Carnet', t('Interface introuvable : {path}\nExécutez « npm run build » avant de lancer l\'application.', { path: INDEX_HTML }));
  }
  const query = {};
  if (isSecondarySlot) query.secondary = '1';
  if (key) query.session = key;
  win.loadFile(INDEX_HTML, { query }).catch((err) => {
    console.error('[carnet] cannot load the interface:', err && err.message);
  });
  return win;
}

/** Delivers files to an existing window (via files:initial if the renderer has not asked yet). */
async function deliverFiles(win, list) {
  const entry = pendingInitial.get(win.webContents.id);
  if (entry && !entry.consumed) {
    entry.paths.push(...list);
    return;
  }
  const data = await loadFileList(list, win);
  if (!data.length || win.isDestroyed()) return;
  const send = () => { if (!win.isDestroyed()) win.webContents.send('files:open', data); };
  if (win.carnet.loaded) send();
  else win.webContents.once('did-finish-load', send);
}

function focusWindow(win) {
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

function targetWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && windows.has(focused)) return focused;
  if (lastFocused && !lastFocused.isDestroyed()) return lastFocused;
  return [...windows].filter((w) => !w.isDestroyed()).pop() || null;
}

// ---------------------------------------------------------------------------------------------
// Security: navigation, new windows, permissions
// ---------------------------------------------------------------------------------------------

const ALLOWED_PERMISSIONS = new Set(['local-fonts', 'clipboard-read', 'clipboard-sanitized-write']);

function isAppUrl(url) {
  return typeof url === 'string' && (url === '' || url.startsWith('file://'));
}

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (e) => e.preventDefault()); // also stops file drops from navigating
  contents.on('will-redirect', (e, url) => { if (!isAppUrl(url)) e.preventDefault(); });
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) paths.openExternal(url);
    return { action: 'deny' };
  });
});

function setupSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
    // The microphone (never the camera), for the dictation.
    const audio = permission === 'media' && !!details && Array.isArray(details.mediaTypes) && details.mediaTypes.join() === 'audio';
    callback((ALLOWED_PERMISSIONS.has(permission) && isAppUrl(details && details.requestingUrl)) || (audio && /^file:/.test(details.requestingUrl || '')));
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    const audio = permission === 'media' && !!details && details.mediaType === 'audio';
    return (ALLOWED_PERMISSIONS.has(permission) && isAppUrl(requestingOrigin || '')) || (audio && /^file:/.test(requestingOrigin || ''));
  });
}

// ---------------------------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------------------------

function registerIpc() {
  files.registerFileIpc(ipcMain);
  paths.registerPathIpc(ipcMain);
  linkmeta.registerLinkIpc(ipcMain);

  const winOf = (e) => BrowserWindow.fromWebContents(e.sender);

  ipcMain.handle('files:initial', async (e) => {
    const entry = pendingInitial.get(e.sender.id);
    if (!entry) return [];
    const list = entry.paths.splice(0);
    entry.consumed = true;
    return loadFileList(list, winOf(e));
  });

  ipcMain.handle('state:load', (_e, key) => files.readState(key));
  // Resolves true when written: the renderer must know when its session could not be saved.
  ipcMain.handle('state:save', async (_e, key, value) => {
    const isSession = typeof key === 'string' && SESSION_KEY_RE.test(key);
    if (isSession) pendingSessionWrites.set(key, value);
    const ok = (await files.writeState(key, value)) === true;
    if (isSession && ok && pendingSessionWrites.get(key) === value) pendingSessionWrites.delete(key);
    return ok;
  });

  // Settings are shared by every window: a window sends only the keys it changed; they are merged into
  // settings.json (one write at a time, so no window writes back another's stale values) and forwarded to
  // the other windows, which apply them live (language, theme, fonts…) without saving them again.
  let settingsWrites = Promise.resolve();
  ipcMain.handle('settings:save', (e, patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
    let clean;
    try {
      clean = JSON.parse(JSON.stringify(patch));
    } catch {
      return false;
    }
    if (!clean || typeof clean !== 'object' || !Object.keys(clean).length) return true;
    if (typeof clean.language === 'string' && clean.language.length <= 16) i18n.setLanguage(clean.language);
    if (clean.rememberRecent === false || (Array.isArray(clean.recentFiles) && !clean.recentFiles.length)) app.clearRecentDocuments(); // the taskbar's list
    const run = settingsWrites.then(async () => {
      const saved = await files.readState('settings');
      const base = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
      return (await files.writeState('settings', { ...base, ...clean })) === true;
    });
    settingsWrites = run.catch(() => false);
    for (const w of windows) {
      if (w.isDestroyed() || w.webContents === e.sender) continue;
      try { w.webContents.send('settings:changed', clean); } catch { /* window going away */ }
    }
    return run.catch(() => false);
  });

  ipcMain.handle('window:setTitle', (e, title) => {
    const win = winOf(e);
    if (!win) return;
    win.carnet.customTitle = true;
    win.setTitle(String(title == null ? 'Carnet' : title).slice(0, 260));
  });

  ipcMain.handle('window:setTitleBarOverlay', (e, opts) => {
    const win = winOf(e);
    if (!win || !opts || typeof opts !== 'object') return;
    const color = /^#[0-9a-f]{3,8}$/i;
    const overlay = {};
    if (typeof opts.color === 'string' && color.test(opts.color)) overlay.color = opts.color;
    if (typeof opts.symbolColor === 'string' && color.test(opts.symbolColor)) overlay.symbolColor = opts.symbolColor;
    if (Number.isFinite(opts.height)) overlay.height = Math.round(Math.min(Math.max(opts.height, 24), 80));
    if (!Object.keys(overlay).length) return;
    try { win.setTitleBarOverlay(overlay); } catch { /* window without overlay */ }
  });

  ipcMain.handle('window:confirmClose', (e, opts) => {
    const win = winOf(e);
    if (!win || win.isDestroyed()) return;
    clearCloseTimer(win);
    win.carnet.confirmed = true;
    win.carnet.keepSession = !!(opts && typeof opts === 'object' && opts.keepSession);
    win.carnet.allowClose = true;
    win.close();
  });

  ipcMain.on('window:closeAck', (e) => clearCloseTimer(winOf(e)));

  ipcMain.on('window:status', (e, status) => {
    const win = winOf(e);
    if (!win || win.isDestroyed() || !status || typeof status !== 'object') return;
    win.carnet.status = { mustAsk: !!status.mustAsk, persisted: !!status.persisted };
  });

  ipcMain.handle('window:new', async () => {
    await secondaryKeysReady;
    createWindow({ secondary: true });
  });

  ipcMain.handle('window:print', (e) => new Promise((resolve) => {
    const wc = e.sender;
    try {
      wc.print({ silent: false, printBackground: true }, (success, reason) => {
        if (success) resolve({ ok: true });
        else if (/cancel/i.test(reason || '')) resolve({ ok: false, cancelled: true });
        else resolve({ ok: false, error: reason ? t('Impression impossible : {error}', { error: reason }) : t('Impression impossible') });
      });
    } catch (err) {
      resolve({ ok: false, error: t('Impression impossible : {error}', { error: (err && err.message) || t('erreur inconnue') }) });
    }
  }));

  ipcMain.handle('system:info', () => systemInfo());

  // UI language chosen in the renderer's settings (fire and forget): native dialogs and the error
  // texts main returns follow it at once. Unknown values fall back to French.
  ipcMain.on('app:setLanguage', (_e, lang) => {
    if (typeof lang === 'string' && lang.length <= 16) i18n.setLanguage(lang);
  });

  const broadcast = (channel, payload) => {
    for (const w of windows) {
      if (w.isDestroyed()) continue;
      try { w.webContents.send(channel, payload); } catch { /* window going away */ }
    }
  };
  spell.register({ ipcMain, winOf });
  icons.register({ ipcMain, winOf, broadcast, active: () => [...windows].some((w) => !w.isDestroyed() && !w.isMinimized()) });
  packs.register({
    app,
    ipcMain,
    winOf,
    broadcast,
    fetch: (url, opts) => net.fetch(url, opts),
    beforeRemove: (id) => (id === 'dictation' ? dictation : writing).stop(),
  });
  dictation.register({ ipcMain, winOf, packs, systemPreferences, shell, fork: (...args) => utilityProcess.fork(...args) });
  writing.register({ ipcMain, winOf, packs });
  updater.register({
    app,
    ipcMain,
    winOf,
    disabled: SMOKE_TEST,
    broadcast,
    autoCheck: () => readSettingsSync().autoUpdateCheck !== false,
  });
}

// ---------------------------------------------------------------------------------------------
// Quit handling: let pending state writes (session, settings) finish first
// ---------------------------------------------------------------------------------------------

let quitReady = false;
app.on('before-quit', (e) => {
  if (quitReady) return;
  e.preventDefault();
  // Windows still open: ask each renderer to close (keeping its tabs in its session). The last
  // 'closed' then quits again through 'window-all-closed'; a cancelled prompt aborts the quit.
  const open = [...windows].filter((w) => !w.isDestroyed() && !w.carnet.allowClose);
  if (open.length) {
    for (const w of open) requestRendererClose(w, 'quit');
    return;
  }
  linkmeta.flushLinkCache();
  Promise.race([files.whenStateIdle(), new Promise((r) => setTimeout(r, 5000))]).finally(() => {
    quitReady = true;
    updater.finishQuit(); // starts the installer when the user asked to restart for an update
    setImmediate(() => app.quit());
  });
});

app.on('will-quit', () => {
  dictation.stop();
  writing.stop();
});

app.on('window-all-closed', () => {
  app.quit();
});

// ---------------------------------------------------------------------------------------------
// Smoke test (CARNET_SMOKE_TEST=1): load hidden, report, quit
// ---------------------------------------------------------------------------------------------

function runSmokeTest(win) {
  const messages = [];
  win.webContents.on('console-message', (event) => {
    const level = event.level ?? '';
    messages.push(`[${level}] ${event.message}`);
  });
  const finish = (ok, extra) => {
    process.stdout.write(`CARNET_SMOKE ${JSON.stringify({ ok, ...extra, messages: messages.slice(0, 50) })}\n`);
    app.exit(ok ? 0 : 1);
  };
  win.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      let probe = null;
      try {
        probe = await win.webContents.executeJavaScript(
          `(async () => ({
            title: document.title,
            hasBridge: !!window.carnet,
            theme: document.documentElement.dataset.theme || null,
            fonts: typeof window.queryLocalFonts === 'function'
              ? await window.queryLocalFonts().then((f) => f.length, (e) => 'erreur : ' + e.message)
              : 'indisponible',
          }))()`,
          true,
        );
      } catch (err) {
        probe = { error: String(err && err.message) };
      }
      finish(true, { probe, info: systemInfo() });
    }, 2500);
  });
  win.webContents.once('did-fail-load', (_e, code, desc) => finish(false, { code, desc }));
  setTimeout(() => finish(false, { error: 'timeout' }), 20000);
}

// ---------------------------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------------------------

/**
 * Reads the UI language from the saved renderer settings (state file 'settings', key 'language').
 * First launch (nothing saved at all): French when the system is displayed in French, English otherwise. It is
 * saved at once, for the renderer and the next launches. A copy already used without a saved language stays
 * in French, the former default.
 * Synchronous on purpose (a tiny file, read once): startup ordering stays exactly as before.
 */
function loadSavedLanguage() {
  if (isFirstLaunch()) {
    const first = /^fr\b/i.test(app.getLocale()) ? 'fr' : 'en';
    i18n.setLanguage(first);
    files.writeStateSync('settings', { language: first });
    return;
  }
  const { language } = readSettingsSync();
  if (typeof language === 'string') i18n.setLanguage(language);
}

/** No state file yet: Carnet was never used by this Windows user. */
function isFirstLaunch() {
  try {
    return fs.readdirSync(path.join(app.getPath('userData'), 'state')).length === 0;
  } catch (err) { return err.code === 'ENOENT'; }
}

/** The saved renderer settings ({} when there are none yet or they are unreadable). */
function readSettingsSync() {
  try {
    const file = path.join(app.getPath('userData'), 'state', 'settings.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return saved && typeof saved === 'object' ? saved : {};
  } catch { return {}; }
}

const gotLock = SMOKE_TEST || app.requestSingleInstanceLock({ argv: process.argv, cwd: process.cwd() });

if (!gotLock) {
  app.quit();
} else {
  // macOS gives the files to open in an event, before 'ready' when they start the application.
  const early = [];
  app.on('open-file', (e, file) => {
    e.preventDefault();
    if (!app.isReady() || !windows.size) { early.push(file); if (app.isReady()) createWindow({ files: early.splice(0) }); return; }
    const win = targetWindow();
    focusWindow(win);
    deliverFiles(win, [file]);
  });
  // Files requested by later launches (file association, "Ouvrir avec", IFEO redirect…).
  app.on('second-instance', (_e, argv, workingDirectory, additionalData) => {
    const data = additionalData && Array.isArray(additionalData.argv) ? additionalData : null;
    const list = resolveFileArgs(fileArgsFrom(data ? data.argv : argv), (data && data.cwd) || workingDirectory);
    const run = () => {
      const win = targetWindow();
      if (!win) {
        createWindow({ files: list });
        return;
      }
      focusWindow(win);
      if (list.length) deliverFiles(win, list);
      else if (win.carnet.loaded) win.webContents.send('menu:command', 'new-tab');
    };
    if (app.isReady()) run();
    else app.whenReady().then(run);
  });

  app.whenReady().then(() => {
    loadSavedLanguage(); // before any native dialog can show
    setMacMenu();
    i18n.onLanguageChange(setMacMenu);
    setupSession();
    registerIpc();
    nativeTheme.on('updated', broadcastTheme);
    systemPreferences.on('accent-color-changed', broadcastTheme);
    systemPreferences.on('color-changed', broadcastTheme);

    const initial = [...resolveFileArgs(fileArgsFrom(process.argv), process.cwd()), ...early.splice(0)];
    const win = createWindow({ files: initial });
    if (SMOKE_TEST) runSmokeTest(win);
    else loadSecondaryKeys().then(restoreSecondaryWindows).catch((err) => console.error('[carnet] windows restore failed:', err && err.message));
  });
}

module.exports = { fileArgsFrom, resolveFileArgs };
