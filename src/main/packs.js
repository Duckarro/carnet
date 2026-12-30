'use strict';
// Optional downloads: the engine and the model of the dictation (dictation.js) and of « Corriger » / « Reformuler »
// (writing.js). They are far too big for the installer, and most people may never use them: nothing is downloaded
// before a click on a button that shows the size, and the settings page removes them.
//
// Every file comes from its author's public page, at a fixed revision, and is only used when its size and its
// checksum are the ones written in packFiles.js. No account, no key, and nothing about the user is sent.
//
// State sent to every window ('packs:state'): { id, status: 'absent' | 'downloading' | 'ready', percent, size, error? }
//   size in bytes; error: 'network' | 'space' | 'files' (only after a failed download)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { finished } = require('node:stream/promises');

const { PACKS } = require('./packFiles');

const MARGIN = 300 * 1024 * 1024;   // free space left on the disk
const STALL_MS = 60000;             // no byte for that long: the connection is considered lost
const states = new Map();           // id → { status, percent, error? }
const running = new Map();          // id → AbortController
let deps = null;

/** Not in the roaming folder: these files are big and can be downloaded again. */
function root() {
  const data = deps.app.getPath('userData');
  const local = process.env.LOCALAPPDATA;
  if (process.platform === 'win32' && local && path.dirname(data) === deps.app.getPath('appData')) {
    return path.join(local, path.basename(data), 'packs');
  }
  return path.join(data, 'packs');
}

const dirOf = (id) => path.join(root(), id);
/** Files of the pack for this computer, or null when there is no engine for it. */
const filesOf = (id) => PACKS[id]?.files(process.platform, process.arch) ?? null;
const sizeOf = (id) => (filesOf(id) || []).reduce((n, f) => n + f.size, 0);
const version = (files) => crypto.createHash('sha256').update(files.map((f) => f.sha256 || f.sha512).join()).digest('hex');

function isReady(id) {
  const files = filesOf(id);
  if (!files) return false;
  try {
    const mark = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'ready.json'), 'utf8'));
    return mark.version === version(files) && files.every((f) => fs.existsSync(path.join(dirOf(id), f.unpack || f.name)));
  } catch { return false; }
}

/** Bytes of a download that stopped halfway: it can go on from there, or be removed. */
function partial(id) {
  try { return fs.readdirSync(dirOf(id), { withFileTypes: true }).reduce((n, e) => n + (e.isFile() ? fs.statSync(path.join(dirOf(id), e.name)).size : 0), 0); } catch { return 0; }
}

function publicState(id) {
  const s = states.get(id) || { status: isReady(id) ? 'ready' : 'absent', percent: 0 };
  return { id, size: sizeOf(id), supported: !!filesOf(id), partial: s.status === 'absent' ? partial(id) : 0, ...s };
}

function set(id, next) {
  states.set(id, next);
  deps.broadcast('packs:state', publicState(id));
}

const hasher = (f) => crypto.createHash(f.sha512 ? 'sha512' : 'sha256');
const matches = (f, hash) => (f.sha512 ? hash.digest('base64') === f.sha512 : hash.digest('hex') === f.sha256);
const fail = (code, cause) => Object.assign(new Error(code), { code, cause });

async function hashFile(file, hash, signal) {
  const stream = fs.createReadStream(file, { highWaterMark: 1 << 20, signal });
  for await (const chunk of stream) hash.update(chunk);
}

/** Downloads one file to `dest`, going on from where a former attempt stopped. onBytes(total bytes of this file). */
async function fetchFile(f, dest, signal, onBytes) {
  const part = `${dest}.part`;
  for (let attempt = 0; ; attempt += 1) {
    let hash = hasher(f);
    let have = 0;
    try { have = (await fs.promises.stat(part)).size; } catch { /* first attempt */ }
    if (have > f.size) { await fs.promises.rm(part, { force: true }); have = 0; }
    if (have) await hashFile(part, hash, signal);
    onBytes(have);
    if (have < f.size) {
      const stall = new AbortController();
      let timer = setTimeout(() => stall.abort(), STALL_MS);
      const out = { stream: null, broken: null }; // broken: disk full, file locked… (may come while waiting for the network)
      try {
        const res = await deps.fetch(f.url, {
          signal: AbortSignal.any([signal, stall.signal]), credentials: 'omit', cache: 'no-store',
          headers: have ? { Range: `bytes=${have}-` } : {},
        });
        if (!res.ok || !res.body) throw fail('network', `HTTP ${res.status}`);
        if (have && res.status !== 206) { have = 0; hash = hasher(f); } // whole file sent again
        out.stream = fs.createWriteStream(part, { flags: have ? 'a' : 'w' });
        out.stream.on('error', (err) => { out.broken = err; stall.abort(); });
        for await (const chunk of res.body) {
          clearTimeout(timer);
          timer = setTimeout(() => stall.abort(), STALL_MS);
          have += chunk.length;
          if (have > f.size) throw fail('files', 'too long');
          hash.update(chunk);
          if (out.broken) throw out.broken;
          if (!out.stream.write(chunk)) await once(out.stream, 'drain'); // throws on an error
          onBytes(have);
        }
        out.stream.end();
        await finished(out.stream);
        if (have === f.size && matches(f, hash)) { await fs.promises.rename(part, dest); return; }
      } catch (e) {
        const err = out.broken || e;
        out.stream?.destroy();
        if (signal.aborted) throw err;
        if (err.code === 'ENOSPC') throw fail('space', err);
        if (err.code === 'files') { await fs.promises.rm(part, { force: true }); throw err; }
        if (attempt >= 4) throw fail('network', err);
        await new Promise((r) => { setTimeout(r, 1500 * (attempt + 1)); });
        continue;
      } finally { clearTimeout(timer); }
      if (have < f.size) { // connection closed early
        if (attempt < 4) continue;
        throw fail('network');
      }
    } else if (matches(f, hash)) { await fs.promises.rename(part, dest); return; }
    // Everything is there but it isn't the expected file: once more from the start, then give up.
    await fs.promises.rm(part, { force: true });
    if (attempt >= 1) throw fail('files', 'checksum');
  }
}

