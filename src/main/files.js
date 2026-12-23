'use strict';
// File I/O for Carnet's main process: text decoding/encoding, EOL handling, atomic writes,
// open/save dialogs and small JSON state files (userData/state/<key>.json).

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { t, getLocale } = require('./i18n');

const MB = 1024 * 1024;
const LARGE_FILE_BYTES = 3 * MB; // renderer switches to its "large file" mode above this
const MAX_FILE_BYTES = 50 * MB; // refuse to open above this

const ENCODINGS = new Set(['utf8', 'utf16le', 'utf16be', 'latin1']);
const EOLS = { crlf: '\r\n', lf: '\n', cr: '\r' };

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/**
 * Turns a Node fs error into a short sentence suitable for the UI, in the current UI language
 * (the name is historical: the text is French or English, see ./i18n).
 */
function frenchError(err, subject = 'fichier') {
  const code = err && err.code;
  const isDir = subject === 'dossier';
  switch (code) {
    case 'ENOENT':
      return isDir ? t('Dossier introuvable') : t('Fichier introuvable');
    case 'ENOTDIR':
      return t('Chemin introuvable');
    case 'EACCES':
    case 'EPERM':
      return t('Accès refusé');
    case 'EBUSY':
    case 'ETXTBSY':
      return t('Le fichier est utilisé par un autre programme');
    case 'EISDIR':
      return t('Ce chemin désigne un dossier, pas un fichier');
    case 'ENOSPC':
      return t('Espace disque insuffisant');
    case 'EROFS':
      return t('Le support est en lecture seule');
    case 'ENAMETOOLONG':
      return t('Le chemin est trop long');
    case 'EINVAL':
      return t('Chemin non valide');
    case 'EMFILE':
    case 'ENFILE':
      return t('Trop de fichiers ouverts');
    case 'ETIMEDOUT':
    case 'ECONNRESET':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'EHOSTDOWN':
      return t('Emplacement réseau inaccessible');
    case 'EEXIST':
      return t('Un fichier portant ce nom existe déjà');
    case 'EIO':
      return t('Erreur de lecture ou d\'écriture sur le support');
    default:
      if (err && err.carnetMessage) return err.carnetMessage;
      return (err && err.message) ? t('Erreur inattendue ({code})', { code: code || err.message }) : t('Erreur inattendue');
  }
}

/** Error with a user-facing (already translated) message that survives the IPC boundary readably. */
function userError(message, code) {
  const err = new Error(message);
  if (code) err.code = code;
  err.carnetMessage = message;
  return err;
}

function formatMegabytes(bytes) {
  return (bytes / MB).toLocaleString(getLocale(), { maximumFractionDigits: 1 });
}

// ---------------------------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------------------------

// A BOM-less UTF-16 guess needs a real sample: on a handful of bytes ("a\0b\r\n") NUL bytes
// prove nothing, and a wrong guess corrupts the file on save.
const MIN_UTF16_SNIFF_BYTES = 16;

/** Heuristic for BOM-less UTF-16: lots of NUL bytes on one parity only (ASCII-range text). */
function sniffUtf16(buf) {
  // An odd byte count cannot be UTF-16 (a code unit is two bytes).
  if (buf.length % 2 !== 0 || buf.length < MIN_UTF16_SNIFF_BYTES) return null;
  const len = Math.min(buf.length, 64 * 1024);
  let zeroEven = 0;
  let zeroOdd = 0;
  for (let i = 0; i < len; i += 2) {
    if (buf[i] === 0) zeroEven++;
    if (buf[i + 1] === 0) zeroOdd++;
  }
  const pairs = len / 2;
  if (zeroOdd / pairs > 0.3 && zeroEven / pairs < 0.05) return 'utf16le';
  if (zeroEven / pairs > 0.3 && zeroOdd / pairs < 0.05) return 'utf16be';
  return null;
}

function swapBytes16(buf) {
  const even = buf.length & ~1;
  const swapped = Buffer.allocUnsafe(even);
  for (let i = 0; i < even; i += 2) {
    swapped[i] = buf[i + 1];
    swapped[i + 1] = buf[i];
  }
  return swapped;
}

/**
 * Strict decode (no BOM stripping: callers strip the BOM themselves, so a second BOM in the
 * content is kept as U+FEFF). Returns null when the bytes are not valid in that encoding.
 */
