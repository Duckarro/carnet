// UI language. French is the source language: every visible string is written in French in the code
// and wrapped in t(); the French text itself is the lookup key of the other languages' dictionaries.
//
//   t('Enregistrer')                                  → 'Save' in English
//   t('Impossible d’ouvrir « {name} ».', { name })    → placeholders {name} are filled in both languages
//   tp(n, '{n} caractère', '{n} caractères', { n })   → plural (fr: 0 and 1 are singular; en: only 1)
//
// A key missing from a dictionary falls back to the French text (never throws), and is reported once in the
// console in development so it can be added. Dictionaries: src/renderer/i18n/en/*.js (one file per area,
// each `export default { 'French text': 'English text', … }`), merged by src/renderer/i18n/en/index.js.
// Never translate document content (what the user typed, file names, the text written into files).
import EN from './i18n/en/index.js';
import { platformText } from './platform.js';
import { titleCase } from './titleCase.js';

export const LANGUAGES = Object.freeze([
  { id: 'fr', label: 'Français' },
  { id: 'en', label: 'English' },
]);
export const DEFAULT_LANGUAGE = 'fr';

const DICTS = { fr: null, en: EN };
let lang = DEFAULT_LANGUAGE;
let capitals = true; // English labels: a capital on every word (titleCase.js)
const listeners = new Set();
const missing = new Set();

export function normalizeLanguage(value) {
  return LANGUAGES.some((l) => l.id === value) ? value : DEFAULT_LANGUAGE;
}

export function getLanguage() { return lang; }

/** BCP 47 tag for Intl / toLocaleString / <html lang>. */
export function getLocale() { return lang === 'en' ? 'en-US' : 'fr-FR'; }

/** Switches the UI language; listeners re-render what they own. No-op when unchanged. */
export function setLanguage(value) {
  const next = normalizeLanguage(value);
  try { document.documentElement.lang = next; } catch { /* not in a DOM */ }
  if (next === lang) return;
  lang = next;
  listeners.forEach((cb) => { try { cb(lang); } catch (err) { console.error(err); } });
}

/** Are labels written « Save As » (English only)? A name put in a label then keeps its capital. */
export const hasCapitals = () => lang === 'en' && capitals;

/** Setting `titleCase`: the texts change, so the listeners re-render like after a language change. */
export function setTitleCase(on) {
  if (capitals === !!on) return;
  capitals = !!on;
  if (lang === 'en') listeners.forEach((cb) => { try { cb(lang); } catch (err) { console.error(err); } });
}

/** cb(lang) after every language change; returns unsubscribe. */
export function onLanguageChange(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function fill(str, vars) {
  if (!vars) return str;
  return str.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
}

/** Translates the French source text `fr` into the current language. */
export function t(fr, vars) {
  const src = String(fr ?? '');
  const dict = DICTS[lang];
  let out = src;
  if (dict) {
    if (Object.prototype.hasOwnProperty.call(dict, src)) out = dict[src];
    else if (src && !missing.has(src)) { missing.add(src); console.debug('[i18n] missing', lang, JSON.stringify(src)); }
  }
  out = platformText(src, out, lang);
  return fill(lang === 'en' && capitals ? titleCase(out) : out, vars);
}

/** Plural form: picks `one` or `other` (French source texts) by `count`, then translates. */
export function tp(count, one, other, vars) {
  const n = Math.abs(Number(count)) || 0;
  const singular = lang === 'fr' ? n < 2 : n === 1;
  return t(singular ? one : other, { n: count, ...(vars || {}) });
}

/** Keys used but missing from the current dictionary (tests / development). */
export function missingKeys() { return [...missing]; }
