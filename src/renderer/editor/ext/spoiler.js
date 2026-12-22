// Spoiler mark — Discord-style ||hidden text||.
//
// Rendering: <span class="spoiler" data-spoiler>…</span>. The text is hidden by CSS (solid block)
// unless the span contains an element with class `revealed` (an inline decoration added by the
// plugin below) or an ancestor has class `show-spoilers`.
//
// A spoiler is revealed when:
//   - it was clicked (the plugin keeps a list of "revealed" anchors, mapped through every
//     transaction, so a spoiler stays revealed while it is edited / moved around);
//   - the selection head or anchor is inside or touching it (so it can be edited) — unless it was
//     hidden again explicitly (« Masquer », hideAllSpoilers, right-click on a hidden spoiler): such a
//     run is "suppressed" until the selection leaves it, it is clicked, or the user types in it.
// Revealing / hiding is view state only: never saved, never in the undo history, never "dirty".
import { Mark, InputRule, markPasteRule, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { icon } from '../../ui/icons.js';
import { t } from '../../i18n.js';

export const SPOILER_SHORTCUT = 'Mod-Shift-x';
export const spoilerPluginKey = new PluginKey('carnetSpoiler');

// `||text||` — at least one non-blank character, no `|` inside, single line.
const INPUT_REGEX = /\|\|([^|\n]*[^|\s][^|\n]*)\|\|$/;
const PASTE_REGEX = /\|\|([^|\n]*[^|\s][^|\n]*)\|\|/g;

/**
 * Finds the contiguous run of inline content carrying `markType` that contains or touches `pos`.
 * Runs never touch each other (adjacent runs of the same mark are one run), so the answer is unique.
 * @returns {{from: number, to: number} | null} absolute positions
 */
export function findMarkRun(doc, pos, markType) {
  if (!markType || pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  const parent = $pos.parent;
  if (!parent.inlineContent || !parent.childCount) return null;
  const start = $pos.start();
  const offset = $pos.parentOffset;
  let runFrom = -1;
  let cursor = 0;
  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i);
    if (markType.isInSet(child.marks)) {
      if (runFrom < 0) runFrom = cursor;
    } else if (runFrom >= 0) {
      if (runFrom <= offset && offset <= cursor) return { from: start + runFrom, to: start + cursor };
      runFrom = -1;
    }
    cursor += child.nodeSize;
    if (runFrom < 0 && cursor > offset) return null;
  }
  if (runFrom >= 0 && runFrom <= offset && offset <= cursor) return { from: start + runFrom, to: start + cursor };
  return null;
}

/** Run strictly containing pos (from <= pos < to). */
function runStartingAtOrAround(doc, pos, markType) {
  const run = findMarkRun(doc, pos, markType);
  return run && run.to > pos ? run : null;
}

/** Runs touched by the selection (caret, or both ends of a range). */
function selectionRuns(doc, selection, markType) {
  const probes = selection.empty ? [selection.head] : [selection.anchor, selection.head];
  const out = [];
  for (const p of probes) {
    const run = findMarkRun(doc, p, markType);
    if (run && !out.some((r) => r.from === run.from)) out.push(run);
  }
  return out;
}

/** Revealed runs: clicked ones (anchors) + the ones the selection touches, minus the suppressed ones. */
function computeRuns(doc, selection, anchors, suppressed, markType) {
  const runs = new Map();
  for (const a of anchors) {
    const run = runStartingAtOrAround(doc, a, markType);
    if (run) runs.set(run.from, run);
  }
  for (const run of selectionRuns(doc, selection, markType)) {
    if (!suppressed.some((s) => s.from === run.from)) runs.set(run.from, run);
  }
  return [...runs.values()].sort((a, b) => a.from - b.from);
}

/** Maps run starts through `tr`; drops the ones whose run disappeared (and duplicates). */
function mapStarts(list, tr, doc, markType, getFrom, make) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const from = runStartingAtOrAround(doc, tr.mapping.map(getFrom(item), 1), markType)?.from ?? -1;
    if (from < 0 || seen.has(from)) continue;
    seen.add(from);
    out.push(make(item, from));
  }
  return out;
}

/** True when one of the steps of `tr` replaced the whole document (setContent, conversions…). */
function replacesWholeDoc(tr) {
  return tr.steps.some((step, i) => {
    const before = tr.docs[i];
    return before && typeof step.from === 'number' && typeof step.to === 'number'
      && step.from <= 0 && step.to >= before.content.size;
  });
}

