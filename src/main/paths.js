'use strict';
// Path helpers (Windows, macOS, Linux): path detection inside free text, file info, shell icons, and the
// "open / show in folder / open external" shell actions.

const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { fileURLToPath } = require('node:url');
const { frenchError } = require('./files');
const { t } = require('./i18n');

const WIN = process.platform === 'win32';
const P = WIN ? path.win32 : path.posix;

const FS_TIMEOUT_MS = 2500; // unreachable network shares can block for a long time
const MAX_FS_CHECKS = 30;
const MAX_SCAN = 2048;

// ---------------------------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------------------------

function withTimeout(promise, ms, fallback) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); }),
  ]);
}

/** fs.stat that never throws and never hangs: resolves to Stats or null. */
function safeStat(p) {
  return withTimeout(fsp.stat(p).catch(() => null), FS_TIMEOUT_MS, null);
}

function safeReaddir(p) {
  return withTimeout(fsp.readdir(p).catch(() => null), FS_TIMEOUT_MS, null);
}

/** Expands %VAR% references (Windows environment variables are case-insensitive in Node). */
function expandEnv(str) {
  return str.replace(/%([A-Za-z_][A-Za-z0-9_()]*)%/g, (m, name) => {
    const v = process.env[name];
    return typeof v === 'string' && v ? v : m;
  });
}

/** Normalizes to an absolute path of this system (Windows: with backslashes; elsewhere "~/" is the home folder), or returns null. */
function normalizePath(input) {
  if (typeof input !== 'string') return null;
  let p = input.trim();
  if (!p) return null;
  // Security: the renderer converts file: links itself, and decides from the result whether the path is on
  // the network (never touched without a confirmed click). Decoding a leftover file: prefix here would give
  // a path it did not check ("file:file://host/share").
  if (/^file:/i.test(p)) return null;
  if (!WIN) {
    p = p.replace(/^~(?=$|\/)/, () => os.homedir());
    return p.startsWith('/') && !p.includes('\0') ? path.posix.normalize(p) : null;
  }
  // Only a leading %VAR% that holds a local folder: never build a remote path out of variables.
  p = p.replace(/^%([A-Za-z_][A-Za-z0-9_()]*)%(?=$|[\\/])/, (m, name) => {
    const v = process.env[name];
    return v && /^[A-Za-z]:/.test(v) ? v : m;
  });
  if (/^[A-Za-z]:[\\/]/.test(p)) p = expandEnv(p); // stays on that drive whatever the variables hold
  p = p.replace(/\//g, '\\');
  if (/^[a-zA-Z]:\\/.test(p)) {
    p = p[0].toUpperCase() + p.slice(1);
  } else if (/^\\\\[^\\]+\\[^\\]+/.test(p)) {
    // UNC
  } else if (/^[a-zA-Z]:$/.test(p)) {
    p = `${p.toUpperCase()}\\`;
  } else {
    return null;
  }
  const norm = path.win32.normalize(p);
  return norm;
}


// ---------------------------------------------------------------------------------------------
// paths:info
// ---------------------------------------------------------------------------------------------

async function pathInfo(input) {
  const p = normalizePath(input);
  const st = p ? await safeStat(p) : null;
  if (!st) return { exists: false, isDir: false, size: 0, mtimeMs: 0 };
  return { exists: true, isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtimeMs: st.mtimeMs };
}

// ---------------------------------------------------------------------------------------------
// paths:resolveCandidate
// ---------------------------------------------------------------------------------------------

// Characters that can never be part of a Windows path.
const FORBIDDEN = /[<>"|?*\u0000-\u001f]/;
const SEP = /[\\/]/;
// What may follow a path in prose (end of the path "token").
const BOUNDARY = /[\s\\/.,;:!?)\]}»>"'«(\[{…]/;
const TRAILING = '.,;:!?]}»\'…';

const countChar = (s, c) => s.split(c).length - 1;

