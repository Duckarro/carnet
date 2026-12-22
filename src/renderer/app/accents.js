// Accent dead keys (owner align-accents) — Word / Windows 11 Notepad style accent shortcuts for QWERTY keyboards:
// Ctrl+' then e → é, Ctrl+` then e → è, Ctrl+^ then e → ê, Ctrl+: then e → ë, Ctrl+, then c → ç,
// Ctrl+~ then n → ñ, Ctrl+& then o → œ, Ctrl+/ then o → ø. Shift (or Caps Lock) on the letter gives the capital.
//
// One window keydown listener in the CAPTURE phase (installed before every other one), so the chords win over
// editor / app shortcuts. Chords are matched on the physical key (event.code) so they work whatever the layout
// reports. Works in every editable: TipTap documents (rich and plain), the large-file <textarea>, the find bar
// and dialog text fields, any other text <input>/<textarea>/contenteditable.
//
// While a dead key waits for its letter (3 s at most) a small pill above the status bar says so.
// Dead key + Space → the bare accent character (´ ` ^ ¨ ¸ ~), the same chord twice → the same; Échap cancels;
// any other key cancels and is processed normally (an unmapped letter is simply typed).

import { t, onLanguageChange } from '../i18n.js';

const TIMEOUT_MS = 3000;

/**
 * Ctrl+Maj+2 (Ctrl+@ → å, Word) collides with « Titre moyen » (Ctrl+Maj+2, together with Ctrl+Maj+1 / 3),
 * which is far more useful to a French writer than å: the ring dead key is therefore off.
 */
export const RING_DEAD_KEY_ENABLED = false;

/**
 * Dead keys. `code` / `shift`: the physical chord (always with Ctrl). `key`: the character the chord reports on
 * a US layout (fallback when event.code is missing). `map`: lowercase letter → accented letter (capitals are
 * derived). `bare`: character inserted by dead key + Space (null: none, Space is typed normally).
 * `label` / `chord` are French source texts: show them through deadKeyLabel() / deadKeyChord().
 */