function isPlainDoc(editor) {
  return editor?.storage?.plainGuard?.mode === 'plain';
}

/** Whether `.show-spoilers` (setting « Afficher le contenu masqué ») reveals everything in this editor. */
function showsAll(view) {
  const dom = view?.dom;
  return !!(dom && (dom.classList?.contains('show-spoilers') || dom.closest?.('.show-spoilers')));
}

/** Dispatches a view-state-only spoiler transaction (not undoable, does not dirty the tab). */
function dispatchMeta(view, meta) {
  if (!view || view.isDestroyed) return false;
  view.dispatch(view.state.tr
    .setMeta(spoilerPluginKey, meta)
    .setMeta('addToHistory', false)
    .setMeta('carnetSilent', true));
  return true;
}

export const Spoiler = Mark.create({
  name: 'spoiler',

  // Higher than StarterKit marks (100) so the spoiler is the OUTERMOST mark: one continuous block
  // even when bold/italic/highlight change inside it.
  priority: 101,

  exitable: true,

  addOptions() {
    return { HTMLAttributes: {} };
  },

  parseHTML() {
    return [
      { tag: 'span[data-spoiler]' },
      { tag: 'span.spoiler' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ class: 'spoiler', 'data-spoiler': '' }, this.options.HTMLAttributes, HTMLAttributes), 0];
  },

  addCommands() {
    return {
      setSpoiler: () => ({ commands }) => commands.setMark(this.name),
      toggleSpoiler: () => ({ commands }) => commands.toggleMark(this.name),
      unsetSpoiler: () => ({ commands }) => commands.unsetMark(this.name),
      /** Hides again every spoiler revealed by a click (view state only, not saved). */
      hideSpoilers: () => ({ tr, dispatch }) => {
        if (dispatch) {
          tr.setMeta(spoilerPluginKey, { hideAll: true });
          tr.setMeta('addToHistory', false);
          tr.setMeta('carnetSilent', true);
        }
        return true;
      },
    };
  },

  addKeyboardShortcuts() {
    return {
      [SPOILER_SHORTCUT]: () => this.editor.commands.toggleSpoiler(),
    };
  },

  addInputRules() {
    const type = this.type;
    return [
      new InputRule({
        find: INPUT_REGEX,
        handler: ({ state, range, match }) => {
          const { tr } = state;
          const full = match[0];
          const text = match[1];
          // Inline atoms inside the match make positions differ from string offsets: ignore.
          if (range.to - range.from !== full.length) return null;
          const $from = tr.doc.resolve(range.from);
          if (!$from.parent.type.allowsMarkType(type)) return null;
          tr.delete(range.to - 2, range.to);
          tr.delete(range.from, range.from + 2);
          tr.addMark(range.from, range.from + text.length, type.create());
          tr.removeStoredMark(type);
          return undefined;
        },
      }),
    ];
  },

  addPasteRules() {
    const editor = this.editor;
    return [
      markPasteRule({
        find: PASTE_REGEX,
        type: this.type,
        // Plain documents stay plain: pasted `||x||` is kept as typed text.
        getAttributes: () => (isPlainDoc(editor) ? false : {}),
      }),
    ];
  },

  addProseMirrorPlugins() {
    const markType = this.type;
    let editorView = null;
    // Decorations are rebuilt only when the revealed runs, the tooltip text (language) or the
    // « show all » state change.
    let memo = { runs: null, title: '', all: false, set: DecorationSet.empty };
    return [
      new Plugin({
        key: spoilerPluginKey,
        // State:
        //   anchors    starts of the runs revealed by a click (or « Révéler »)
        //   suppressed [{ from, entered }] runs hidden on purpose even though the selection touches them;
        //              `entered` = the selection has been in the run since (leaving it then ends the suppression)
        //   runs       [{ from, to }] the revealed runs (decorated with `.revealed`)
        state: {
          init: (_, state) => ({
            anchors: [],
            suppressed: [],
            runs: computeRuns(state.doc, state.selection, [], [], markType),
          }),
          apply: (tr, value, oldState, newState) => {
            const meta = tr.getMeta(spoilerPluginKey);
            if (!tr.docChanged && !tr.selectionSet && !meta) return value;
            const doc = newState.doc;
            let { anchors, suppressed } = value;

            if (tr.docChanged) {
              if (replacesWholeDoc(tr)) {
                // New content (setContent, conversion…): everything is hidden again.
                anchors = [];
                suppressed = [];
              } else {
                if (anchors.length) anchors = mapStarts(anchors, tr, doc, markType, (a) => a, (_a, from) => from);
                if (suppressed.length) {
                  suppressed = mapStarts(suppressed, tr, doc, markType, (s) => s.from, (s, from) => ({ ...s, from }));
                }
              }
            }

            const touching = selectionRuns(doc, newState.selection, markType);
            const touches = (from) => touching.some((r) => r.from === from);

            if (meta?.hideAll) {
              // Every spoiler hidden, including the one holding the caret (until the caret leaves it).
              anchors = [];
              suppressed = touching.map((r) => ({ from: r.from, entered: true }));
            } else if (meta && (typeof meta.hide === 'number' || typeof meta.suppress === 'number')) {
              const at = typeof meta.hide === 'number' ? meta.hide : meta.suppress;
              const run = runStartingAtOrAround(doc, at, markType);
              if (run) {
                anchors = anchors.filter((a) => a !== run.from);
                // « Masquer » with the caret inside: entered at once. Right-click (`suppress`): the caret
                // is about to move into the run, it counts as entered when it gets there.
                const entered = typeof meta.hide === 'number' ? touches(run.from) : false;
                suppressed = [...suppressed.filter((s) => s.from !== run.from), { from: run.from, entered }];
              }
            } else {
              if (suppressed.length && (tr.selectionSet || tr.docChanged)) {
                // Typing in a hidden spoiler reveals it (never type blind); leaving it ends the suppression.
                const userEdit = tr.docChanged && !tr.getMeta('carnetSilent');
                suppressed = suppressed
                  .filter((s) => touches(s.from) && !userEdit)
                  .map((s) => (s.entered ? s : { ...s, entered: true }));
              }
              if (typeof meta?.reveal === 'number') {
                const run = runStartingAtOrAround(doc, meta.reveal, markType);
                if (run) {
                  if (!anchors.includes(run.from)) anchors = [...anchors, run.from];
                  suppressed = suppressed.filter((s) => s.from !== run.from);
                }
              }
            }
            return { anchors, suppressed, runs: computeRuns(doc, newState.selection, anchors, suppressed, markType) };
          },
        },
        view(view) {
          editorView = view;
          return { destroy() { if (editorView === view) editorView = null; } };
        },
        props: {
          decorations(state) {
            const runs = spoilerPluginKey.getState(state)?.runs;
            if (!runs || !runs.length) return DecorationSet.empty;
            const all = showsAll(editorView);
            const title = all ? '' : t('Contenu masqué — clic droit pour masquer');
            if (memo.runs !== runs || memo.title !== title || memo.all !== all || memo.doc !== state.doc) {
              const attrs = title ? { class: 'revealed', title } : { class: 'revealed' };
              memo = {
                runs, title, all, doc: state.doc,
                set: DecorationSet.create(state.doc, runs.map((r) => Decoration.inline(r.from, r.to, attrs))),
              };
            }
            return memo.set;
          },
          handleDOMEvents: {
            // Right-click on a HIDDEN spoiler: the browser moves the caret into it, which would reveal it
            // before the context menu opens (which then offers « Révéler »). Keep it hidden.
            mousedown(view, event) {
              if (event.button !== 2) return false;
              const run = runFromElement(view, event.target, markType);
              if (!run || showsAll(view)) return false;
              const ps = spoilerPluginKey.getState(view.state);
              if (ps && !ps.runs.some((r) => r.from === run.from)) dispatchMeta(view, { suppress: run.from });
              return false;
            },
          },
          handleClick(view, _pos, event) {
            if (event.button !== 0) return false;
            const target = event.target instanceof Element ? event.target.closest('.spoiler') : null;
            if (!target || target.closest('.show-spoilers')) return false;
            const run = runFromElement(view, target, markType);
            if (!run) return false;
            const { anchors, suppressed } = spoilerPluginKey.getState(view.state);
            if (!anchors.includes(run.from) || suppressed.some((s) => s.from === run.from)) {
              dispatchMeta(view, { reveal: run.from });
            }
            // Let ProseMirror place the caret normally.
            return false;
          },
        },
      }),
    ];
  },
});