/** The system's own tar reads .zip, .tgz and .tar.gz on Windows 10+, macOS and Linux (.tar.gz only there). */
function unpack(archive, folder, strip) {
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  return new Promise((ok, ko) => {
    // Relative names: on Windows, tar.exe can't open a path with letters of another alphabet (user name).
    execFile(tar, ['-xf', path.basename(archive), '-C', folder, ...(strip ? ['--strip-components', String(strip)] : [])],
      { cwd: path.dirname(archive), windowsHide: true }, (err) => (err ? ko(fail('files', err)) : ok()));
  });
}

async function install(id) {
  const files = filesOf(id);
  if (!files || running.has(id)) return publicState(id);
  if (isReady(id)) { set(id, { status: 'ready', percent: 100 }); return publicState(id); }
  const abort = new AbortController();
  running.set(id, abort);
  const dir = dirOf(id);
  const total = sizeOf(id);
  let before = 0;
  let shown = -1;
  const progress = (n) => {
    const percent = Math.min(99, Math.floor((100 * (before + n)) / total));
    if (percent !== shown) { shown = percent; set(id, { status: 'downloading', percent }); }
  };
  progress(0);
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.rm(path.join(dir, 'ready.json'), { force: true });
    // What another version of Carnet needed and this one doesn't.
    const keep = new Set(files.flatMap((f) => [f.name, `${f.name}.part`]));
    for (const name of await fs.promises.readdir(dir)) if (!keep.has(name)) await fs.promises.rm(path.join(dir, name), { recursive: true, force: true });
    let have = 0;
    for (const name of await fs.promises.readdir(dir)) have += (await fs.promises.stat(path.join(dir, name))).size;
    const disk = await fs.promises.statfs(dir).catch(() => null);
    if (disk && disk.bavail * disk.bsize < total - have + MARGIN) throw fail('space');
    for (const f of files) {
      const dest = path.join(dir, f.name);
      let done = false;
      try {
        if ((await fs.promises.stat(dest)).size === f.size) {
          const hash = hasher(f);
          await hashFile(dest, hash, abort.signal);
          done = matches(f, hash);
        }
      } catch (err) { if (abort.signal.aborted) throw err; }
      if (!done) await fetchFile(f, dest, abort.signal, progress);
      before += f.size;
      progress(0);
      if (f.unpack) {
        const to = path.join(dir, f.unpack);
        await fs.promises.mkdir(to, { recursive: true });
        await unpack(dest, f.unpack, f.strip);
        for (const name of f.drop ? await fs.promises.readdir(to) : []) if (f.drop.test(name)) await fs.promises.rm(path.join(to, name), { recursive: true, force: true });
      }
    }
    abort.signal.throwIfAborted();
    for (const f of files) if (f.unpack) await fs.promises.rm(path.join(dir, f.name), { force: true });
    await fs.promises.writeFile(path.join(dir, 'ready.json'), JSON.stringify({ version: version(files) }));
    set(id, { status: 'ready', percent: 100 });
  } catch (err) {
    if (abort.signal.aborted) {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      set(id, { status: 'absent', percent: 0 });
    } else {
      console.warn('[carnet] download:', id, err.code, String(err.cause?.message || err.cause || err.message));
      set(id, { status: 'absent', percent: 0, error: ['network', 'space', 'files'].includes(err.code) ? err.code : 'files' });
    }
  } finally { running.delete(id); }
  return publicState(id);
}

function cancel(id) {
  running.get(id)?.abort();
  return publicState(id);
}

async function remove(id) {
  if (!PACKS[id]) return null;
  if (running.has(id)) return cancel(id);
  await deps.beforeRemove?.(id); // the engine holds its files open
  await fs.promises.rm(dirOf(id), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((err) => console.warn('[carnet] remove:', err.message));
  set(id, { status: isReady(id) ? 'ready' : 'absent', percent: 0 });
  return publicState(id);
}

/** deps: { app, ipcMain, winOf, broadcast, fetch, beforeRemove(id) } */
function register(d) {
  deps = d;
  const guard = (fn, fallback) => (e, id) => (d.winOf(e) && Object.hasOwn(PACKS, id) ? fn(id) : fallback);
  d.ipcMain.handle('packs:get', guard(publicState, null));
  d.ipcMain.handle('packs:install', guard(install, null));
  d.ipcMain.handle('packs:cancel', guard(cancel, null));
  d.ipcMain.handle('packs:remove', guard(remove, null));
}

module.exports = { register, dirOf, isReady };