function decodeStrict(label, bytes) {
  try {
    return new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Lenient decode (invalid sequences become U+FFFD). Only used when the BOM leaves no doubt. */
function decodeLenient(label, bytes) {
  return new TextDecoder(label, { ignoreBOM: true }).decode(bytes);
}

/** UTF-8 when valid, else legacy "ANSI" (Windows-1252, what Notepad calls ANSI on French systems). */
function decodeUtf8OrAnsi(buf) {
  const utf8 = decodeStrict('utf-8', buf);
  if (utf8 !== null) return { content: utf8, encoding: 'utf8', bom: false };
  return { content: new TextDecoder('windows-1252').decode(buf), encoding: 'latin1', bom: false };
}

/** Decodes UTF-16 (`be` = big endian) or returns null when the bytes are not valid UTF-16. */
function decodeUtf16(bytes, be) {
  if (bytes.length % 2 !== 0) return null;
  return decodeStrict('utf-16le', be ? swapBytes16(bytes) : bytes);
}

function detectRaw(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    const body = buf.subarray(3);
    const strict = decodeStrict('utf-8', body);
    // A UTF-8 BOM followed by invalid UTF-8: keep UTF-8 (the BOM says so) but the decode is lossy.
    return { content: strict !== null ? strict : decodeLenient('utf-8', body), encoding: 'utf8', bom: true };
  }
  const le = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe;
  const be = buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff;
  if (le || be) {
    // Never claim UTF-16 for an odd byte count or invalid UTF-16 (lone surrogates): such a file is
    // not UTF-16 (or is truncated). Windows-1252 maps every byte, so the fallback is lossless.
    const text = decodeUtf16(buf.subarray(2), be);
    if (text !== null) return { content: text, encoding: le ? 'utf16le' : 'utf16be', bom: true };
    return decodeUtf8OrAnsi(buf);
  }
  const sniffed = sniffUtf16(buf);
  if (sniffed) {
    const text = decodeUtf16(buf, sniffed === 'utf16be');
    if (text !== null) return { content: text, encoding: sniffed, bom: false };
  }
  return decodeUtf8OrAnsi(buf);
}

/**
 * Detects the encoding of a buffer and decodes it. `lossy` is true when saving the decoded text
 * back with the same encoding would not reproduce the original bytes (the renderer warns).
 * @returns {{ content: string, encoding: 'utf8'|'utf16le'|'utf16be'|'latin1', bom: boolean, lossy: boolean }}
 */
function decodeBuffer(buf) {
  const res = detectRaw(buf);
  // Ground truth: re-encode and compare. Cheap (one Buffer pass) and catches every lossy path.
  const back = encodeText(res.content, res.encoding, res.bom);
  res.lossy = back.encoding !== res.encoding || !back.data.equals(buf);
  return res;
}

/** Counts line breaks of each kind (a CR followed by LF counts as one CRLF). */
function countEols(text) {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0, n = text.length; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) { crlf++; i++; } else cr++;
    } else if (c === 10) {
      lf++;
    }
  }
  return { crlf, lf, cr };
}

function eolFromCounts({ crlf, lf, cr }) {
  if (crlf === 0 && lf === 0 && cr === 0) return DEFAULT_EOL;
  if (crlf >= lf && crlf >= cr) return 'crlf';
  if (lf >= cr) return 'lf';
  return 'cr';
}

/**
 * True when the text uses more than one kind of line break (e.g. CRLF rows with LF inside
 * quoted CSV cells, or stray lone CRs): saving rewrites them all with the single detected EOL.
 */
function isMixedEol(counts) {
  return (counts.crlf > 0) + (counts.lf > 0) + (counts.cr > 0) > 1;
}

/** Majority vote between CRLF, LF and CR. Defaults to CRLF (Windows) when there are no line breaks. */
function detectEol(text) {
  return eolFromCounts(countEols(text));
}

function normalizeEol(text) {
  return text.indexOf('\r') === -1 ? text : text.replace(/\r\n?/g, '\n');
}

function kindForPath(p) {
  return path.extname(p).toLowerCase() === '.carnet' ? 'carnet' : 'text';
}

// ---------------------------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------------------------

// Windows-1252 code points for bytes 0x80..0x9F (undefined slots map to the C1 control itself,
// as the WHATWG decoder does, so a decode/encode round trip is lossless).
const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];
const CP1252_REVERSE = new Map(CP1252_HIGH.map((cp, i) => [cp, 0x80 + i]));

