// The user's own icons (Settings › Icons): reads the SVG and PNG files chosen in the renderer and tells every window
// when one of them changes on disk, so an icon being drawn shows up in Carnet as soon as it is saved.
// The files are looked at regularly instead of being watched: on Windows a watcher keeps their folder open (it can
// no longer be renamed) and misses the ones that come back (folder restored, drive plugged in again).
const fs = require('fs');
const path = require('path');
const { t } = require('./i18n');
const { frenchError } = require('./files');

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

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function readIcon(file, states) {
  const state = await stateOf(file);
  states.set(file, state);
  if (state === 'none') return { error: 'missing' };
  if (Number(state.split('/')[1]) > MAX_BYTES) return { error: 'invalid' };
  try {
    const data = await fs.promises.readFile(file);
    if (data.subarray(0, 8).equals(PNG_SIGNATURE)) return { png: data };
    return /\.png$/i.test(file) ? { error: 'invalid' } : { svg: decode(data) };
  } catch (err) {
    if (err.code === 'ENOENT') return { error: 'missing' };
    states.set(file, 'busy'); // locked by the program writing it: read again at the next look
    return { error: 'busy' };
  }
}

/** paths → [{ svg } | { png: bytes } | { error: 'missing' | 'busy' | 'invalid' }], in the same order; these files are followed from now on. */
async function load(paths) {
  const list = (Array.isArray(paths) ? paths : []).slice(0, MAX_FILES).map((p) => String(p ?? ''));
  const states = new Map();
  const out = await Promise.all(list.map((p) => (path.isAbsolute(p) && /\.(svg|png)$/i.test(p) ? readIcon(p, states) : { error: 'invalid' })));
  seen = states;
  schedule();
  return out;
}

let lastFolder = null;

/** True for a folder that answers within a second and a half (an unreachable network drive takes much longer). */
function isFolder(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  return Promise.race([
    fs.promises.stat(dir).then((st) => st.isDirectory(), () => false),
    new Promise((resolve) => { setTimeout(resolve, 1500, false); }),
  ]);
}

/** What is written for a drawing: only a PNG picture, or an SVG that holds nothing but a drawing. */
function contentOf(asSvg, png, svg) {
  const data = asSvg ? Buffer.from(String(svg ?? '')) : Buffer.from(png || []);
  const fine = asSvg ? /^<svg\b/.test(svg) && !/<script|<foreignObject|\son\w+\s*=/i.test(svg) : data.subarray(0, 8).equals(PNG_SIGNATURE);
  if (!fine || data.length > MAX_BYTES) throw new Error('not a drawing');
  return data;
}

/**
 * Saves the drawing of an icon where the user chooses, as PNG or SVG. { name (without extension), folder, png: bytes, svg: text,
 * source: the file of the user that this icon shows, copied as it is when the same format is chosen }
 * → { path } | { canceled: true } | { error }
 */
async function save(win, { name, folder, source, png, svg } = {}) {
  const { app, dialog } = require('electron');
  let dir = app.getPath('pictures');
  if (await isFolder(lastFolder)) dir = lastFolder;
  else if (await isFolder(folder)) dir = folder;
  const file = String(name || 'icon').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100);
  const opts = {
    title: t("Enregistrer l'icône"),
    defaultPath: path.join(dir, `${file}.png`),
    buttonLabel: t('Enregistrer'),
    filters: [{ name: t('Image PNG'), extensions: ['png'] }, { name: t('Dessin SVG'), extensions: ['svg'] }],
    properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
  };
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (res.canceled || !res.filePath) return { canceled: true };
  const asSvg = /\.svg$/i.test(res.filePath);
  const target = asSvg || /\.png$/i.test(res.filePath) ? res.filePath : `${res.filePath}.png`;
  try {
    const own = seen.has(source) && path.extname(source).toLowerCase() === (asSvg ? '.svg' : '.png');
    if (own && path.relative(source, target) === '') return { path: target };
    const data = own ? await fs.promises.readFile(source) : contentOf(asSvg, png, svg);
    // (a name completed here was not covered by the question of the dialog: never over an existing file)
    await fs.promises.writeFile(target, data, { flag: target === res.filePath ? 'w' : 'wx' });
  } catch (err) {
    return { error: err.code === 'EEXIST' ? t('Un fichier porte déjà ce nom') : frenchError(err, err.code === 'ENOENT' ? 'dossier' : 'fichier') };
  }
  lastFolder = path.dirname(target);
  return { path: target };
}

/** deps: { ipcMain, winOf(event), broadcast(channel), active(): false while no window can be seen } */
function register(d) {
  deps = d;
  d.ipcMain.handle('icons:load', (_e, paths) => load(paths));
  d.ipcMain.handle('icons:save', (e, icon) => save(d.winOf(e), icon || {}));
}

module.exports = { register, load };