/** The spoiler run of the `.spoiler` element holding `el` (null when `el` is not in a spoiler of `view`). */
function runFromElement(view, el, markType) {
  const node = el && (el.nodeType === 1 ? el : el.parentElement);
  const span = node?.closest?.('.spoiler');
  if (!span || !view.dom.contains(span)) return null;
  let start;
  try { start = view.posAtDOM(span, 0); } catch { return null; }
  if (typeof start !== 'number' || start < 0 || start > view.state.doc.content.size) return null;
  return runStartingAtOrAround(view.state.doc, start, markType);
}

/** The spoiler run the context menu is about: under `targetEl`, else (keyboard) the one holding the selection. */
function contextRun(editor, targetEl, markType) {
  const { view, state } = editor;
  if (targetEl) return runFromElement(view, targetEl, markType);
  const sel = state.selection;
  const run = findMarkRun(state.doc, sel.from, markType);
  if (!run) return null;
  // A range must stay inside the run (Ctrl+A over several paragraphs is ordinary text).
  if (!sel.empty && sel.to > run.to) return null;
  // Caret just after the run (touching it) still counts: the run is revealed by the caret.
  return run;
}

/** True when the spoiler run starting at `from` is currently revealed (click, caret or « show all »). */
export function isSpoilerRevealed(editor, from) {
  if (!editor || editor.isDestroyed || !editor.view) return false;
  if (showsAll(editor.view)) return true;
  const ps = spoilerPluginKey.getState(editor.state);
  return !!ps && ps.runs.some((r) => r.from === from);
}

