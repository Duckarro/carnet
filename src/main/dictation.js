'use strict';
// Dictation: the window records the microphone (renderer: app/dictation.js) and sends the sound here, a separate
// process turns it into text (dictationWorker.js) with files of the 'dictation' pack (packs.js). Everything stays on
// the computer. One window dictates at a time.
//
// Sent to the window that dictates ('dictation:event'): { text } | { speech } | { ready } | { ended: 'other' | 'failed' }
const os = require('node:os');
const path = require('node:path');

const IDLE_MS = 5 * 60 * 1000;   // the model stays in memory that long after a dictation
const STOP_MS = 30000;
let deps = null;
let child = null;
let owner = null;                // webContents
let idle = null;
let stops = 0;
let session = 0;                 // one number per dictation: an old stop must not end a newer one
const waiting = new Map();       // stop number → resolve
const watched = new WeakSet();

function tell(payload) {
  if (owner && !owner.isDestroyed()) owner.send('dictation:event', payload);
}

function kill() {
  clearTimeout(idle);
  const old = child;
  child = null;
  waiting.forEach((done) => done());
  waiting.clear();
  try { old?.kill(); } catch { /* already gone */ }
}

function start() {
  clearTimeout(idle);
  if (child) return;
  const cores = os.cpus().length;
  const me = deps.fork(path.join(__dirname, 'dictationWorker.js'), [], { serviceName: 'Carnet Dictation', allowLoadingUnsignedLibraries: process.platform === 'darwin' });
  child = me;
  me.on('message', (m) => {
    if (child !== me) return;
    if (m.stopped) { waiting.get(m.stopped)?.(); waiting.delete(m.stopped); return; }
    if (m.failed) { console.warn('[carnet] dictation:', m.failed); kill(); tell({ ended: 'failed' }); owner = null; return; }
    tell(m);
  });
  me.on('exit', () => {
    if (child !== me) return;
    kill();
    tell({ ended: 'failed' });
    owner = null;
  });
  me.postMessage({ init: { dir: deps.packs.dirOf('dictation'), threads: Math.min(6, Math.max(1, Math.floor(cores / 2))) } });
}

/** → 'ok' | 'missing' (pack not downloaded) | 'denied' (microphone refused by the system) */
async function begin(sender) {
  if (!deps.packs.isReady('dictation')) return 'missing';
  if (process.platform !== 'linux') {
    const { systemPreferences: sys } = deps;
    if (process.platform === 'darwin' && !(await sys.askForMediaAccess('microphone'))) return 'denied';
    if (sys.getMediaAccessStatus('microphone') === 'denied') return 'denied';
  }
  while (owner && owner !== sender) { tell({ ended: 'other' }); await finish(owner); }
  if (sender.isDestroyed()) return 'missing';
  owner = sender;
  session += 1;
  start();
  return 'ok';
}

/** Resolves once the text of everything said so far has been sent. */
async function finish(sender) {
  if (owner !== sender) return;
  if (!child) { owner = null; return; }
  const mine = session;
  stops += 1;
  const n = stops;
  await new Promise((done) => {
    waiting.set(n, done);
    child.postMessage({ stop: n });
    setTimeout(done, STOP_MS).unref?.();
  });
  waiting.delete(n);
  if (session !== mine) return;
  owner = null;
  clearTimeout(idle);
  idle = setTimeout(kill, IDLE_MS);
  idle.unref?.();
}

/** deps: { ipcMain, winOf, packs, fork (utilityProcess.fork), systemPreferences, shell } */
function register(d) {
  deps = d;
  d.ipcMain.handle('dictation:start', (e) => {
    if (!d.winOf(e)) return 'missing';
    const { sender } = e;
    if (!watched.has(sender)) {
      watched.add(sender);
      // Window closed, page crashed or loaded again: nobody will say stop.
      const gone = () => { if (owner === sender) { owner = null; kill(); } };
      sender.once('destroyed', gone);
      sender.on('render-process-gone', gone);
      sender.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) gone(); });
    }
    return begin(sender);
  });
  d.ipcMain.on('dictation:audio', (e, samples) => {
    if (e.sender === owner && child && samples instanceof Float32Array && samples.length <= 16000) child.postMessage({ audio: samples });
  });
  d.ipcMain.handle('dictation:stop', (e) => finish(e.sender));
  // The page of the system's settings where the microphone is allowed.
  d.ipcMain.on('dictation:settings', (e) => {
    const page = { win32: 'ms-settings:privacy-microphone', darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone' }[process.platform];
    if (d.winOf(e) && page) d.shell.openExternal(page).catch(() => {});
  });
}

/** Quitting, or removing the files: a window that is dictating is told. */
function stop() {
  tell({ ended: 'other' });
  owner = null;
  kill();
}

module.exports = { register, stop };
