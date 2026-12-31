'use strict';
// Spell checking engine: Hunspell (WebAssembly, bundled by build.mjs into dist/spell/hunspell.cjs) with the
// French (Dicollecte) and English (SCOWL) dictionaries shipped in dist/spell. Works offline.
// Chromium's own checker can't be queried word by word on Windows, checks every enabled language at once and
// only looks again at a word when the user types in it: Carnet draws its own marks instead (renderer:
// editor/ext/spellcheck.js), which asks here with 'spell:check' / 'spell:suggest'.
// The personal dictionary stays Chromium's one (session.addWordToSpellCheckerDictionary), so words added with
// earlier versions of Carnet are still known.
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', 'dist', 'spell');
const LANGS = new Set(['fr', 'en']);
const MAX_WORDS = 5000;
const MAX_LENGTH = 60;

let factory = null;               // Promise<HunspellFactory>
const engines = new Map();        // lang → Promise<Hunspell>
const custom = new Set();         // personal words, lower case

function engine(lang) {
  if (!LANGS.has(lang)) return Promise.reject(new Error('unknown language'));
  if (!engines.has(lang)) {
    const p = (async () => {
      if (!factory) factory = require(path.join(DIR, 'hunspell.cjs')).loadModule();
      const f = await factory;
      const [aff, dic] = await Promise.all(['aff', 'dic'].map((e) => fs.promises.readFile(path.join(DIR, `${lang}.${e}`))));
      return f.create(f.mountBuffer(aff), f.mountBuffer(dic));
    })();
    p.catch((err) => { engines.delete(lang); factory = null; console.warn('[carnet] spell checker:', err && err.message); });
    engines.set(lang, p);
  }
  return engines.get(lang);
}

const plain = (w) => w.replace(/[’ʼ]/g, "'").normalize('NFC');
const ELISION = /^(?:[ldjmtsnc]|qu|jusqu|lorsqu|puisqu|quoiqu)'(?=.)/i;
/** French endings joined with a hyphen: « dis-moi », « a-t-il », « celui-là ». */
const HYPHEN_PARTS = new Set(['t', 'je', 'tu', 'il', 'elle', 'on', 'nous', 'vous', 'ils', 'elles', 'ce', 'ci', 'là', 'le', 'la', 'les', 'lui', 'leur', 'moi', 'toi', 'y', 'en']);

function known(h, lang, raw) {
  const w = plain(raw);
  if (custom.has(w.toLowerCase()) || h.spell(w)) return true;
  if (lang === 'fr') {
    const m = ELISION.exec(w);
    if (m) return known(h, lang, w.slice(m[0].length));
  } else if (/'s$/i.test(w)) return known(h, lang, w.slice(0, -2));
  if (w.includes('-')) {
    return w.split('-').every((p) => p && ((lang === 'fr' && HYPHEN_PARTS.has(p.toLowerCase())) || known(h, lang, p)));
  }
  return false;
}

const isWord = (w) => typeof w === 'string' && w.length > 0 && w.length <= MAX_LENGTH;

/** The misspelled words of the list. */
async function check(lang, words) {
  const h = await engine(lang);
  return (Array.isArray(words) ? words.slice(0, MAX_WORDS) : []).filter((w) => isWord(w) && !known(h, lang, w));
}

const ALPHABET = { fr: 'abcdefghijklmnopqrstuvwxyzàâçéèêëîïôùûœ', en: 'abcdefghijklmnopqrstuvwxyz' };

/** Corrections in Hunspell's order, then known words one edit away that it missed. The renderer ranks them. */
async function suggest(lang, word) {
  if (!isWord(word)) return [];
  const h = await engine(lang);
  const w = plain(word);
  const prefix = lang === 'fr' ? (ELISION.exec(w)?.[0] || '') : '';
  const base = w.slice(prefix.length);
  const out = [...h.suggest(w)];
  if (prefix) out.push(...h.suggest(base).map((s) => prefix + s));
  if (base.length >= 3 && base.length <= 20) {
    const low = base.toLowerCase();
    const cased = base[0] !== low[0] ? (s) => s[0].toUpperCase() + s.slice(1) : (s) => s;
    const tried = new Set([low]);
    const add = (s) => { if (s && !tried.has(s)) { tried.add(s); if (h.spell(s)) out.push(prefix + cased(s)); } };
    for (let i = 0; i <= low.length; i++) {
      const a = low.slice(0, i); const b = low.slice(i);
      if (b) add(a + b.slice(1));
      if (b.length > 1) add(a + b[1] + b[0] + b.slice(2));
      for (const c of ALPHABET[lang]) { add(a + c + b); if (b) add(a + c + b.slice(1)); }
    }
  }
  return [...new Set(out.map(plain))].filter((s) => s !== w).slice(0, 60);
}

function register({ ipcMain, winOf }) {
  const safe = (fn, fallback) => async (e, ...args) => {
    if (!winOf(e)) return fallback;
    try { return await fn(e, ...args); } catch { return fallback; }
  };
  let seeded = null;
  // macOS has no Chromium dictionary to list: Carnet keeps its own there.
  const own = process.platform === 'darwin' ? path.join(require('electron').app.getPath('userData'), 'dictionary.json') : null;
  const seed = (e) => {
    if (own) {
      seeded ??= fs.promises.readFile(own, 'utf8').then((s) => JSON.parse(s).forEach((w) => custom.add(String(w))), () => {}).catch(() => {});
      return seeded;
    }
    seeded ??= Promise.resolve(e.sender.session.listWordsInSpellCheckerDictionary())
      .then((l) => l.forEach((w) => custom.add(plain(w).toLowerCase())), () => {});
    return seeded;
  };
  ipcMain.handle('spell:check', safe(async (e, lang, words) => { await seed(e); return check(lang, words); }, null));
  ipcMain.handle('spell:suggest', safe((_e, lang, word) => suggest(lang, word), []));
  ipcMain.handle('spell:addWord', safe(async (e, word) => {
    if (!isWord(word) || /\s/.test(word)) return false;
    const w = plain(word);
    if (own) {
      await seed(e);
      await fs.promises.writeFile(own, JSON.stringify([...custom, w.toLowerCase()]));
    } else if (e.sender.session.addWordToSpellCheckerDictionary(w) === false) return false;
    custom.add(w.toLowerCase());
    return true;
  }, false));
}

/**
 * Chromium's checker is never used, but on Linux it would download a dictionary for each session at the first launch.
 * To call as soon as the session exists. The personal dictionary keeps working.
 */
function stopBuiltIn(ses) {
  ses.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
  ses.setSpellCheckerLanguages([]);
}

module.exports = { stopBuiltIn, register, check, suggest };