/** Removes prose punctuation glued to the end of a path; keeps a ")" that closes a "(" inside it. */
function trimTrailingPunct(s) {
  for (;;) {
    const last = s[s.length - 1];
    if (!last) return s;
    if (last === ')') {
      if (countChar(s, '(') >= countChar(s, ')')) return s;
      s = s.slice(0, -1);
    } else if (TRAILING.includes(last)) {
      s = s.slice(0, -1);
    } else {
      return s;
    }
  }
}

/**
 * Parses the root of a path at the start of `text`.
 * @returns {{ root: string, rawLen: number } | null} `root` always ends with a separator.
 */
function parseRoot(text) {
  if (!WIN) {
    if (/^~\/+/.test(text)) return { root: `${os.homedir().replace(/\/+$/, '')}/`, rawLen: /^~\/+/.exec(text)[0].length };
    return text[0] === '/' ? { root: '/', rawLen: /^\/+/.exec(text)[0].length } : null;
  }
  let m = /^([a-zA-Z]):[\\/]+/.exec(text);
  if (m) return { root: `${m[1].toUpperCase()}:\\`, rawLen: m[0].length };
  m = /^[\\/]{2}([^\\/\s<>"|?*:]+)[\\/]([^\\/\s<>"|?*:]+)(?:[\\/]+|(?=$|[\s.,;:!?)\]}»'"]))/.exec(text);
  if (m) return { root: `\\\\${m[1]}\\${m[2]}\\`, rawLen: m[0].length };
  m = /^%([A-Za-z_][A-Za-z0-9_()]*)%(?:[\\/]+|(?=$|[\s.,;:!?)\]}»'"]))/.exec(text);
  if (m) {
    const val = process.env[m[1]];
    const expanded = val ? normalizePath(val) : null;
    if (!expanded || !/^[A-Za-z]:/.test(expanded)) return null; // never a remote folder
    return { root: expanded.endsWith('\\') ? expanded : `${expanded}\\`, rawLen: m[0].length };
  }
  return null;
}

/** The part of the text a path can span: same line, no forbidden characters, bounded length. */
function scanRegion(text, from) {
  let end = from;
  const limit = Math.min(text.length, from + MAX_SCAN);
  while (end < limit && text[end] !== '\n' && text[end] !== '\r' && !FORBIDDEN.test(text[end])) end++;
  return text.slice(from, end);
}

