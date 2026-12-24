// The user's own icons (Settings › Icons): reads the SVG files chosen in the renderer and tells every window
// when one of them changes on disk, so an icon being drawn shows up in Carnet as soon as it is saved.
// The files are looked at regularly instead of being watched: on Windows a watcher keeps their folder open (it can
// no longer be renamed) and misses the ones that come back (folder restored, drive plugged in again).
const fs = require('fs');
const path = require('path');

const MAX_FILES = 400;
const MAX_BYTES = 2 * 1024 * 1024;
const EVERY_MS = 700;

let seen = new Map(); // file → its state on disk when it was last read
let deps = { broadcast: () => {}, active: () => true };
let timer = null;

async function stateOf(file) {
  try {
    const st = await fs.promises.stat(file);
    return st.isFile() ? `${st.mtimeMs}/${st.size}/${st.ino}` : 'none';
  } catch {
    return 'none';
  }
}

/** One file at a time: an unreachable network drive must not hold up the other file operations. */
async function look() {
  timer = null;
  const files = seen;
  if (deps.active()) {
    for (const [file, state] of files) {
      if (await stateOf(file) === state) continue;
      if (files === seen) deps.broadcast('icons:changed');
      break;
    }
  }
  schedule();
}

function schedule() {
  if (timer || !seen.size) return;
  timer = setTimeout(look, EVERY_MS);
  timer.unref?.();
}

function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  return buf.toString('utf8');
}

async function readSvg(file, states) {
  const state = await stateOf(file);
  states.set(file, state);
  if (state === 'none') return { error: 'missing' };
  if (Number(state.split('/')[1]) > MAX_BYTES) return { error: 'invalid' };
  try {
    return { svg: decode(await fs.promises.readFile(file)) };
  } catch (err) {
    if (err.code === 'ENOENT') return { error: 'missing' };
    states.set(file, 'busy'); // locked by the program writing it: read again at the next look
    return { error: 'busy' };
  }
}

/** paths → [{ svg } | { error: 'missing' | 'busy' | 'invalid' }], in the same order; these files are followed from now on. */
async function load(paths) {
  const list = (Array.isArray(paths) ? paths : []).slice(0, MAX_FILES).map((p) => String(p ?? ''));
  const states = new Map();
  const out = await Promise.all(list.map((p) => (path.isAbsolute(p) && /\.svg$/i.test(p) ? readSvg(p, states) : { error: 'invalid' })));
  seen = states;
  schedule();
  return out;
}

/** deps: { ipcMain, broadcast(channel), active(): false while no window can be seen } */
function register(d) {
  deps = d;
  d.ipcMain.handle('icons:load', (_e, paths) => load(paths));
}

module.exports = { register, load };
