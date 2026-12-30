// Marks of « Corriger » / « Reformuler » (app/writing.js) on the text: the part being worked on, then the words that
// changed. Decorations only: nothing is added to the document. The part being worked on follows what is typed meanwhile.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const rewriteKey = new PluginKey('carnetRewrite');

export const RewriteMarks = Extension.create({
  name: 'rewriteMarks',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: rewriteKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, set) {
          const marks = tr.getMeta(rewriteKey);
          if (marks) return marks.length ? DecorationSet.create(tr.doc, marks.map((m) => Decoration.inline(m.from, m.to, { class: m.cls }, { id: m.id }))) : DecorationSet.empty;
          return tr.docChanged ? set.map(tr.mapping, tr.doc) : set;
        },
      },
      props: { decorations: (st) => rewriteKey.getState(st) },
    })];
  },
});

/** Adds the marks [{ from, to, cls, id? }] to a transaction ([] removes them all). */
export const setRewriteMarks = (tr, marks) => tr.setMeta(rewriteKey, marks).setMeta('addToHistory', false);
/** Same on a transaction that changes the document and must be undoable. */
export const withRewriteMarks = (tr, marks) => tr.setMeta(rewriteKey, marks);
export const clearRewriteMarks = (ed) => { if (ed && !ed.isDestroyed && rewriteKey.getState(ed.state) !== DecorationSet.empty) ed.view.dispatch(setRewriteMarks(ed.state.tr, [])); };
/** Where the marks are now: Map id → { from, to }. A piece split in several decorations keeps its whole range. */
export function rewriteRanges(state) {
  const out = new Map();
  for (const d of rewriteKey.getState(state).find()) {
    const r = out.get(d.spec.id);
    out.set(d.spec.id, r ? { from: Math.min(r.from, d.from), to: Math.max(r.to, d.to) } : { from: d.from, to: d.to });
  }
  return out;
}