/**
 * Hides again every revealed spoiler of `editor` (clicked ones and the one holding the caret, until the caret
 * leaves it). View state only: no document change, not in the undo history, does not make the tab dirty.
 * The setting « Afficher le contenu masqué » (class `show-spoilers`) still shows everything.
 * @returns {boolean} true when something was hidden
 */
export function hideAllSpoilers(editor) {
  if (!editor || editor.isDestroyed || !editor.view || editor.view.isDestroyed) return false;
  const ps = spoilerPluginKey.getState(editor.state);
  if (!ps || (!ps.runs.length && !ps.anchors.length)) return false;
  try { return dispatchMeta(editor.view, { hideAll: true }); } catch (err) { console.error(err); return false; }
}

/**
 * Context-menu items for the spoiler under `targetEl` (null = menu opened from the keyboard: the spoiler
 * holding the selection). Same item format as ui/contextMenu.js; [] when not on a spoiler.
 *   revealed → « Masquer »  ·  hidden → « Révéler »  ·  always « Retirer le masquage » (removes the mark, undoable)
 */
export function spoilerContextItems(editor, targetEl /* , coords */) {
  if (!editor || editor.isDestroyed || !editor.view || !editor.schema.marks.spoiler) return [];
  const markType = editor.schema.marks.spoiler;
  const run = contextRun(editor, targetEl, markType);
  if (!run) return [];
  const view = editor.view;
  const from = run.from;
  // Positions are re-checked when the item is chosen (the document may change while the menu is open).
  const currentRun = () => (editor.isDestroyed ? null : runStartingAtOrAround(editor.state.doc, from, markType));
  const refocus = () => { try { if (!view.isDestroyed && !view.hasFocus()) view.focus(); } catch { /* destroyed */ } };

  const items = [];
  if (!showsAll(view)) {
    if (isSpoilerRevealed(editor, from)) {
      items.push({
        label: t('Masquer'),
        icon: icon('spoiler', 16),
        action: () => { const r = currentRun(); if (r) dispatchMeta(view, { hide: r.from }); refocus(); },
      });
    } else {
      items.push({
        label: t('Révéler'),
        icon: icon('eye', 16),
        action: () => { const r = currentRun(); if (r) dispatchMeta(view, { reveal: r.from }); refocus(); },
      });
    }
  }
  items.push({
    label: t('Retirer le masquage'),
    icon: icon('clearFormat', 16),
    disabled: !editor.isEditable,
    action: () => {
      const r = currentRun();
      if (!r) return;
      editor.chain().focus(null, { scrollIntoView: false })
        .command(({ tr }) => { tr.removeMark(r.from, r.to, markType); return true; })
        .run();
    },
  });
  return items;
}

export default Spoiler;