/** Encodes to Windows-1252; returns null when a character is not representable. */
function encodeCp1252(text) {
  const out = Buffer.allocUnsafe(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out[i] = c;
    else {
      const b = CP1252_REVERSE.get(c);
      if (b === undefined) return null;
      out[i] = b;
    }
  }
  return out;
}

/**
 * Encodes `text` (already using the target EOL) with the requested encoding.
 * Falls back to UTF-8 when the text cannot be represented in Windows-1252.
 * @returns {{ data: Buffer, encoding: string, bom: boolean }}
 */
function encodeText(text, encoding, bom) {
  let enc = ENCODINGS.has(encoding) ? encoding : 'utf8';
  let withBom = !!bom;
  let body;
  if (enc === 'latin1') {
    body = encodeCp1252(text);
    if (!body) { enc = 'utf8'; withBom = false; } else withBom = false; // ANSI has no BOM
  }
  if (enc === 'utf8') body = Buffer.from(text, 'utf8');
  else if (enc === 'utf16le') body = Buffer.from(text, 'utf16le');
  else if (enc === 'utf16be') {
    body = Buffer.from(text, 'utf16le');
    for (let i = 0; i + 1 < body.length; i += 2) {
      const t = body[i];
      body[i] = body[i + 1];
      body[i + 1] = t;
    }
  }
  if (withBom) {
    const boms = { utf8: [0xef, 0xbb, 0xbf], utf16le: [0xff, 0xfe], utf16be: [0xfe, 0xff] };
    body = Buffer.concat([Buffer.from(boms[enc]), body]);
  }
  return { data: body, encoding: enc, bom: withBom };
}

// ---------------------------------------------------------------------------------------------
// Atomic writes
// ---------------------------------------------------------------------------------------------

/** End of line of new documents. */
const DEFAULT_EOL = process.platform === 'win32' ? 'crlf' : 'lf';

const isPermissionError = (err) => !!err && ['EPERM', 'EACCES', 'EBUSY'].includes(err.code);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** Writes in place without recreating the file (works for hidden files, keeps ACLs/hard links). */
async function writeInPlace(target, data) {
  let fh;
  try {
    fh = await fsp.open(target, 'r+');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    fh = await fsp.open(target, 'w');
  }
  try {
    await fh.truncate(0);
    await fh.writeFile(data);
    await fh.sync().catch(() => {});
  } finally {
    await fh.close().catch(() => {});
  }
}

async function renameWithRetry(from, to) {
  // Antivirus / indexers briefly lock freshly written files on Windows.
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      if (!isPermissionError(err) || attempt >= 4) throw err;
      await delay(40 * (attempt + 1));
    }
  }
}

/**
 * Atomic write: temp file in the same directory + rename. Falls back to an in-place write when the
 * temp file cannot be created or renamed because of permissions. Returns the path really written
 * (symbolic links are resolved so the link itself is preserved).
 */
async function writeFileAtomic(target, data) {
  let real = target;
  try { real = await fsp.realpath(target); } catch { /* new file */ }
  const dir = path.dirname(real);
  const tmp = path.join(dir, `.${path.basename(real)}.${crypto.randomBytes(4).toString('hex')}.carnet-tmp`);
  let fh = null;
  try {
    fh = await fsp.open(tmp, 'wx');
    await fh.writeFile(data);
    await fh.sync().catch(() => {});
    await fh.close();
    fh = null;
  } catch (err) {
    if (fh) await fh.close().catch(() => {});
    await fsp.unlink(tmp).catch(() => {});
    if (isPermissionError(err)) {
      await writeInPlace(real, data);
      return real;
    }
    throw err;
  }
  try {
    await renameWithRetry(tmp, real);
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    if (isPermissionError(err)) {
      await writeInPlace(real, data);
      return real;
    }
    throw err;
  }
  return real;
}

/** Overwrites an open file handle with `data` (write from offset 0, then cut to length, then flush). */
async function overwriteHandle(fh, data) {
  let off = 0;
  while (off < data.length) {
    const { bytesWritten } = await fh.write(data, off, data.length - off, off);
    if (!bytesWritten) throw Object.assign(new Error('short write'), { code: 'EIO' });
    off += bytesWritten;
  }
  await fh.truncate(data.length);
  // Flush to disk. A real I/O failure is reported; "not supported" (some network/virtual file
  // systems) is not, the data was written.
  await fh.sync().catch((err) => {
    if (err && (err.code === 'EIO' || err.code === 'ENOSPC')) throw err;
  });
}

