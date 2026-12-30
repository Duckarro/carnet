// PlainGuard: keeps plain-text documents plain.
//
// In 'plain' mode every transaction that would make the document not representable as plain text
// (marks, headings, lists, quotes, code blocks, dividers, groups, subtext…) is cancelled:
// - explicit actions (toolbar, shortcuts, menus) call `options.onNeedsRich(retry)` so the app can ask
//   the user to switch the document to rich mode, then `retry()` re-applies the very same change;
// - automatic conversions (markdown input/paste rules, appended transactions) are dropped silently,
//   so typing "**x**" in a .txt simply stays text.
// Drop is always plain text in plain mode, and so is paste except for Carnet elements and Markdown, which go through the
// same question (ext/clipboard.js); smart-link detection still runs.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { Fragment, Slice } from '@tiptap/pm/model';
import {
  AddMarkStep, AddNodeMarkStep, AttrStep, DocAttrStep, RemoveMarkStep, RemoveNodeMarkStep,
  ReplaceAroundStep, ReplaceStep,
} from '@tiptap/pm/transform';
import { splitBlock } from '@tiptap/pm/commands';
import { redo, undo } from '@tiptap/pm/history';
import { inlineFromText, isPlainBlock, isPlainCompatible, isPlainInline, sliceToText } from '../serialize.js';

export const plainGuardKey = new PluginKey('plainGuard');

const MODES = ['plain', 'rich'];
const normalizeMode = (mode) => (MODES.includes(mode) ? mode : 'plain');

/** Current mode stored in an EditorState ('plain' when the plugin is absent). */
export function getDocMode(state) {
  return plainGuardKey.getState(state)?.mode ?? 'plain';
}

// ---------------------------------------------------------------------------------------------
// Change analysis
// ---------------------------------------------------------------------------------------------

/** Does a slice only hold plain content (paragraphs of unmarked text / smart links / hard breaks)? */
function sliceIsPlain(slice) {
  const { content } = slice;
  for (let i = 0; i < content.childCount; i++) {
    const node = content.child(i);
    if (node.isInline ? !isPlainInline(node) : !isPlainBlock(node)) return false;
  }
  return true;
}

/** Are the blocks of `doc` touching [from, to] all plain? Only walks the affected range. */
function rangeIsPlain(doc, from, to) {
  const size = doc.content.size;
  const a = Math.max(0, Math.min(from, to) - 1);
  const b = Math.min(size, Math.max(from, to) + 1);
  if (a >= b) return true;
  let ok = true;
  doc.nodesBetween(a, b, (node, _pos, parent) => {
    if (!ok) return false;
    if (parent === doc) {
      if (node.type.name !== 'paragraph' || node.marks.length || node.attrs.textAlign) ok = false;
      return ok;
    }
    if (!isPlainInline(node)) ok = false;
    return false;
  });
  return ok;
}

/**
 * True when the transaction would make a plain document non-plain (marks, other block types…),
 * including stored marks set with an empty selection (e.g. Ctrl+B before typing).
 * Cheap for ordinary typing: unmarked text insertions are accepted without walking the doc.
 * @param {import('@tiptap/pm/state').Transaction} tr
 */
export function introducesNonPlain(tr) {
  if (tr.storedMarksSet && tr.storedMarks && tr.storedMarks.length) return true;
  if (!tr.docChanged) return false;
  const { steps } = tr;
  const doc = tr.doc;
  let wholeDoc = false;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    // Block alignment (setNodeAttribute): any explicit alignment is rich formatting.
    if (step instanceof AttrStep && step.attr === 'textAlign' && step.value) return true;
    if (step instanceof RemoveMarkStep || step instanceof RemoveNodeMarkStep
      || step instanceof AttrStep || step instanceof DocAttrStep) continue;
    if (step instanceof AddMarkStep || step instanceof AddNodeMarkStep) return true;
    let from;
    let to;
    if (step instanceof ReplaceStep) {
      if (sliceIsPlain(step.slice)) continue;
      ({ from, to } = step);
    } else if (step instanceof ReplaceAroundStep) {
      ({ from, to } = step);
    } else {
      // unknown step type: use its position map, or check the whole document
      let found = false;
      step.getMap().forEach((oldStart, oldEnd) => {
        if (found) return;
        found = true;
        from = oldStart;
        to = oldEnd;
      });
      if (!found) { wholeDoc = true; continue; }
    }
    // map the step's range to the final document (its own map included)
    const mapping = tr.mapping.slice(i);
    const a = mapping.map(from, -1);
    const b = mapping.map(to, 1);
    if (!rangeIsPlain(doc, a, b)) return true;
  }
  return wholeDoc ? !isPlainCompatible(doc) : false;
}