const joinRoot = (root, rel) => (!WIN ? root + rel.replace(/\/{2,}/g, '/') : rel ? root + rel.replace(/\//g, '\\').replace(/\\{2,}/g, '\\') : root);

/** "C:\" keeps its slash; "\\srv\share\" or "C:\Users\me\" lose the trailing one. */
const stripTrailingSlash = (p) => (/^(?:[A-Z]:\\|\/)$/.test(p) ? p : p.replace(WIN ? /\\+$/ : /\/+$/, ''));

/**
 * Best-effort end of a path in `rest` when nothing (deeper) exists on disk: just after the first
 * ".ext" (1–8 alphanumerics, at least one letter) followed by whitespace/punctuation/end;
 * otherwise up to the first whitespace (trailing punctuation removed).
 */
function guessEnd(rest) {
  // A guessed file name never spans a sentence break ("…docx. Puis", "dossier, voir…").
  const stop = rest.search(/[.,;:!?]\s|\s[-–—]\s|\s{2,}|\t/);
  const region = stop === -1 ? rest : rest.slice(0, stop + 1);
  const re = /\.([A-Za-z0-9]{1,8})(?=$|[\s,;:!?)\]}»'"…]|\.(?:$|\s))/g;
  let m;
  while ((m = re.exec(region))) {
    if (/[A-Za-z]/.test(m[1])) return m.index + m[0].length;
  }
  const ws = rest.search(/\s/);
  return trimTrailingPunct(rest.slice(0, ws === -1 ? rest.length : ws)).length;
}

/**
 * Finds the longest prefix of `text` that is an existing path (else a best-effort guess).
 * Strategy (≤ 30 fs operations): walk the directory separators from the root to find the deepest
 * existing directory, then match that directory's entries against the following text (longest
 * name that ends on a whitespace/punctuation boundary) — this is equivalent to trying every cut
 * point from longest to shortest, but needs one readdir instead of one stat per cut point.
 * @returns {Promise<{ path: string, length: number } | null>}
 */
async function resolveCandidate(text) {
  if (typeof text !== 'string' || !text) return null;
  if (/^file:\/\//i.test(text)) return resolveFileUrl(text);
  const parsed = parseRoot(text);
  if (!parsed) return null;
  const { root, rawLen } = parsed;
  const rest = scanRegion(text, rawLen);
  let checks = 1;
  const rootStat = await safeStat(root);

  let dirEnd = 0; // chars of `rest` covered by the deepest existing directory (incl. separators)
  let dirPath = root; // always ends with a separator
  if (rootStat && rootStat.isDirectory()) {
    // 1. Deepest existing directory.
    for (let i = 0; i < rest.length && checks < MAX_FS_CHECKS - 1; i++) {
      if (!SEP.test(rest[i])) continue;
      const segment = rest.slice(dirEnd, i);
      // Windows silently strips trailing dots/spaces, which would make "C:\dir." look valid.
      if (!segment || (WIN && /[. ]$/.test(segment) && segment !== '.' && segment !== '..')) break;
      checks++;
      const st = await safeStat(joinRoot(root, rest.slice(0, i)));
      if (!st || !st.isDirectory()) break;
      let j = i;
      while (j < rest.length && SEP.test(rest[j])) j++;
      dirPath = `${joinRoot(root, rest.slice(0, i))}${P.sep}`;
      dirEnd = j;
      i = j - 1;
    }

    // 2. Longest entry of that directory matching the following text.
    const tail = rest.slice(dirEnd);
    if (tail && checks < MAX_FS_CHECKS) {
      checks++;
      const entries = await safeReaddir(dirPath);
      if (entries) {
        const fold = process.platform === 'linux' ? (s) => s : (s) => s.toLowerCase();
        const lowerTail = fold(tail);
        let best = '';
        for (const name of entries) {
          if (name.length <= best.length || name.length > tail.length) continue;
          if (!lowerTail.startsWith(fold(name))) continue;
          const next = tail[name.length];
          if (next === undefined || BOUNDARY.test(next)) best = name;
        }
        if (best) return { path: dirPath + best, length: rawLen + dirEnd + best.length };
      }
    }

    // 3. Only a directory exists and what follows does not look like a file name.
    if (dirEnd > 0) {
      const g = tail.slice(0, guessEnd(tail));
      if (!g || /^\s/.test(g) || !/\.[A-Za-z0-9]{1,8}$/.test(g)) {
        let len = dirEnd;
        while (len > 0 && SEP.test(rest[len - 1])) len--;
        return { path: stripTrailingSlash(dirPath), length: rawLen + len };
      }
      const rel = rest.slice(0, dirEnd) + g;
      return { path: P.normalize(joinRoot(root, rel)), length: rawLen + rel.length };
    }
  }

  // 4. Best effort: nothing below the root exists.
  const guessed = rest.slice(0, guessEnd(rest)).replace(/[\\/]+$/, '');
  if (!guessed) return rootStat ? { path: stripTrailingSlash(root), length: rawLen } : null;
  return { path: P.normalize(joinRoot(root, guessed)), length: rawLen + guessed.length };
}

async function resolveFileUrl(text) {
  const m = /^file:\/\/[^\s<>"|*]+/i.exec(text);
  if (!m) return null;
  const raw = trimTrailingPunct(m[0]);
  let p;
  try {
    p = fileURLToPath(raw.replace(/^file:\/\/\/([a-zA-Z])\|/i, 'file:///$1:'));
  } catch {
    return null;
  }
  const norm = normalizePath(p);
  return norm ? { path: norm, length: raw.length } : null;
}

// ---------------------------------------------------------------------------------------------
// paths:icon
// ---------------------------------------------------------------------------------------------

const PER_PATH_EXT = new Set(['.app', '.exe', '.lnk', '.ico', '.url', '.cur', '.ani', '.scr', '.appref-ms']);
const iconCache = new Map(); // key -> Promise<string|null>
let dummyDir = null;

async function iconFor(p) {
  const { app } = require('electron');
  try {
    const img = await app.getFileIcon(p, { size: 'small' });
    if (!img || img.isEmpty()) return null;
    return img.toDataURL();
  } catch {
    return null;
  }
}

async function dummyIcon(ext, isDir) {
  try {
    if (!dummyDir) {
      dummyDir = path.join(os.tmpdir(), 'carnet-icons');
      await fsp.mkdir(dummyDir, { recursive: true });
    }
    if (isDir) return iconFor(dummyDir);
    const safeExt = /^\.[a-z0-9_-]{1,16}$/i.test(ext) ? ext : '';
    const file = path.join(dummyDir, `fichier${safeExt}`);
    try { await fsp.access(file); } catch { await fsp.writeFile(file, ''); }
    return iconFor(file);
  } catch {
    return null;
  }
}

function getFileIcon(input) {
  const p = normalizePath(input);
  if (!p) return Promise.resolve(null);
  const ext = path.win32.extname(p).toLowerCase();
  const key0 = PER_PATH_EXT.has(ext) ? `path:${p.toLowerCase()}` : null;
  // Never touch a network path for an icon (SMB / NTLM), and never read the icon a shortcut or
  // Internet shortcut points to (it may be on a remote host): generic icon for the type.
  if (isNonLocalPath(p) || ext === '.lnk' || ext === '.url') {
    const k = `generic:${ext}`;
    if (!iconCache.has(k)) iconCache.set(k, dummyIcon(ext, !ext));
    return iconCache.get(k).then((r) => r || null, () => null);
  }
  const run = async () => {
    const st = await safeStat(p);
    if (st && st.isDirectory()) {
      const k = `dir:${p.toLowerCase()}`;
      if (!iconCache.has(k)) iconCache.set(k, iconFor(p).then((r) => r || dummyIcon('', true)));
      return iconCache.get(k);
    }
    if (st) {
      const k = key0 || `ext:${ext}`;
      if (!iconCache.has(k)) iconCache.set(k, iconFor(p).then((r) => r || dummyIcon(ext, false)));
      return iconCache.get(k);
    }
    // Missing file: generic icon for its extension (folder-like guess when no extension).
    const k = ext ? `missing:${ext}` : 'missing:dir';
    if (!iconCache.has(k)) iconCache.set(k, dummyIcon(ext, !ext));
    return iconCache.get(k);
  };
  return run().then((r) => r || null, () => null);
}

// ---------------------------------------------------------------------------------------------
// Shell actions
// ---------------------------------------------------------------------------------------------

// This main-process check is the authority (a compromised renderer cannot skip it).
// Types that run code, install something, mount an image or redirect to another target when
// opened (programs, scripts for any installed interpreter, shortcuts, installers, help files…).
const RISKY_EXT = new Set(`
  exe com scr pif cpl dll ocx sys drv efi bat cmd btm
  ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psm1 pssc cdxml msh msh1 msh2 mshxml msh1xml msh2xml
  vb vbs vbe js jse mjs cjs wsf wsh ws wsc sct hta jar py pyw pyz pyzw pyc pyo rb rbw pl pm php tcl lua
  ahk au3 a3x shb shs
  msi msp mst msu ppkg wsb msix msixbundle appx appxbundle appinstaller application appref-ms xbap vsto gadget inf reg rgs
  lnk url website scf xnk settingcontent-ms library-ms search-ms searchconnector-ms glk theme themepack deskthemepack
  diagcab diagcfg diagpkg xll xla xlam wll ppa ppam
  chm hlp mht mhtml its rdp ica job ins isp crx vbp
  iso img vhd vhdx
  msc sh bash zsh ksh csh fish jnlp udl iqy oqy rqy dqy slk
  ${process.platform === 'darwin' ? `app command tool workflow wflow action scpt scptd applescript terminal pkg mpkg dmg xip prefpane saver
    fileloc inetloc webloc osax kext mobileconfig shortcut` : ''}
  ${process.platform === 'linux' ? 'desktop run appimage deb rpm flatpak flatpakref snap service' : ''}
`.trim().split(/\s+/).map((e) => `.${e}`));

// Office documents that can carry macros: they open in Office, which may run them.
const MACRO_EXT = new Set(`
  docm dotm xlsm xltm xlsb pptm potm ppsm sldm accdb accde accdr accda mdb mde ade adp
  doc dot xls xlt xlm xlw ppt pot pps
`.trim().split(/\s+/).map((e) => `.${e}`));

// Document/media types opened directly even from a network location (anything else asks first).
const SAFE_REMOTE_EXT = new Set(`
  txt text log md markdown carnet csv tsv json pdf xps oxps
  docx dotx xlsx xltx pptx potx ppsx odt ods odp odg
  png jpg jpeg jfif gif bmp webp tif tiff heic heif avif ico
  mp3 wav flac ogg oga opus m4a aac wma mp4 m4v mkv webm avi mov wmv
`.trim().split(/\s+/).map((e) => `.${e}`));

/** Extension as Windows sees it (it ignores trailing dots and spaces: "x.exe." is x.exe). */
const winExt = (p) => path.win32.extname(p.replace(/[. ]+$/, '')).toLowerCase();

/** UNC paths (\\server\share), device/long paths (\\?\, \\.\): not a plain local file. */
const isNonLocalPath = (p) => /^[\\/]{2}/.test(p);

/**
 * Classifies a file before opening it. `real` is its resolved final path (symbolic links,
 * junctions, subst/mapped drives and 8.3 short names resolved: a mapped network drive resolves
 * to \\server\share), or null when it could not be resolved.
 * @returns {{ type: 'exec'|'macro'|'other', remote: boolean, safeRemote: boolean }}
 */
function classifyOpenTarget(p, real) {
  const exts = [winExt(p)];
  if (real) exts.push(winExt(real));
  const remote = isNonLocalPath(p) || (!!real && isNonLocalPath(real));
  let type = 'other';
  if (exts.some((e) => RISKY_EXT.has(e))) type = 'exec';
  else if (exts.some((e) => MACRO_EXT.has(e))) type = 'macro';
  const safeRemote = type === 'other' && exts.every((e) => SAFE_REMOTE_EXT.has(e));
  return { type, remote, safeRemote };
}

function safeRealpath(p) {
  return withTimeout(fsp.realpath(p).catch(() => null), FS_TIMEOUT_MS, null);
}

async function openPath(win, input) {
  const { shell } = require('electron');
  const p = normalizePath(input); // null for relative paths
  if (!p) return { ok: false, error: t('Chemin non valide (un chemin absolu est requis)') };
  const st = await safeStat(p);
  if (!st) return { ok: false, error: t('Fichier introuvable') };
  // macOS: an application (« X.app ») is a folder.
  if (!st.isDirectory() || (!WIN && RISKY_EXT.has(winExt(p)))) {
    const real = await safeRealpath(p);
    const { type: byName, remote, safeRemote } = classifyOpenTarget(p, real);
    // Elsewhere than on Windows, a program is a file marked as executable, whatever its name.
    const type = !WIN && byName === 'other' && !st.isDirectory() && (st.mode & 0o111) && !safeRemote ? 'exec' : byName;
    const shown = real && real.toLowerCase() !== p.toLowerCase() ? `${p}\n→ ${real}` : p;
    const name = P.basename(real || p);
    if (type === 'exec' && remote) {
      return {
        ok: false,
        blocked: true,
        // Lower-case start: the renderer shows it after « Impossible d'ouvrir « nom » : ».
        error: t('par sécurité, Carnet n\'ouvre pas les programmes, scripts ou raccourcis situés sur un emplacement réseau ({path}). Si vous faites confiance à ce fichier, ouvrez-le depuis l\'Explorateur.',
          { path: real || p }),
      };
    }
    let question = null;
    if (type === 'exec') {
      question = [t('Ouvrir ce programme ?'),
        `${t('« {name} » est un programme, un script ou un raccourci : l\'ouvrir peut exécuter du code sur votre ordinateur. Ne l\'ouvrez que si vous faites confiance à sa provenance.', { name })}\n\n${shown}`];
    } else if (type === 'macro') {
      const text = remote
        ? t('« {name} » est un document Office qui peut contenir des macros et se trouve sur un emplacement réseau. Ne l\'ouvrez que si vous faites confiance à sa provenance.', { name })
        : t('« {name} » est un document Office qui peut contenir des macros. Ne l\'ouvrez que si vous faites confiance à sa provenance.', { name });
      question = [t('Ouvrir ce document ?'), `${text}\n\n${shown}`];
    } else if (remote && !safeRemote) {
      question = [t('Ouvrir ce fichier réseau ?'),
        `${t('« {name} » se trouve sur un emplacement réseau. Ne l\'ouvrez que si vous faites confiance à sa provenance.', { name })}\n\n${shown}`];
    }
    if (question) {
      const { showConfirmBox } = require('./files');
      const go = await showConfirmBox(win, question[0], question[1], t('Ouvrir'), t('Annuler'));
      if (!go) return { ok: false, error: t('Ouverture annulée'), cancelled: true };
    }
  }
  try {
    const err = await shell.openPath(p);
    if (err) return { ok: false, error: t('Impossible d\'ouvrir le fichier : {error}', { error: err }) };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: frenchError(e) };
  }
}

async function showInFolder(input) {
  const { shell } = require('electron');
  const p = normalizePath(input);
  if (!p) return { ok: false, error: t('Chemin non valide') };
  try {
    if (await safeStat(p)) {
      shell.showItemInFolder(p);
      return { ok: true };
    }
    // The file is gone: open the closest existing parent folder instead.
    let dir = P.dirname(p);
    for (let i = 0; i < 32 && dir; i++) {
      const st = await safeStat(dir);
      if (st && st.isDirectory()) {
        const err = await shell.openPath(dir);
        return err ? { ok: false, error: t('Impossible d\'ouvrir le dossier : {error}', { error: err }) } : { ok: true, fallback: dir };
      }
      const parent = P.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return { ok: false, error: t('Dossier introuvable') };
  } catch (e) {
    return { ok: false, error: frenchError(e) };
  }
}

async function openExternal(url) {
  const { shell } = require('electron');
  let u;
  try {
    u = new URL(String(url).trim());
  } catch {
    return { ok: false, error: t('Adresse non valide') };
  }
  if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) {
    return { ok: false, error: t('Seuls les liens web (http, https) et e-mail (mailto) peuvent être ouverts') };
  }
  try {
    await shell.openExternal(u.href, { activate: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: t('Impossible d\'ouvrir le lien : {error}', { error: (e && e.message) || t('erreur inconnue') }) };
  }
}

function registerPathIpc(ipcMain) {
  const { BrowserWindow } = require('electron');
  ipcMain.handle('paths:info', (_e, p) => pathInfo(p));
  ipcMain.handle('paths:resolveCandidate', (_e, text) => resolveCandidate(typeof text === 'string' ? text : '').catch(() => null));
  ipcMain.handle('paths:icon', (_e, p) => getFileIcon(p));
  ipcMain.handle('shell:openPath', (e, p) => openPath(BrowserWindow.fromWebContents(e.sender), p));
  ipcMain.handle('shell:showInFolder', (_e, p) => showInFolder(p));
  ipcMain.handle('shell:openExternal', (_e, url) => openExternal(url));
}

module.exports = {
  expandEnv,
  normalizePath,
  pathInfo,
  resolveCandidate,
  getFileIcon,
  openPath,
  showInFolder,
  openExternal,
  registerPathIpc,
  // exported for tests
  _internal: { classifyOpenTarget, RISKY_EXT, MACRO_EXT },
};
