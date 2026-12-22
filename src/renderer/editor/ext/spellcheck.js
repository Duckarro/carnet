// Spell checking marks. Words are checked by Hunspell in the main process (src/main/spell.js) in ONE language,
// the document's, and drawn as decorations: any change of text, language or dictionary refreshes them at once,
// wherever the caret is. (Chromium's checker, used before, only looked again at a word when typing next to it.)
//
// - Unchanged paragraphs cost nothing: their words are cached per node (nodes are immutable), and every word's
//   verdict per language.
// - The word being typed is left alone until the caret leaves it or typing pauses (TYPING_PAUSE).
// - Never checked: code (blocks and inline), links and files, URLs / e-mails / paths, words with digits,
//   camelCase, short acronyms.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { bridge } from '../../bridge.js';
import { detectTextLanguage } from '../spellRank.js';

export const spellKey = new PluginKey('carnetSpell');
const CHECK_DELAY = 120;
const TYPING_PAUSE = 900;
const BATCH = 2000;

const verdicts = { fr: new Map(), en: new Map() };  // word → true when misspelled
const LIVE = new Set();                             // plugin views, refreshed when the dictionary changes

const WORD = /\p{L}[\p{L}\p{M}]*(?:['’\-][\p{L}\p{M}]+)*/gu;
const SKIP_CHUNK = /:\/\/|^www\.|@|\\|^[~./]|\/.*\/|[\p{L}\d]\.[\p{L}]{2,}|[\d_#]/u;

/** Words of a textblock worth checking: [{ from, to, word }] (offsets in its content). */
const nodeWords = new WeakMap();
function wordsOf(node) {
  let out = nodeWords.get(node);
  if (out) return out;
  out = [];
  // Inline code and atoms become spaces (every inline leaf counts for one character).
  let text = '';
  node.forEach((child) => {
    text += child.isText && !child.marks.some((m) => m.type.name === 'code') ? child.text : ' '.repeat(child.nodeSize);
  });
  for (const chunk of text.matchAll(/\S+/g)) {
    if (chunk[0].length > 200) continue; // not prose, and slow to clean
    if (SKIP_CHUNK.test(chunk[0].replace(/^[("'«[{]+|[)"'»\]},;:!?.…]+$/g, ''))) continue;
    for (const m of chunk[0].matchAll(WORD)) {
      const w = m[0];
      if (w.length < 2 || w.length > 60 || /\p{Ll}\p{Lu}/u.test(w)) continue;
      if (w.length <= 5 && w === w.toUpperCase()) continue;
      out.push({ from: chunk.index + m.index, to: chunk.index + m.index + w.length, word: w });
    }
  }
  nodeWords.set(node, out);
  return out;
}

function eachTextblock(doc, fn) {
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return !node.isAtom;
    if (!node.type.spec.code) fn(node, pos + 1);
    return false;
  });
}

class SpellView {
  constructor(view, storage) {
    this.view = view;
    this.storage = storage;
    this.timer = null;
    this.typedAt = 0;       // time of the last change next to the caret
    this.running = false;
    LIVE.add(this);
    this.schedule(0);
  }

  update(view, prev) {
    const docChanged = prev.doc !== view.state.doc;
    if (docChanged) this.typedAt = performance.now();
    else if (!prev.selection.eq(view.state.selection)) { if (!this.typedAt) return; this.typedAt = 0; } else return;
    this.schedule(CHECK_DELAY);
  }

  schedule(delay) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.run().catch((err) => console.warn(err)); }, delay);
  }

  async run() {
    const { view, storage } = this;
    if (view.isDestroyed) return;
    if (this.running) { this.schedule(CHECK_DELAY); return; }
    const { doc } = view.state;
    // Language first: it is shown in the status bar even when the checker is off.
    if (storage.detectedDoc !== doc) {
      storage.detectedDoc = doc;
      const detected = detectTextLanguage(doc.textBetween(0, Math.min(doc.content.size, 9000), '\n', ' '));
      if (detected !== storage.detected) { storage.detected = detected; storage.onLanguage?.(); }
    }
    if (!storage.enabled || !bridge.spellCheck) { this.show([]); return; }
    const lang = spellLanguage(storage);
    const known = verdicts[lang];
    const missing = new Set();
    eachTextblock(doc, (node) => { for (const { word } of wordsOf(node)) if (!known.has(word)) missing.add(word); });
    if (missing.size) {
      this.running = true;
      try {
        const list = [...missing];
        for (let i = 0; i < list.length; i += BATCH) {
          const part = list.slice(i, i + BATCH);
          const bad = await bridge.spellCheck(lang, part);
          if (!Array.isArray(bad)) return; // checker unavailable: no marks
          const set = new Set(bad);
          part.forEach((w) => known.set(w, set.has(w)));
        }
      } finally { this.running = false; }
      if (view.isDestroyed) return;
      if (view.state.doc !== doc || lang !== spellLanguage(storage)) { this.schedule(0); return; }
    }
    // The word being typed (caret inside or at its end) waits for a pause.
    const { empty, head } = view.state.selection;
    const age = this.typedAt ? performance.now() - this.typedAt : Infinity;
    const typing = empty && age < TYPING_PAUSE;
    let waiting = false;
    const marks = [];
    eachTextblock(view.state.doc, (node, start) => {
      for (const { from, to, word } of wordsOf(node)) {
        if (!known.get(word)) continue;
        const a = start + from; const b = start + to;
        if (typing && head > a && head <= b) { waiting = true; continue; }
        marks.push(Decoration.inline(a, b, { class: 'spell-error' }, { word }));
      }
    });
    this.show(marks);
    if (waiting) this.schedule(TYPING_PAUSE - age + 20);
  }

  show(marks) {
    const { view } = this;
    const cur = spellKey.getState(view.state);
    if (!marks.length && cur === DecorationSet.empty) return;
    const old = cur.find();
    if (old.length === marks.length && old.every((d, i) => d.from === marks[i].from && d.to === marks[i].to)) return;
    view.dispatch(view.state.tr.setMeta(spellKey, marks).setMeta('addToHistory', false));
  }

  destroy() { clearTimeout(this.timer); LIVE.delete(this); }
}

/** Language used for a document: chosen by the user, else guessed from its text, else the UI language. */
export function spellLanguage(storage) {
  return storage.lang || storage.detected || storage.fallback || 'fr';
}

export const SpellCheck = Extension.create({
  name: 'spellCheck',
  addStorage() {
    return { enabled: false, lang: null, detected: null, fallback: 'fr', onLanguage: null, detectedDoc: null };
  },
  addProseMirrorPlugins() {
    const { storage } = this;
    return [new Plugin({
      key: spellKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, set) {
          const marks = tr.getMeta(spellKey);
          if (marks) return marks.length ? DecorationSet.create(tr.doc, marks) : DecorationSet.empty;
          if (!tr.docChanged || set === DecorationSet.empty) return set;
          // A mark whose word has just been edited goes away at once; the check that follows decides.
          const next = set.map(tr.mapping, tr.doc);
          const stale = next.find().filter((d) => tr.doc.textBetween(d.from, d.to, '\n', ' ') !== d.spec.word);
          return stale.length ? next.remove(stale) : next;
        },
      },
      props: { decorations: (st) => spellKey.getState(st) },
      view: (view) => new SpellView(view, storage),
    })];
  },
});

function refresh(storage) {
  LIVE.forEach((v) => { if (!storage || v.storage === storage) { v.typedAt = 0; v.schedule(0); } });
}

/** setSpellOptions(editor, { enabled?, lang?: 'fr'|'en'|null (automatic), fallback?, onLanguage? }) */
export function setSpellOptions(editor, patch) {
  if (!editor || editor.isDestroyed) return;
  Object.assign(editor.storage.spellCheck, patch);
  refresh(editor.storage.spellCheck);
}

/** The marked word at `pos`: { from, to, word } or null. */
export function spellErrorAt(editor, pos) {
  if (!editor || editor.isDestroyed || typeof pos !== 'number') return null;
  const d = spellKey.getState(editor.state)?.find(pos, pos)[0];
  return d ? { from: d.from, to: d.to, word: d.spec.word } : null;
}

/** `word` has been added to the personal dictionary: every open document follows. */
export function forgetWord() {
  verdicts.fr.clear();
  verdicts.en.clear();
  refresh(null);
}
