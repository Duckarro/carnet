// Enter / Maj+Entrée in rich documents.
//
// One rule everywhere:
// - Entrée = a new line INSIDE the element holding the caret; it never leaves it.
//   · lists / check lists: the item is split (TipTap's splitListItem). On an EMPTY item: nested → outdent one
//     level (still in the list; a check item nested in a bullet / numbered item, or the reverse, becomes an
//     item of the outer list); top level → a new empty item below (the caret never drops out of the list).
//   · quote, group body…: an empty line + Entrée opens another line in the same container (ProseMirror's
//     liftEmptyBlock would otherwise pull it out).
//   · table cell: a new line in the cell (ext/table.js handles selected cells).
//   · code block (codeblock.js): newline + indentation, no more "triple Entrée" exit.
//   · group title / divider title: their own handlers (group.js / divider.js) move to the body / next line.
// - Maj+Entrée = leave the innermost element and start a clean paragraph right AFTER it, at the element's own
//   level (a list inside a group → a paragraph after the list, still in the group). Elements: the whole list
//   structure (outermost of the nested lists), code block, quote, table, group (from its body), divider title.
//   · if the block after the element is already an empty paragraph, the caret moves into it (no pile of blank
//     lines);
//   · an empty last line of the element (the extra item / line typed before leaving) is removed; an element
//     made only of that empty line (a list with one empty item, an empty quote or code block) becomes the
//     paragraph itself (or is removed when an empty paragraph already follows it). Groups and tables are
//     never removed (a title is content, a table is a frame to fill).
//   · outside any element, Maj+Entrée is exactly Entrée (input rules included, e.g. "```js" or "---").
//   No hard break is ever inserted from the keyboard (HardBreak's shortcuts are dropped in createEditor.js;
//   existing hard breaks still render and serialize).
// - Ctrl+Entrée in a code block = Maj+Entrée (alias of the old "exit code"); elsewhere unchanged (check items).
// Plain documents: PlainGuard (priority 1000) handles Entrée / Maj+Entrée first (new line), nothing here runs.
// Every key press is one transaction, so one undo step; Maj+Entrée also closes the history group.
import { Extension } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { canSplit } from '@tiptap/pm/transform';
import { closeHistory } from '@tiptap/pm/history';
import { getDocMode } from './plainGuard.js';

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);
const ITEM_TYPES = new Set(['listItem', 'taskItem']);
const isListish = (node) => LIST_TYPES.has(node.type.name) || ITEM_TYPES.has(node.type.name);
// Textblocks whose Enter belongs to their own extension.
const OWN_ENTER = new Set(['codeBlock', 'divider', 'groupTitle', 'subtext']);

const isEmptyParagraph = (node) => !!node && node.type.name === 'paragraph' && node.content.size === 0;

/**
 * Innermost "element" holding `$pos` (a position inside a textblock).
 * @returns {{ depth: number, kind: 'code'|'divider'|'title'|'list'|'quote'|'table'|'group' } | null}
 */
export function elementAt($pos) {
  const D = $pos.depth;
  const tb = $pos.parent;
  if (tb.type.spec.code || tb.type.name === 'codeBlock') return { depth: D, kind: 'code' };
  if (tb.type.name === 'divider') return { depth: D, kind: 'divider' };
  if (tb.type.name === 'groupTitle') return { depth: D - 1, kind: 'title' };
  for (let d = D - 1; d > 0; d--) {
    const node = $pos.node(d);
    const name = node.type.name;
    if (name === 'blockquote') return { depth: d, kind: 'quote' };
    if (name === 'table') return { depth: d, kind: 'table' };
    if (name === 'group') return { depth: d, kind: 'group' };
    if (isListish(node)) {
      let top = d;
      while (top - 1 > 0 && isListish($pos.node(top - 1))) top--;
      // `top` is the outermost list (an item always sits in a list)
      return { depth: top, kind: 'list' };
    }
  }
  return null;
}