// ---------------------------------------------------------------------------------------------
// Plain text insertion (paste / drop)
// ---------------------------------------------------------------------------------------------

function paragraphNode(schema, line) {
  try {
    const content = inlineFromText(line);
    return schema.nodeFromJSON(content.length ? { type: 'paragraph', content } : { type: 'paragraph' });
  } catch {
    return schema.nodes.paragraph.create(null, line ? schema.text(line) : null);
  }
}

/** Builds an open slice (first line merges into the current paragraph, others become paragraphs). */
export function plainTextSlice(schema, text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const nodes = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) nodes[i] = paragraphNode(schema, lines[i]);
  return new Slice(Fragment.fromArray(nodes), 1, 1);
}

/** One line per textblock (same text as the clipboard's text/plain flavour, see sliceToText). */
function sliceText(slice) {
  return sliceToText(slice);
}

function clipboardText(data) {
  if (!data) return '';
  const text = data.getData('text/plain') || data.getData('Text');
  if (text) return text;
  const uris = data.getData('text/uri-list');
  return uris ? uris.split(/\r?\n/).filter((l) => l && !l.startsWith('#')).join(' ') : '';
}

function hasFiles(data) {
  return !!(data && data.files && data.files.length);
}

// ---------------------------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------------------------

const RETRY_META_SKIP = new Set(['appendedTransaction']);