async function unlinkWithRetry(p) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fsp.unlink(p);
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return true;
      if (!isPermissionError(err)) return false;
      await delay(40 * (attempt + 1));
    }
  }
  return false;
}

/**
 * Saves over an EXISTING file without replacing it, so everything attached to the file itself is
 * kept: explicit ACL, hard links, creation time, hidden/system attributes, alternate data streams.
 * Safety net: the previous content is first copied to a backup file next to it (on disk, so it
 * survives a crash); the original is then rewritten in place and flushed; on failure the old
 * content is written back. The backup is deleted on success.
 * Returns the path really written, or null when the file does not exist (caller creates it).
 */
async function writeExistingInPlace(real, data) {
  let fh;
  try {
    fh = await fsp.open(real, 'r+'); // r+ (not w): works on hidden files and does not recreate
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  let backupPath = null;
  let backupData = null;
  try {
    const dir = path.dirname(real);
    const candidate = path.join(dir, `.${path.basename(real)}.${crypto.randomBytes(4).toString('hex')}.carnet-bak`);
    try {
      await fsp.copyFile(real, candidate, fs.constants.COPYFILE_EXCL);
      backupPath = candidate;
    } catch (err) {
      await fsp.unlink(candidate).catch(() => {});
      if (err.code === 'ENOSPC') throw err; // the in-place write would most likely fail too
      // Folder not writable (file writable): keep the old content in memory instead.
      const { size } = await fh.stat();
      if (size > MAX_FILE_BYTES * 2) throw err;
      backupData = await fsp.readFile(real);
    }
    try {
      await overwriteHandle(fh, data);
    } catch (err) {
      // Put the previous content back; keep the backup file if that fails too.
      let restored = false;
      try {
        const old = backupData || (await fsp.readFile(backupPath));
        await overwriteHandle(fh, old);
        restored = true;
      } catch { /* reported below */ }
      if (!restored && backupPath) {
        const e = userError(
          t('{error}. L\'enregistrement a échoué et le fichier est peut-être incomplet ; une copie de son ancien contenu a été conservée : {path}',
            { error: frenchError(err), path: backupPath }),
          'ECARNETBACKUP', // own code so frenchError keeps this message
        );
        backupPath = null; // do not delete it
        throw e;
      }
      throw err;
    }
  } finally {
    await fh.close().catch(() => {});
    if (backupPath) await unlinkWithRetry(backupPath);
  }
  return real;
}

/**
 * Saves a user document. Existing files are rewritten in place (with a backup, see
 * writeExistingInPlace) so that their identity and metadata survive; new files are created
 * atomically (temp + rename). Symbolic links are resolved so the link itself is preserved.
 */
async function writeDocumentFile(target, data) {
  let real = target;
  try { real = await fsp.realpath(target); } catch { /* new file */ }
  const written = await writeExistingInPlace(real, data);
  if (written) return written;
  return writeFileAtomic(real, data);
}

// ---------------------------------------------------------------------------------------------
// Read / save
// ---------------------------------------------------------------------------------------------

function isAbsoluteWindowsPath(p) {
  return typeof p === 'string' && (/^[a-zA-Z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(p));
}

/** Reads a text file and returns a FileData object. Throws French errors. */
async function readTextFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw userError(t('Chemin non valide'), 'EINVAL');
  const full = path.resolve(filePath);
  let st;
  try {
    st = await fsp.stat(full);
  } catch (err) {
    throw userError(t('{error} : {path}', { error: frenchError(err), path: full }), err.code);
  }
  if (st.isDirectory()) throw userError(t('Ce chemin désigne un dossier, pas un fichier : {path}', { path: full }), 'EISDIR');
  if (st.size > MAX_FILE_BYTES) {
    throw userError(
      t('Le fichier « {name} » est trop volumineux ({size} Mo). Carnet ouvre les fichiers jusqu\'à {max} Mo.', {
        name: path.basename(full), size: formatMegabytes(st.size), max: MAX_FILE_BYTES / MB,
      }),
      'EFBIG',
    );
  }
  let buf;
  try {
    buf = await fsp.readFile(full);
  } catch (err) {
    throw userError(t('{error} : {path}', { error: frenchError(err), path: full }), err.code);
  }
  const { content, encoding, bom, lossy } = decodeBuffer(buf);
  const eolCounts = countEols(content);
  return {
    path: full,
    name: path.basename(full),
    content: normalizeEol(content),
    encoding,
    bom,
    // true: re-saving with the same encoding would not give back the original bytes.
    lossy,
    eol: eolFromCounts(eolCounts),
    // true: several kinds of line breaks; saving unifies them to `eol` (renderer warns once).
    mixedEol: isMixedEol(eolCounts),
    size: buf.length,
    mtimeMs: st.mtimeMs,
    kind: kindForPath(full),
    tooLarge: buf.length > LARGE_FILE_BYTES,
  };
}

/** FileData for a path that does not exist yet (e.g. `carnet nouveau.txt` on the command line). */
function newFileData(filePath) {
  const full = path.resolve(filePath);
  return {
    path: full,
    name: path.basename(full),
    content: '',
    encoding: 'utf8',
    bom: false,
    lossy: false,
    eol: DEFAULT_EOL,
    mixedEol: false,
    size: 0,
    mtimeMs: 0,
    kind: kindForPath(full),
    tooLarge: false,
    isNew: true,
  };
}

/**
 * Saves `content` ('\n' line endings) to `path`.
 * @returns {Promise<{ok: true, path, mtimeMs, size, encoding, bom} | {ok: false, error: string}>}
 */
async function saveTextFile(opts) {
  try {
    const { path: target, content } = opts || {};
    if (!isAbsoluteWindowsPath(target) && !(typeof target === 'string' && path.isAbsolute(target))) {
      return { ok: false, error: t('Chemin non valide') };
    }
    if (typeof content !== 'string') return { ok: false, error: t('Contenu non valide') };
    const full = path.resolve(target);
    const isCarnet = kindForPath(full) === 'carnet';
    const eol = EOLS[opts.eol] ? opts.eol : DEFAULT_EOL;
    // .carnet is always UTF-8 JSON without BOM (format contract).
    const encoding = isCarnet ? 'utf8' : opts.encoding;
    const bom = isCarnet ? false : !!opts.bom;
    const normalized = normalizeEol(content);
    const text = eol === 'lf' ? normalized : normalized.replace(/\n/g, EOLS[eol]);
    const encoded = encodeText(text, encoding, bom);
    try {
      const st = await fsp.stat(full);
      if (st.isDirectory()) return { ok: false, error: t('Ce chemin désigne un dossier, pas un fichier') };
    } catch (err) {
      if (err.code !== 'ENOENT') return { ok: false, error: frenchError(err) };
      try {
        const dirSt = await fsp.stat(path.dirname(full));
        if (!dirSt.isDirectory()) return { ok: false, error: t('Dossier introuvable') };
      } catch (dirErr) {
        return { ok: false, error: frenchError(dirErr, 'dossier') };
      }
    }
    const written = await writeDocumentFile(full, encoded.data);
    const st = await fsp.stat(written);
    return { ok: true, path: full, mtimeMs: st.mtimeMs, size: st.size, encoding: encoded.encoding, bom: encoded.bom };
  } catch (err) {
    return { ok: false, error: frenchError(err) };
  }
}

// ---------------------------------------------------------------------------------------------
// JSON state files (userData/state/<key>.json)
// ---------------------------------------------------------------------------------------------

const STATE_KEY_RE = /^[a-z0-9_-]+$/i;
const stateQueues = new Map();
let stateDirPath = null;

function stateDir() {
  if (!stateDirPath) {
    const { app } = require('electron');
    stateDirPath = path.join(app.getPath('userData'), 'state');
  }
  return stateDirPath;
}

function validStateKey(key) {
  return typeof key === 'string' && key.length <= 64 && STATE_KEY_RE.test(key);
}

async function readState(key) {
  if (!validStateKey(key)) return null;
  // Wait for a pending write of the same key so a load never sees stale data.
  await (stateQueues.get(key) || Promise.resolve()).catch(() => {});
  const file = path.join(stateDir(), `${key}.json`);
  let raw;
  try {
    raw = await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    // Keep the corrupt file aside for diagnosis instead of silently losing it.
    await fsp.rename(file, `${file}.corrupt`).catch(() => {});
    return null;
  }
}

/** Serialised (per key) atomic JSON write. Resolves to true on success. */
function writeState(key, value) {
  if (!validStateKey(key)) return Promise.resolve(false);
  let json;
  try {
    json = JSON.stringify(value === undefined ? null : value);
  } catch {
    return Promise.resolve(false);
  }
  const prev = stateQueues.get(key) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      await fsp.mkdir(stateDir(), { recursive: true });
      await writeFileAtomic(path.join(stateDir(), `${key}.json`), Buffer.from(json, 'utf8'));
      return true;
    })
    .catch((err) => {
      console.error(`[carnet] state save failed (${key}):`, err && err.message);
      return false;
    });
  stateQueues.set(key, next);
  next.finally(() => { if (stateQueues.get(key) === next) stateQueues.delete(key); });
  return next;
}