/** The table holding `$pos`, as an element. */
function tableAt($pos) {
  for (let d = $pos.depth - 1; d > 0; d--) if ($pos.node(d).type.name === 'table') return { depth: d, kind: 'table' };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Enter
// ---------------------------------------------------------------------------------------------

/**
 * Enter in rich mode, only where the default chain would leave the element: an empty line in a list item,
 * quote, group body… Returns true when handled (dispatched), 'outdent' (lift the nested list item),
 * 'split' (split the block in place), false everywhere else (default handlers, input rules, own extensions).
 */
export function enterInsideTr(state, dispatch) {
  const sel = state.selection;
  if (!(sel instanceof TextSelection)) return false;
  const { $from, $to } = sel;
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return false;
  const tb = $from.parent;
  if (OWN_ENTER.has(tb.type.name) || tb.type.spec.code) return false;
  if (tb.content.size !== 0) return false; // non-empty: splitBlock / splitListItem never leave
  const D = $from.depth;
  if (D < 2) return false; // top level: default
  const container = $from.node(D - 1);

  if (ITEM_TYPES.has(container.type.name)) {
    const item = container;
    const itemType = item.type;
    const indexInItem = $from.index(D - 1);
    if (indexInItem !== item.childCount - 1) return false; // splitListItem splits before what follows
    const newItemAttrs = itemType.name === 'taskItem' ? { checked: false } : null;
    if (item.childCount > 1) {
      // Empty last line of a multi-block item → it becomes a new item.
      const at = $from.before(D);
      if (!canSplit(state.doc, at, 1, [{ type: itemType, attrs: newItemAttrs }])) return false;
      if (dispatch) {
        const tr = state.tr.split(at, 1, [{ type: itemType, attrs: newItemAttrs }]);
        tr.setSelection(TextSelection.create(tr.doc, at + 3)).scrollIntoView();
        dispatch(tr);
      }
      return true;
    }
    // Item made of one empty line.
    const outer = D >= 4 ? $from.node(D - 3) : null;
    if (outer && outer.type === itemType) return 'outdent'; // nested in an item of the same type (caller lifts it)
    if (outer && ITEM_TYPES.has(outer.type.name)) {
      // Nested in an item of the OTHER kind (a check list in a bullet item, or the reverse): the empty line
      // becomes a new item of the outer list, right after the outer item.
      const innerList = $from.node(D - 2);
      const lastInList = $from.index(D - 2) === innerList.childCount - 1;
      const lastInOuter = $from.index(D - 3) === outer.childCount - 1;
      // Lines follow it: lift it out of its list (a line of the outer item; Entrée again makes it an item).
      if (!lastInList || !lastInOuter) return 'outdent';
      const whole = innerList.childCount === 1; // the nested list holds nothing else: it goes too
      const delFrom = whole ? $from.before(D - 2) : $from.before(D - 1);
      const delTo = whole ? $from.after(D - 2) : $from.after(D - 1);
      if (whole && !outer.canReplace($from.index(D - 3), $from.index(D - 3) + 1)) return 'outdent';
      if (dispatch) {
        const outerAttrs = outer.type.name === 'taskItem' ? { checked: false } : null;
        const tr = state.tr.delete(delFrom, delTo);
        const at = tr.mapping.map($from.after(D - 3));
        tr.insert(at, outer.type.createAndFill(outerAttrs));
        tr.setSelection(TextSelection.create(tr.doc, at + 2)).scrollIntoView();
        dispatch(tr);
      }
      return true;
    }
    if (dispatch) {
      const after = $from.after(D - 1);
      const tr = state.tr.insert(after, itemType.createAndFill(newItemAttrs));
      tr.setSelection(TextSelection.create(tr.doc, after + 2)).scrollIntoView();
      dispatch(tr);
    }
    return true;
  }

  // Quote, group body…: a new line in the same container (never lifted out). The caller runs TipTap's
  // splitBlock, which keeps the block attributes (alignment) like an ordinary Enter.
  return 'split';
}

// ---------------------------------------------------------------------------------------------
// Shift+Enter
// ---------------------------------------------------------------------------------------------

/**
 * Removes the empty last line of the element at `el` (caret on it) — the extra item / line typed before
 * leaving. Returns 'unwrap' when the element is nothing but that line (lists / quotes / code: the caller
 * replaces the whole element by a paragraph), 'kept' when nothing could be removed, 'removed' otherwise.
 * Code: every trailing blank line goes (caret at the very end only).
 */
function trimEmptyTail(tr, $pos, el) {
  const D = $pos.depth;
  const tb = $pos.parent;
  if (el.kind === 'code') {
    const text = tb.textContent;
    if (!text.length) return 'unwrap';
    if ($pos.parentOffset !== text.length) return 'kept';
    const m = /(?:\n[ \t]*)+$/.exec(text);
    if (!m) return 'kept';
    if (m.index === 0) return 'unwrap'; // only blank lines
    const start = $pos.start();
    tr.delete(start + m.index, start + text.length);
    return 'removed';
  }
  if (el.kind !== 'list' && el.kind !== 'quote' && el.kind !== 'group') return 'kept';
  if (tb.content.size !== 0) return 'kept';
  // The empty line must end the element (last child at every level).
  for (let d = D; d > el.depth; d--) {
    if ($pos.index(d - 1) !== $pos.node(d - 1).childCount - 1) return 'kept';
  }
  let k = D;
  while (k - 1 > el.depth && $pos.node(k - 1).childCount === 1) k--;
  const parent = $pos.node(k - 1);
  const index = $pos.index(k - 1);
  if (parent.canReplace(index, index + 1)) {
    tr.delete($pos.before(k), $pos.after(k));
    return 'removed';
  }
  if (k - 1 === el.depth && el.kind !== 'group') return 'unwrap';
  return 'kept';
}

/** End of the last (deepest) textblock of the block node at `pos`, resolved; null when there is none. */
function lastLineOf(doc, pos) {
  let node = doc.nodeAt(pos);
  let at = pos;
  while (node && !node.isTextblock && node.childCount) {
    at += 1 + node.content.size - node.lastChild.nodeSize;
    node = node.lastChild;
  }
  return node && node.isTextblock ? doc.resolve(at + 1 + node.content.size) : null;
}

/**
 * Maj+Entrée: leaves the innermost element (see the header). Returns false when the caret is in no element
 * (the caller then runs a plain Enter) or in a group title (group.js handles it).
 */
export function leaveElementTr(state, dispatch) {
  const sel = state.selection;
  let $start;
  if (sel instanceof CellSelection) {
    $start = lastLineOf(state.doc, sel.$headCell.pos); // selected cells: leave the table, keep them
    if (!$start) return false;
  } else if (sel instanceof NodeSelection) {
    if (!sel.node.isInline) return false;
    $start = sel.$to; // inline atom (smart link) selected: leave from just after it, keep it
  } else if (sel instanceof TextSelection) {
    $start = sel.$from;
  } else {
    return false;
  }
  if (!$start.parent.isTextblock) return false;
  const el0 = sel instanceof CellSelection ? tableAt($start) : elementAt($start);
  if (!el0 || el0.kind === 'title') return false;
  if (sel instanceof TextSelection && !sel.$to.parent.isTextblock) return false;
  if (!dispatch) return true;

  const { schema } = state;
  const paragraph = schema.nodes.paragraph;
  const tr = state.tr;
  if (sel instanceof TextSelection && !sel.empty) tr.deleteSelection();
  const $pos = sel instanceof TextSelection ? tr.selection.$from : $start;
  if (!$pos.parent.isTextblock) return false;
  const el = sel instanceof CellSelection ? el0 : elementAt($pos);
  if (!el || el.kind === 'title') return false;
  const elStart = $pos.before(el.depth);

  let trimmed = trimEmptyTail(tr, $pos, el);
  // Several empty lines typed before leaving (Entrée Entrée Maj+Entrée): they all go.
  for (let guard = 0; trimmed === 'removed' && el.kind !== 'code' && guard < 1000; guard++) {
    const $last = lastLineOf(tr.doc, elStart);
    if (!$last || $last.parent.content.size !== 0) break;
    const inner = elementAt($last);
    if (!inner || inner.depth !== el.depth || inner.kind !== el.kind) break; // e.g. an empty code block
    trimmed = trimEmptyTail(tr, $last, el);
  }
  if (trimmed === 'unwrap') {
    // The element is only the empty line: it becomes a plain paragraph in place — or, when an empty
    // paragraph already follows it, it goes and the caret moves there (one blank line, not two).
    const node = tr.doc.nodeAt(elStart);
    const $el = tr.doc.resolve(elStart);
    if (node && isEmptyParagraph(tr.doc.resolve(elStart + node.nodeSize).nodeAfter)
      && $el.parent.canReplace($el.index(), $el.index() + 1)) {
      tr.delete(elStart, elStart + node.nodeSize);
      tr.setSelection(TextSelection.create(tr.doc, elStart + 1));
      dispatch(closeHistory(tr).scrollIntoView());
      return true;
    }
    if (node && $el.parent.canReplaceWith($el.index(), $el.index() + 1, paragraph)) {
      tr.replaceWith(elStart, elStart + node.nodeSize, paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, elStart + 1));
      dispatch(closeHistory(tr).scrollIntoView());
      return true;
    }
  }

  const elNode = tr.doc.nodeAt(elStart);
  if (!elNode) return false;
  const after = elStart + elNode.nodeSize;
  const $after = tr.doc.resolve(after);
  if (isEmptyParagraph($after.nodeAfter)) {
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  } else if ($after.parent.canReplaceWith($after.index(), $after.index(), paragraph)) {
    tr.insert(after, paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  } else {
    return false;
  }
  dispatch(closeHistory(tr).scrollIntoView());
  return true;
}

/** Runs a plain Enter through every keydown handler (input rules, extensions, base keymap). */
function plainEnter(view) {
  const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
  return !!view.someProp('handleKeyDown', (f) => f(view, event));
}

export const EnterKeys = Extension.create({
  name: 'carnetEnterKeys',
  // Above the node extensions (100) so that list items / the base keymap never lift an empty line out, below
  // PlainGuard (1000, plain documents). Enter only acts on EMPTY lines, so no input rule ("```js", "---"…) is
  // ever skipped; Maj+Entrée outside elements replays a plain Enter, input rules included.
  priority: 200,

  addKeyboardShortcuts() {
    const editor = this.editor;
    const rich = () => getDocMode(editor.state) === 'rich' && editor.isEditable;
    return {
      Enter: () => {
        if (!rich()) return false;
        const { state, view } = editor;
        const res = enterInsideTr(state, view.dispatch);
        if (res === 'outdent') {
          const { $from } = state.selection;
          return editor.commands.liftListItem($from.node($from.depth - 1).type.name);
        }
        if (res === 'split') return editor.commands.splitBlock();
        return res;
      },
      'Shift-Enter': () => {
        if (!rich()) return false;
        const { state, view } = editor;
        const { $from } = state.selection;
        if ($from.parent.type.name === 'groupTitle') return false; // group.js: into the body
        if (leaveElementTr(state, view.dispatch)) return true;
        return plainEnter(view);
      },
      'Mod-Enter': () => {
        if (!rich()) return false;
        const { state, view } = editor;
        const { $from, $to } = state.selection;
        if (!$from.parent.type.spec.code || !$from.sameParent($to)) return false;
        return leaveElementTr(state, view.dispatch);
      },
    };
  },
});

export default EnterKeys;
