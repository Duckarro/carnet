'use strict';
// Updates from the public GitHub releases of the project (electron-updater, bundled by build.mjs into
// dist/updater.cjs; the repository comes from resources/app-update.yml, written by electron-builder).
// Nothing is downloaded or installed without a click: Carnet only asks GitHub whether a newer version exists
// (at startup, unless « Rechercher les mises à jour au démarrage » is off). The downloaded installer is checked
// against the SHA-512 published with the release, over HTTPS.
//
// State sent to every window ('update:state'):
//   { status: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error' | 'unsupported',
//     version?, percent?, manual? }
// The notes of the versions between the installed one and the available one are read on demand ('update:notes'):
//   [{ version, html }] (the text of the GitHub releases, made from CHANGELOG.md), newest first.
const path = require('node:path');
const fs = require('node:fs');

const STARTUP_DELAY_MS = 8000;
const RECHECK_MS = 12 * 3600 * 1000;
const INSTALL_WINDOW_MS = 2 * 60 * 1000;

let state = { status: 'idle' };
let updater = null;
let installAt = 0;                      // time of the click on « Redémarrer »
let deps = null;
let notes = [];

// macOS only installs updates of applications signed with a paid Apple certificate: the page is opened instead.
const MANUAL = process.platform === 'darwin';
const DOWNLOAD_PAGE = 'https://github.com/Duckarro/carnet/releases/latest';

function set(next) {
  state = next;
  deps.broadcast('update:state', state);
}

function supported() {
  return deps.app.isPackaged && !deps.disabled && fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
}

function load() {
  if (updater) return updater;
  updater = require(path.join(__dirname, '..', '..', 'dist', 'updater.cjs')).autoUpdater;
  // electron-updater would send a permanent random ID with every check: every copy sends the same one.
  updater.getOrCreateStagingUserId = async () => '00000000-0000-0000-0000-000000000000';
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;  // only ever installs what the user chose to download
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.fullChangelog = true;         // releaseNotes: one entry per version that is not installed yet
  updater.logger = null;
  updater.on('update-available', (i) => {
    notes = (Array.isArray(i.releaseNotes) ? i.releaseNotes : []).slice(0, 30)
      .map((n) => ({ version: String(n?.version ?? ''), html: String(n?.note ?? '').slice(0, 20000) }));
    set({ status: 'available', version: i.version, manual: MANUAL });
  });
  updater.on('update-not-available', () => set({ status: 'none' }));
  updater.on('download-progress', (p) => set({ status: 'downloading', version: state.version, percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version }));
  updater.on('error', (err) => {
    console.warn('[carnet] update:', err && err.message);
    // A failed download can be tried again; a failed check stays quiet until the next one.
    set(state.status === 'downloading' ? { status: 'available', version: state.version, failed: true } : { status: 'error' });
  });
  return updater;
}

async function check() {
  if (!supported()) { set({ status: 'unsupported' }); return state; }
  if (['checking', 'downloading', 'ready'].includes(state.status)) return state;
  set({ status: 'checking' });
  try { await load().checkForUpdates(); } catch { if (state.status === 'checking') set({ status: 'error' }); }
  return state;
}

async function download() {
  if (state.status !== 'available') return state;
  if (MANUAL) { await require('electron').shell.openExternal(DOWNLOAD_PAGE); return state; }
  set({ status: 'downloading', version: state.version, percent: 0 });
  try { await load().downloadUpdate(); } catch { /* 'error' event */ }
  return state;
}

/** Quits like « Quitter » (tabs saved, prompts answered); finishQuit() then starts the installer. */
function install() {
  if (state.status !== 'ready') return false;
  installAt = Date.now();
  deps.app.quit();
  return true;
}

/** Called once every window is closed and every file written. True when the installer takes over. */
function finishQuit() {
  // A prompt was cancelled and the app quit much later: the update is then installed without a restart.
  if (!installAt || Date.now() - installAt > INSTALL_WINDOW_MS) return false;
  installAt = 0;
  try { load().quitAndInstall(true, true); return true; } catch (err) { console.warn(err); return false; }
}

/** deps: { app, ipcMain, winOf, broadcast(channel, payload), autoCheck(), disabled } */
function register(d) {
  deps = d;
  const guard = (fn, fallback) => (e) => (d.winOf(e) ? fn() : fallback);
  d.ipcMain.handle('update:get', guard(() => state, null));
  d.ipcMain.handle('update:notes', guard(() => notes, []));
  d.ipcMain.handle('update:check', guard(check, null));
  d.ipcMain.handle('update:download', guard(download, null));
  d.ipcMain.handle('update:install', guard(install, false));
  if (!supported()) return;
  const auto = () => { if (d.autoCheck()) check(); };
  setTimeout(auto, STARTUP_DELAY_MS).unref?.();
  setInterval(auto, RECHECK_MS).unref?.();
}

module.exports = { register, finishQuit };