export const PlainGuard = Extension.create({
  name: 'plainGuard',
  priority: 1000,

  addOptions() {
    return {
      mode: 'plain',
      onNeedsRich: () => {},
    };
  },

  addStorage() {
    return {
      mode: normalizeMode(this.options.mode),
    };
  },

  onCreate() {
    this.storage.mode = getDocMode(this.editor.state);
  },

  addCommands() {
    return {
      // Switching to 'plain' requires plain-compatible content (convert the document first,
      // e.g. chain().setContent(textToDocJSON(docToText(doc))).setDocMode('plain')).
      setDocMode: (mode) => ({ tr, dispatch }) => {
        if (!MODES.includes(mode)) return false;
        if (mode === 'plain' && !isPlainCompatible(tr.doc)) return false;
        if (dispatch) {
          tr.setMeta(plainGuardKey, { mode });
          tr.setMeta('addToHistory', false);
          tr.setMeta('carnetSilent', true);
          this.storage.mode = mode;
        }
        return true;
      },
    };
  },

  addKeyboardShortcuts() {
    const editor = this.editor;
    const mode = () => getDocMode(editor.state);

    // Tab belongs to the element there: lists, code blocks, tables (ext/table.js).
    const ownsTab = () => {
      const { $from, $to } = editor.state.selection;
      for (const $p of [$from, $to]) {
        for (let d = $p.depth; d > 0; d--) {
          const name = $p.node(d).type.name;
          if (name === 'listItem' || name === 'taskItem' || name === 'codeBlock' || name === 'table' || $p.node(d).type.spec.code) return true;
        }
      }
      return false;
    };

    const insertTab = () => {
      const { state, view } = editor;
      const { selection } = state;
      // a selected block node (divider, group…) must not be replaced by a tab
      if (selection.node && !selection.node.isInline) return false;
      if (!selection.$from.parent.inlineContent) return false;
      view.dispatch(state.tr.insertText('\t').scrollIntoView());
      return true;
    };

    // Shift+Tab: remove one leading tab (or up to 4 spaces) from each selected line.
    const outdent = () => {
      const { state, view } = editor;
      const { from, to } = state.selection;
      const tr = state.tr;
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isTextblock) return true;
        if (node.type.spec.code) return false;
        const first = node.firstChild;
        if (!first || !first.isText) return false;
        const m = /^(\t| {1,4})/.exec(first.text);
        if (m) {
          const start = tr.mapping.map(pos + 1);
          tr.delete(start, start + m[1].length);
        }
        return false;
      });
      if (tr.docChanged) view.dispatch(tr.scrollIntoView());
      return true;
    };

    // In plain mode, Enter / Shift+Enter always split the line. Running before the input-rule
    // plugins also keeps "```" + Enter from being swallowed by a (silently rejected) code block rule.
    // Rich mode: ext/enterKeys.js (Enter stays in the element, Shift+Enter leaves it).
    const plainEnter = () => {
      if (mode() !== 'plain') return false;
      return splitBlock(editor.state, editor.view.dispatch);
    };

    return {
      Tab: () => {
        if (mode() === 'rich' && ownsTab()) return false;
        return insertTab();
      },
      'Shift-Tab': () => {
        if (mode() === 'rich' && ownsTab()) return false;
        return outdent();
      },
      Enter: plainEnter,
      'Shift-Enter': plainEnter,
    };
  },

  addProseMirrorPlugins() {
    const ext = this;
    const editor = this.editor;
    let promptPending = false;

    const release = () => { promptPending = false; };

    const isRootTransaction = (state) => {
      try {
        const view = editor.view;
        return !view || !view.state || view.state === state;
      } catch {
        return true;
      }
    };

    /** Builds retry() for a rejected transaction: re-applies its steps once the doc is rich. */
    const makeRetry = (rejected) => {
      const before = rejected.before;
      const steps = rejected.steps.slice();
      const selection = rejected.selectionSet ? rejected.selection.toJSON() : null;
      const storedMarksSet = rejected.storedMarksSet;
      const storedMarks = rejected.storedMarks;
      const scrolled = rejected.scrolledIntoView;
      const metas = [];
      const rawMeta = rejected.meta;
      // An undo/redo carries prosemirror-history's own meta (key "history$"): replaying its steps as a
      // plain edit would push a new undo event and lose the redo stack, so it is re-run as undo/redo.
      let historyMove = null;
      if (rawMeta && typeof rawMeta === 'object') {
        for (const key of Object.keys(rawMeta)) {
          const value = rawMeta[key];
          if (/^history\$\d*$/.test(key) && value && typeof value === 'object' && 'historyState' in value) {
            historyMove = value.redo ? 'redo' : 'undo';
          }
          if (RETRY_META_SKIP.has(key) || key.endsWith('$') || /\$\d+$/.test(key)) continue;
          metas.push([key, value]);
        }
      }
      let used = false;

      return () => {
        if (used || editor.isDestroyed) return false;
        used = true;
        release();
        const state = editor.state;
        if (getDocMode(state) === 'plain') return false; // the app did not switch: give up
        if (!state.doc.eq(before)) return false; // the document changed meanwhile
        if (historyMove) {
          const run = historyMove === 'redo' ? redo : undo;
          const ok = run(state, editor.view.dispatch);
          if (ok && !editor.isDestroyed) editor.view.focus();
          return ok;
        }
        const tr = state.tr;
        for (const step of steps) {
          if (tr.maybeStep(step).failed) return false;
        }
        if (selection) {
          try {
            tr.setSelection(Selection.fromJSON(tr.doc, selection));
          } catch {
            // keep the mapped selection
          }
        }
        if (storedMarksSet) tr.setStoredMarks(storedMarks);
        for (const [key, value] of metas) tr.setMeta(key, value);
        if (scrolled) tr.scrollIntoView();
        editor.view.dispatch(tr);
        if (!editor.isDestroyed) editor.view.focus();
        return true;
      };
    };

    const askForRich = (rejected) => {
      if (promptPending) return;
      promptPending = true;
      const retry = makeRetry(rejected);
      // Pasted Markdown (ext/clipboard.js): refused formatting pastes the text itself.
      const text = rejected.getMeta('plainText');
      const before = rejected.before;
      const answered = (accepted) => {
        release();
        if (accepted !== false || !text) return;
        ext.storage.acceptsMarkdown = null; // not asked again in this document
        if (!editor.isDestroyed && editor.state.doc.eq(before)) insertPlain(editor.view, text, { uiEvent: 'paste' });
      };
      setTimeout(() => {
        if (editor.isDestroyed) { release(); return; }
        let result;
        try {
          result = ext.options.onNeedsRich?.(retry);
        } catch (err) {
          console.error('[plainGuard] onNeedsRich failed', err);
        }
        if (result && typeof result.then === 'function') result.then(answered, release);
        else release();
      }, 0);
    };

    /** Inserts plain text at [from, to] (default: the selection), selecting nothing (caret after). */
    const insertPlain = (view, text, { from, to, uiEvent, selectInserted = false } = {}) => {
      const { state } = view;
      const slice = plainTextSlice(state.schema, text);
      const tr = state.tr;
      if (from === undefined) {
        tr.replaceSelection(slice);
      } else {
        tr.replaceRange(from, to ?? from, slice);
        const start = tr.mapping.map(from, -1);
        const end = tr.mapping.map(to ?? from, 1);
        try {
          tr.setSelection(selectInserted
            ? TextSelection.create(tr.doc, start, end)
            : TextSelection.create(tr.doc, end));
        } catch {
          tr.setSelection(Selection.near(tr.doc.resolve(Math.min(end, tr.doc.content.size))));
        }
      }
      tr.scrollIntoView();
      if (uiEvent) tr.setMeta('uiEvent', uiEvent);
      if (uiEvent === 'paste') tr.setMeta('paste', true);
      view.dispatch(tr);
    };

    return [
      new Plugin({
        key: plainGuardKey,

        state: {
          init: () => ({ mode: normalizeMode(ext.options.mode) }),
          apply: (tr, value) => {
            const meta = tr.getMeta(plainGuardKey);
            if (meta && MODES.includes(meta.mode) && meta.mode !== value.mode) return { mode: meta.mode };
            return value;
          },
        },

        view: () => ({
          update: (view) => {
            const mode = getDocMode(view.state);
            if (ext.storage.mode !== mode) ext.storage.mode = mode;
            if (mode === 'rich') release();
          },
        }),

        filterTransaction: (tr, state) => {
          if (getDocMode(state) !== 'plain') return true;
          if (!tr.docChanged && !tr.storedMarksSet) return true;
          if (tr.getMeta(plainGuardKey) || tr.getMeta('carnetForce') || tr.getMeta('carnetSilent')) return true;
          if (!introducesNonPlain(tr)) return true;

          // Automatic conversions (markdown input/paste rules, appended transactions): drop silently.
          const automatic = tr.getMeta('inputRule') || !isRootTransaction(state);
          if (!automatic) askForRich(tr);
          return false;
        },

        props: {
          attributes: (state) => ({ 'data-mode': getDocMode(state) }),

          handlePaste: (view, event, slice) => {
            if (getDocMode(view.state) !== 'plain') return false;
            const data = event.clipboardData;
            let text = clipboardText(data);
            if (!text) {
              if (hasFiles(data)) return false; // files: smart links (SmartLink extension)
              text = sliceText(slice);
            }
            if (!text) return true; // nothing usable (e.g. an image): ignore in a plain document
            insertPlain(view, text, { uiEvent: 'paste' });
            return true;
          },

          handleDrop: (view, event, slice, moved) => {
            if (getDocMode(view.state) !== 'plain') return false;
            const data = event.dataTransfer;
            if (!data || hasFiles(data)) return false;
            if (moved && slice && sliceIsPlain(slice)) return false; // internal move of plain content
            const text = clipboardText(data) || sliceText(slice);
            if (!text) return false;
            const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
            if (!hit) return false;
            let pos = hit.pos;
            const $pos = view.state.doc.resolve(pos);
            if (!$pos.parent.inlineContent) pos = Selection.near($pos).from;
            if (moved) {
              // moving non-plain content within the view: delete the source, insert its text
              const { from, to } = view.state.selection;
              const tr = view.state.tr.deleteRange(from, to);
              view.dispatch(tr);
              pos = tr.mapping.map(pos);
            }
            insertPlain(view, text, { from: pos, to: pos, uiEvent: 'drop', selectInserted: true });
            view.focus();
            return true;
          },
        },
      }),
    ];
  },
});

export default PlainGuard;