/** Resolves once every queued state write has finished (used before quitting). */
async function whenStateIdle() {
  while (stateQueues.size) await Promise.allSettled([...stateQueues.values()]);
}

/** Synchronous variant used while quitting (no event loop guarantee). */
function writeStateSync(key, value) {
  if (!validStateKey(key)) return false;
  try {
    fs.mkdirSync(stateDir(), { recursive: true });
    const file = path.join(stateDir(), `${key}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------------------------

// Filter names are translated when a dialog opens (the UI language can change at any time).
const openFilters = () => [
  { name: t('Documents Carnet et texte'), extensions: ['carnet', 'txt', 'md', 'log'] },
  { name: t('Documents Carnet'), extensions: ['carnet'] },
  { name: t('Documents texte'), extensions: ['txt'] },
  { name: t('Tous les fichiers'), extensions: ['*'] },
];

const SAVE_KINDS = {
  text: {
    ext: '.txt',
    filters: () => [
      { name: t('Documents texte'), extensions: ['txt'] },
      { name: t('Tous les fichiers'), extensions: ['*'] },
    ],
  },
  carnet: {
    ext: '.carnet',
    filters: () => [
      { name: t('Documents Carnet'), extensions: ['carnet'] },
      { name: t('Documents Markdown'), extensions: ['md', 'markdown'] },
    ],
  },
  markdown: {
    ext: '.md',
    filters: () => [
      { name: t('Documents Markdown'), extensions: ['md', 'markdown'] },
      { name: t('Tous les fichiers'), extensions: ['*'] },
    ],
  },
};
const REPLACEABLE_EXTS = new Set(['.txt', '.text', '.md', '.markdown', '.log', '.carnet']);

let lastDirectory = null;
let lastDirectoryLoaded = false;

async function getLastDirectory() {
  if (!lastDirectoryLoaded) {
    lastDirectoryLoaded = true;
    const saved = await readState('dialogs');
    if (saved && typeof saved.lastDirectory === 'string') lastDirectory = saved.lastDirectory;
  }
  if (lastDirectory) {
    try {
      if ((await fsp.stat(lastDirectory)).isDirectory()) return lastDirectory;
    } catch { /* gone */ }
  }
  const { app } = require('electron');
  return app.getPath('documents');
}

function rememberDirectory(dir) {
  if (!dir || dir === lastDirectory) return;
  lastDirectory = dir;
  lastDirectoryLoaded = true;
  writeState('dialogs', { lastDirectory: dir });
}

/** Returns a file name forced to the extension required by `kind`. */
function withKindExtension(fileName, kind, rich = false) {
  const spec = SAVE_KINDS[kind] || SAVE_KINDS.text;
  const ext = path.extname(fileName);
  const lower = ext.toLowerCase();
  // A formatted document can be saved in either format: the extension chosen decides.
  if (rich && kind !== 'text' && ['.carnet', '.md', '.markdown'].includes(lower)) return fileName;
  if (kind === 'text') {
    if (!ext || lower === '.carnet') return fileName.slice(0, fileName.length - ext.length) + '.txt';
    return fileName; // keep .log, .ini, .csv… when saving as plain text
  }
  if (kind === 'markdown' && (lower === '.md' || lower === '.markdown')) return fileName;
  if (lower === spec.ext) return fileName;
  if (REPLACEABLE_EXTS.has(lower)) return fileName.slice(0, fileName.length - ext.length) + spec.ext;
  return fileName + spec.ext;
}

async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

/** Shows the native "Ouvrir" dialog and returns FileData[] (failures are reported in a message box). */
async function showOpenDialog(win) {
  const { dialog } = require('electron');
  const opts = {
    title: t('Ouvrir'),
    defaultPath: await getLastDirectory(),
    buttonLabel: t('Ouvrir'),
    filters: openFilters(),
    properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
  };
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths || !res.filePaths.length) return [];
  rememberDirectory(path.dirname(res.filePaths[0]));
  const out = [];
  const failures = [];
  for (const p of res.filePaths) {
    try {
      out.push(await readTextFile(p));
    } catch (err) {
      failures.push(err.carnetMessage || frenchError(err));
    }
  }
  if (failures.length) await showErrorBox(win, t('Impossible d\'ouvrir certains fichiers'), failures.join('\n'));
  return out;
}

/** Shows the native "Enregistrer sous" dialog. Returns the chosen absolute path or null. */
async function showSaveDialog(win, { defaultPath, kind, rich } = {}) {
  const { dialog } = require('electron');
  const k = SAVE_KINDS[kind] ? kind : 'text';
  const spec = SAVE_KINDS[k];
  let dir = await getLastDirectory();
  let name = t('Sans titre');
  if (typeof defaultPath === 'string' && defaultPath.trim()) {
    const dp = defaultPath.trim();
    if (path.isAbsolute(dp) || /^[a-zA-Z]:[\\/]/.test(dp)) {
      dir = path.dirname(dp);
      name = path.basename(dp);
    } else {
      name = path.basename(dp);
    }
    name = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '') || t('Sans titre');
  }
  if (!(await exists(dir))) dir = await getLastDirectory();
  const opts = {
    title: t('Enregistrer sous'),
    defaultPath: path.join(dir, withKindExtension(name, k)),
    buttonLabel: t('Enregistrer'),
    filters: rich && k === 'markdown' ? [spec.filters()[0], SAVE_KINDS.carnet.filters()[0]] : spec.filters(),
    properties: ['showOverwriteConfirmation', 'dontAddToRecent'],
  };
  const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (res.canceled || !res.filePath) return null;
  let chosen = res.filePath;
  const fixed = path.join(path.dirname(chosen), withKindExtension(path.basename(chosen), k, !!rich));
  if (fixed !== chosen) {
    // We changed the name after the dialog's own overwrite check: confirm ourselves.
    if (await exists(fixed)) {
      const answer = await showConfirmBox(
        win,
        t('Confirmer l\'enregistrement'),
        t('« {name} » existe déjà.\nVoulez-vous le remplacer ?', { name: path.basename(fixed) }),
      );
      if (!answer) return null;
    }
    chosen = fixed;
  }
  rememberDirectory(path.dirname(chosen));
  return chosen;
}

async function showErrorBox(win, message, detail) {
  const { dialog } = require('electron');
  const opts = { type: 'error', title: 'Carnet', message, detail, buttons: [t('OK')], noLink: true };
  try {
    if (win && !win.isDestroyed()) await dialog.showMessageBox(win, opts);
    else await dialog.showMessageBox(opts);
  } catch { /* window closed meanwhile */ }
}

async function showConfirmBox(win, message, detail, confirmLabel = t('Oui'), cancelLabel = t('Non')) {
  const { dialog } = require('electron');
  const opts = {
    type: 'warning', title: 'Carnet', message, detail, buttons: [confirmLabel, cancelLabel],
    defaultId: 1, cancelId: 1, noLink: true,
  };
  const res = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return res.response === 0;
}

// ---------------------------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------------------------

function registerFileIpc(ipcMain) {
  const { BrowserWindow } = require('electron');
  const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
  ipcMain.handle('files:read', (_e, p) => readTextFile(p));
  ipcMain.handle('files:save', (_e, opts) => saveTextFile(opts));
  ipcMain.handle('files:openDialog', (e) => showOpenDialog(winOf(e)));
  ipcMain.handle('files:saveDialog', (e, opts) => showSaveDialog(winOf(e), opts || {}));
}

module.exports = {
  LARGE_FILE_BYTES,
  MAX_FILE_BYTES,
  frenchError,
  userError,
  decodeBuffer,
  detectEol,
  normalizeEol,
  encodeText,
  kindForPath,
  writeFileAtomic,
  readTextFile,
  newFileData,
  saveTextFile,
  readState,
  writeState,
  writeStateSync,
  whenStateIdle,
  validStateKey,
  withKindExtension,
  showOpenDialog,
  showSaveDialog,
  showErrorBox,
  showConfirmBox,
  registerFileIpc,
};