export const DEAD_KEYS = Object.freeze([
  { id: 'acute', code: 'Quote', shift: false, key: "'", chord: "Ctrl+'", label: 'Accent aigu', glyph: '´', bare: '´',
    map: { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', y: 'ý', d: 'ð' } },
  { id: 'grave', code: 'Backquote', shift: false, key: '`', chord: 'Ctrl+`', label: 'Accent grave', glyph: '`', bare: '`',
    map: { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù' } },
  { id: 'circumflex', code: 'Digit6', shift: true, key: '^', chord: 'Ctrl+Maj+6 (^)', label: 'Accent circonflexe', glyph: '^', bare: '^',
    map: { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û' } },
  { id: 'diaeresis', code: 'Semicolon', shift: true, key: ':', chord: 'Ctrl+Maj+; (:)', label: 'Tréma', glyph: '¨', bare: '¨',
    map: { a: 'ä', e: 'ë', i: 'ï', o: 'ö', u: 'ü', y: 'ÿ' } },
  { id: 'cedilla', code: 'Comma', shift: false, key: ',', chord: 'Ctrl+,', label: 'Cédille', glyph: '¸', bare: '¸',
    map: { c: 'ç' } },
  { id: 'tilde', code: 'Backquote', shift: true, key: '~', chord: 'Ctrl+Maj+` (~)', label: 'Tilde', glyph: '~', bare: '~',
    map: { a: 'ã', o: 'õ', n: 'ñ' } },
  { id: 'ligature', code: 'Digit7', shift: true, key: '&', chord: 'Ctrl+Maj+7 (&)', label: 'Ligature', glyph: '&', bare: null,
    map: { a: 'æ', o: 'œ', s: 'ß' } },
  { id: 'ring', code: 'Digit2', shift: true, key: '@', chord: 'Ctrl+Maj+2 (@)', label: 'Rond en chef', glyph: '˚', bare: '˚',
    map: { a: 'å' }, enabled: RING_DEAD_KEY_ENABLED },
  { id: 'slash', code: 'Slash', shift: false, key: '/', chord: 'Ctrl+/', label: 'Barre oblique', glyph: '/', bare: null,
    map: { o: 'ø' } },
].map((d) => Object.freeze({ enabled: true, ...d, map: Object.freeze(d.map) })));

const ACTIVE_DEAD_KEYS = DEAD_KEYS.filter((d) => d.enabled);

/** Name of a dead key in the UI language (« Accent aigu » → "Acute accent"). */
export function deadKeyLabel(dead) { return t(dead.label); }
/** Chord of a dead key in the UI language (« Ctrl+Maj+6 (^) » → "Ctrl+Shift+6 (^)"). */
export function deadKeyChord(dead) { return t(dead.chord); }
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn']);
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'tel', 'password']);

/** The dead key a keydown arms, or null. Exported for tests. */
export function resolveDeadKey(e) {
  if (!e || !e.ctrlKey || e.altKey || e.metaKey) return null;
  if (e.getModifierState?.('AltGraph')) return null;
  const code = e.code && e.code !== 'Unidentified' ? e.code : '';
  if (code) return ACTIVE_DEAD_KEYS.find((d) => d.code === code && d.shift === !!e.shiftKey) || null;
  return ACTIVE_DEAD_KEYS.find((d) => d.key === e.key) || null;
}

/** Accented character for `letter` (one character, any case) after dead key `deadId`, or null. */
export function composeAccent(deadId, letter) {
  const dead = DEAD_KEYS.find((d) => d.id === deadId);
  if (!dead || typeof letter !== 'string' || [...letter].length !== 1) return null;
  const lower = letter.toLowerCase();
  const out = dead.map[lower];
  if (!out) return null;
  if (letter === lower) return out;
  const upper = out.toUpperCase();
  return [...upper].length === 1 ? upper : out; // ß has no single-character capital here
}

/** The letter a keydown types (layout aware, falls back to the physical key), or ''. */
function typedLetter(e) {
  if (e.key && [...e.key].length === 1 && /\p{L}/u.test(e.key)) {
    // With Ctrl held, Chromium reports the unshifted letter for some layouts: honour Shift / Caps Lock.
    const caps = e.getModifierState?.('CapsLock');
    const upper = !!e.shiftKey !== !!caps;
    return e.ctrlKey ? (upper ? e.key.toUpperCase() : e.key.toLowerCase()) : e.key;
  }
  const m = /^Key([A-Z])$/.exec(e.code || '');
  if (!m) return '';
  const caps = e.getModifierState?.('CapsLock');
  return (!!e.shiftKey !== !!caps) ? m[1] : m[1].toLowerCase();
}

// ---------------------------------------------------------------------------------------------
// Editable targets and insertion
// ---------------------------------------------------------------------------------------------

/** { kind: 'pm'|'field'|'ce', el } for an element that accepts typed text, else null. */
export function editableTarget(node) {
  const el = node && node.nodeType === 1 ? node : node?.parentElement;
  if (!el || typeof el.closest !== 'function') return null;
  const pm = el.closest('.ProseMirror');
  if (pm) return pm.isContentEditable ? { kind: 'pm', el: pm } : null;
  if (el.tagName === 'TEXTAREA') return el.readOnly || el.disabled ? null : { kind: 'field', el };
  if (el.tagName === 'INPUT') {
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (!TEXT_INPUT_TYPES.has(type) || el.readOnly || el.disabled) return null;
    return { kind: 'field', el };
  }
  if (el.isContentEditable) return { kind: 'ce', el };
  return null;
}

function insertIntoProseMirror(pm, text) {
  const view = pm.editor?.view;
  if (!view || view.isDestroyed || !view.editable) {
    return document.execCommand?.('insertText', false, text) || false;
  }
  const { from, to } = view.state.selection;
  const deflt = () => view.state.tr.insertText(text); // like a typed key: the selection knows how it is replaced
  // Same path as typed text: input rules, smart links, code block helpers… see it like a keystroke.
  const handled = view.someProp('handleTextInput', (f) => f(view, from, to, text, deflt));
  if (!handled) view.dispatch(deflt().scrollIntoView());
  return true;
}

function insertIntoField(el, text) {
  let ok = false;
  if (document.activeElement === el) {
    try { ok = document.execCommand('insertText', false, text); } catch { ok = false; } // keeps native undo
  }
  if (ok) return true;
  try {
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    el.setRangeText(text, start, end, 'end');
  } catch {
    return false;
  }
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  return true;
}

/** Inserts `text` into an editable target (see editableTarget). Exported for tests. */
export function insertText(target, text) {
  if (!target || !text) return false;
  if (target.kind === 'pm') return insertIntoProseMirror(target.el, text);
  if (target.kind === 'field') return insertIntoField(target.el, text);
  try { return document.execCommand('insertText', false, text); } catch { return false; }
}

// ---------------------------------------------------------------------------------------------
// Hint pill
// ---------------------------------------------------------------------------------------------

let hintEl = null;
let hintDead = null;

function hintText(dead) {
  return t('{accent} : tapez une lettre', { accent: deadKeyLabel(dead) });
}

// The pill can be visible while the language changes (3 s at most): keep its text in step.
onLanguageChange(() => {
  if (hintEl && hintDead && !hintEl.hidden) hintEl.querySelector('.accent-hint-text').textContent = hintText(hintDead);
});

function showHint(dead) {
  if (!hintEl) {
    hintEl = document.createElement('div');
    hintEl.className = 'accent-hint';
    hintEl.setAttribute('role', 'status');
    hintEl.setAttribute('aria-live', 'polite');
    hintEl.hidden = true;
    hintEl.innerHTML = '<span class="accent-hint-key" aria-hidden="true"></span>'
      + '<span class="accent-hint-text"></span><span class="accent-hint-sample" aria-hidden="true"></span>';
    document.body.appendChild(hintEl);
  }
  hintEl.querySelector('.accent-hint-key').textContent = dead.glyph;
  hintDead = dead;
  hintEl.querySelector('.accent-hint-text').textContent = hintText(dead);
  hintEl.querySelector('.accent-hint-sample').textContent = Object.values(dead.map).join(' ');
  hintEl.hidden = false;
  void hintEl.offsetWidth; // commit the hidden state so the fade-in transition runs
  hintEl.classList.add('is-visible');
}

function hideHint() {
  if (!hintEl) return;
  hintEl.classList.remove('is-visible');
  hintEl.hidden = true;
}

// ---------------------------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------------------------

let armed = null; // { dead, timer }

function disarm() {
  if (!armed) return;
  clearTimeout(armed.timer);
  armed = null;
  hideHint();
}

function arm(dead) {
  disarm();
  armed = { dead, timer: setTimeout(disarm, TIMEOUT_MS) };
  showHint(dead);
}

/** Current armed dead key id (tests / debugging), or null. */
export function armedDeadKey() {
  return armed?.dead.id ?? null;
}

function swallow(e) {
  e.preventDefault();
  e.stopImmediatePropagation();
}

function onKeyDown(e) {
  if (e.isComposing || e.keyCode === 229) return;
  const dead = resolveDeadKey(e);

  if (!armed) {
    if (!dead) return;
    if (!editableTarget(e.target)) return; // nothing to type into: let the app handle the chord
    swallow(e);
    if (!e.repeat) arm(dead);
    return;
  }

  // --- a dead key is waiting for its letter ---
  if (MODIFIER_KEYS.has(e.key)) return; // e.g. Shift for a capital, Ctrl released and pressed again
  const target = editableTarget(e.target);
  if (!target) { disarm(); return; }
  const current = armed.dead;

  if (dead) {
    swallow(e);
    if (e.repeat) return;
    if (dead.id === current.id) { // same chord twice: the bare accent, like a keyboard dead key
      disarm();
      if (current.bare) insertText(target, current.bare);
    } else {
      arm(dead);
    }
    return;
  }
  if (e.key === 'Escape') { swallow(e); disarm(); return; }
  if (e.altKey || e.getModifierState?.('AltGraph')) { disarm(); return; }
  if ((e.key === ' ' || e.code === 'Space') && !e.ctrlKey && !e.metaKey) {
    disarm();
    if (current.bare) { swallow(e); insertText(target, current.bare); }
    return;
  }
  if (e.metaKey) { disarm(); return; }
  const letter = typedLetter(e);
  const out = letter ? composeAccent(current.id, letter) : null;
  disarm();
  if (!out) return; // unmapped key: processed normally (a plain letter is simply typed)
  // A letter typed with Ctrl still held (Ctrl+' then Ctrl+E) is accepted too: no Ctrl+E (code) by mistake.
  swallow(e);
  insertText(target, out);
}

let installed = false;

/** Installs the accent dead keys. Call once, before any other keydown listener (app startup). */
export function installAccentKeys() {
  if (installed) return;
  installed = true;
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('mousedown', disarm, true);
  window.addEventListener('blur', disarm);
  document.addEventListener('focusin', (e) => {
    if (armed && !editableTarget(e.target)) disarm();
  }, true);
}
