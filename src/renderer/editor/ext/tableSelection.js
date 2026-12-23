// Selections that touch a table (used by ext/table.js).
//
// - A text selection running over several cells of one table becomes a selection of cells, whatever made it (keyboard,
//   mouse, command): editing it as text would join the cells and shift the rows.
// - A text selection with only one end in a table stays a text selection, but deleting it (Suppr, typing, cut, paste,
//   Entrée…: they all go through Selection.replace) never joins text across the edge of the table: see eraseAcross.
// - Maj / Ctrl+Maj+arrows and Maj+Page précédente / suivante extend the selection cell by cell.
// - Triple click selects the clicked line of a cell that has several.
import { isMarkActive } from '@tiptap/core';
import { Fragment, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { CellSelection, TableMap, cellAround, nextCell } from '@tiptap/pm/tables';
import { ReplaceStep } from '@tiptap/pm/transform';

export const tableSelectionKey = new PluginKey('carnetTableSelection');

const isTable = (node) => node?.type.name === 'table';
const isCell = (node) => node?.type.name === 'tableCell' || node?.type.name === 'tableHeader';

/** Depth of the table around $pos, or 0. */
export function tableDepth($pos) {
  for (let d = $pos.depth; d > 0; d--) if (isTable($pos.node(d))) return d;
  return 0;
}

/** Is $pos in the first (`dir` -1) or last (1) line of its ancestor at `depth`? */
export function inEdgeLine($pos, depth, dir) {
  for (let d = depth; d < $pos.depth; d++) if ($pos.index(d) !== (dir < 0 ? 0 : $pos.node(d).childCount - 1)) return false;
  return true;
}

/** Is it at the very start or end of it? */
const atEdge = ($pos, depth, dir) => $pos.parentOffset === (dir < 0 ? 0 : $pos.parent.content.size) && inEdgeLine($pos, depth, dir);

// ---------------------------------------------------------------------------------------------
// Deleting across the edge of a table
// ---------------------------------------------------------------------------------------------

/** What is left of a block that must stay: an empty line (a table → an empty paragraph). */
const emptied = (node) => (node.isTextblock ? node.copy(Fragment.empty) : node.type.schema.nodes.paragraph.create());

/** The cell without its content; its fill and alignment stay. */
export function emptyCell(cell) {
  const { paragraph } = cell.type.schema.nodes;
  const align = cell.firstChild?.attrs.textAlign;
  const content = Fragment.from(paragraph.create(align ? { textAlign: align } : null));
  return cell.content.eq(content) ? cell : cell.copy(content);
}

/** Content of `node` with everything between the offsets `from` and `to` gone; rows and cells are only emptied. */
function eraseBetween(node, from, to) {
  const frame = isTable(node) || node.type.name === 'tableRow';
  const covered = [];
  const out = [];
  let at = 0;
  node.forEach((child) => {
    const start = at;
    const end = at += child.nodeSize;
    if (end <= from || start >= to) out.push(child);
    else if (start < from || end > to) {
      out.push(child.copy(eraseBetween(child, Math.max(0, from - start - 1), Math.min(child.content.size, to - start - 1))));
    } else if (frame) out.push(isCell(child) ? emptyCell(child) : child.copy(eraseBetween(child, 0, child.content.size)));
    else { covered.push(out.length); out.push(child); }
  });
  if (!covered.length) return Fragment.fromArray(out);
  // The covered blocks go, unless the parent needs one: title of a group, first line of a list item, only block.
  const gone = new Set(covered);
  const without = Fragment.fromArray(out.filter((_, i) => !gone.has(i)));
  if (node.type.validContent(without)) return without;
  const first = covered[0];
  const withOne = Fragment.fromArray(out.map((n, i) => (i === first ? emptied(n) : n)).filter((_, i) => i === first || !gone.has(i)));
  if (node.type.validContent(withOne)) return withOne;
  return Fragment.fromArray(out.map((n, i) => (gone.has(i) ? emptied(n) : n)));
}

/**
 * Deletes from $from to $to, one of them at least being in a table that does not hold the other: the covered text goes, the
 * covered cells are emptied, and nothing moves from one side of the edge of the table to the other. A table selected
 * from its very start to past its end (or the reverse) goes whole, like when it is cut. Caret where the selection began.
 */
function eraseAcross(tr, $from, $to) {
  const dFrom = tableDepth($from);
  const dTo = tableDepth($to);
  const wholeFrom = dFrom > 0 && $to.pos > $from.after(dFrom) && atEdge($from, dFrom, -1);
  const wholeTo = dTo > 0 && $from.pos < $to.before(dTo) && atEdge($to, dTo, 1);
  // Text of the first and last lines, then the blocks between them. The steps start at $from or later, so that it still
  // maps to itself (splitBlock counts on it).
  let end = wholeTo ? $to.after(dTo) : $to.before();
  if (!wholeTo && $to.parentOffset > 0) tr.delete($to.start(), $to.pos);
  let start;
  if (wholeFrom) start = $from.before(dFrom);
  else {
    const cut = $from.end() - $from.pos;
    if (cut) tr.delete($from.pos, $from.end());
    start = $from.after() - cut;
    end -= cut;
  }
  if (end > start) {
    const $start = tr.doc.resolve(start);
    const depth = $start.sharedDepth(end);
    const parent = $start.node(depth);
    const base = $start.start(depth);
    const next = parent.copy(eraseBetween(parent, start - base, end - base));
    const slice = next.slice(start - base, next.content.size - (parent.content.size - (end - base)));
    tr.step(new ReplaceStep(start, end, slice));
  }
  if (!wholeFrom) { tr.setSelection(TextSelection.create(tr.doc, $from.pos)); return; }
  // The first table is gone: on with the rest of the last line, else on a new line in its place.
  const $at = tr.doc.resolve(start);
  const { paragraph } = tr.doc.type.schema.nodes;
  if ((wholeTo || !$at.nodeAfter?.isTextblock) && $at.parent.canReplaceWith($at.index(), $at.index(), paragraph)) {
    tr.insert(start, paragraph.create());
  }
  tr.setSelection(Selection.near(tr.doc.resolve(start), 1));
}

/** Text selection with one end in a table and the other out of it. Same as any other, but for what replaces it. */
class TableEdgeSelection extends TextSelection {
  map(doc, mapping) {
    const next = super.map(doc, mapping);
    return cleanSelection(next) || next;
  }

  replace(tr, content = Slice.empty) {
    const marks = this.$from.marks();
    eraseAcross(tr, this.$from, this.$to);
    if (content.size) tr.selection.replace(tr, content);
    else tr.ensureMarks(marks);
  }

  replaceWith(tr, node) {
    eraseAcross(tr, this.$from, this.$to);
    tr.selection.replaceWith(tr, node);
  }
}

/** Does the text selection run across the edge of a table? */
export const crossesTableEdge = (selection) => selection instanceof TableEdgeSelection;

/** The selection to use instead of a text selection touching a table, or null when it is fine. */
function cleanSelection(selection) {
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { $anchor, $head, $to } = selection;
  const a = tableDepth($anchor);
  const h = tableDepth($head);
  if (!a && !h) return null;
  if (!a || !h || $anchor.before(a) !== $head.before(h)) {
    return crossesTableEdge(selection) ? null : new TableEdgeSelection($anchor, $head);
  }
  const $a = cellAround($anchor);
  const $h = cellAround($head);
  if (!$a || !$h || $a.pos === $h.pos) return null;
  // Ending at the very start of a cell (what browsers do past the end of a line): nothing of that cell is selected,
  // prosemirror-tables brings the selection back to the first one.
  if (atEdge($to, h + 2, -1)) return null;
  return new CellSelection($a, $h);
}

/**
 * Same answer as editor.isActive(<mark>, attrs). Selected cells are one range each and TipTap walks the document from its
 * start for each of them (seconds in a table of thousands of rows): here every cell is walked once.
 */
export function markActive(editor, name, attrs) {
  const { schema, doc, selection } = editor.state;
  if (!(selection instanceof CellSelection)) return editor.isActive(name, attrs);
  const cells = {
    nodesBetween: (_from, _to, f) => selection.ranges.forEach(({ $from }) => {
      $from.parent.nodesBetween(0, $from.parent.content.size, f, $from.pos);
    }),
  };
  const all = { $from: { pos: 0 }, $to: { pos: doc.content.size } };
  return isMarkActive({ schema, doc: cells, selection: { empty: false, ranges: [all] } }, name, attrs);
}

// ---------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------

/** Selected cells, or the cell of the caret as a selection to extend: { sel, cells } or null. */
function cellsOf({ selection }) {
  if (selection instanceof CellSelection) return { $anchor: selection.$anchorCell, $head: selection.$headCell, cells: true };
  if (!(selection instanceof TextSelection)) return null;
  const $anchor = cellAround(selection.$anchor);
  const $head = cellAround(selection.$head);
  return $anchor && $head && $anchor.pos === $head.pos ? { $anchor, $head, cells: false } : null;
}

const select = (state, dispatch, selection) => {
  if (dispatch && !selection.eq(state.selection)) dispatch(state.tr.setSelection(selection).scrollIntoView());
  return true;
};

/**
 * Ctrl+Maj+arrows (`word`) and Maj+arrows: selected cells grow by one row / column and stop at the edge of the table. From
 * the text of a cell, Ctrl+Maj+arrow goes to the edge of the cell first, then to the next one. False = the browser's
 * own selection (inside the cell), or prosemirror-tables (Maj+arrow out of a cell).
 */
export const extendCells = (axis, dir, word) => (state, dispatch) => {
  const from = cellsOf(state);
  if (!from || (!from.cells && !word)) return false;
  if (!from.cells) {
    const { $anchor, $head } = state.selection;
    const depth = tableDepth($head) + 2;
    if (!atEdge($head, depth, dir)) {
      if (axis !== 'vert' || dir < 0 || !inEdgeLine($head, depth, 1)) return false;
      // Last line of the cell: the browser would go on to the next cell.
      return select(state, dispatch, TextSelection.create(state.doc, $anchor.pos, $head.end()));
    }
  }
  const $next = nextCell(from.$head, axis, dir);
  if ($next) return select(state, dispatch, new CellSelection(from.$anchor, $next));
  return from.cells; // selected cells stop there; text goes on out of the table
};

/** Maj+Page précédente / suivante: the selected cells grow by one screen of rows. */
export const extendCellsByPage = (dir) => (state, dispatch, view) => {
  const from = cellsOf(state);
  if (!from || !view) return false;
  const { $head } = from;
  const table = $head.node(-1);
  const start = $head.start(-1);
  const map = TableMap.get(table);
  const rect = map.findCell($head.pos - start);
  const rows = view.nodeDOM(start - 1)?.querySelector?.(':scope > table > tbody')?.children;
  if (rows?.length !== map.height) return false;
  let row = dir < 0 ? rect.top : rect.bottom - 1;
  const origin = rows[row].getBoundingClientRect().top;
  const page = Math.max(80, (view.dom.closest('.editor-host')?.clientHeight || window.innerHeight) * 0.85);
  const last = dir < 0 ? 0 : map.height - 1;
  if (row === last) return from.cells;
  do row += dir; while (row !== last && Math.abs(rows[row + dir].getBoundingClientRect().top - origin) <= page);
  return select(state, dispatch, CellSelection.create(state.doc, from.$anchor.pos, start + map.map[row * map.width + rect.left]));
};

// ---------------------------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------------------------

/** Must come before the plugin of prosemirror-tables. */
export const tableSelectionPlugin = () => new Plugin({
  key: tableSelectionKey,

  appendTransaction(trs, _old, state) {
    if (!trs.some((tr) => tr.selectionSet || tr.docChanged)) return null;
    const next = cleanSelection(state.selection);
    return next ? state.tr.setSelection(next) : null;
  },

  props: {
    // Typed text replaces the selection here: input rules would take the range between its ends as one line of text.
    handleTextInput(view, _from, _to, text) {
      if (!crossesTableEdge(view.state.selection)) return false;
      view.dispatch(view.state.tr.insertText(text).scrollIntoView());
      return true;
    },

    handleTripleClick(view, pos) {
      const { doc } = view.state;
      const $pos = doc.resolve(pos);
      const $cell = cellAround($pos);
      if (!$cell || !$pos.parent.isTextblock) return false;
      let lines = 0;
      $cell.nodeAfter.descendants((node) => { if (node.isTextblock) lines++; return !node.isTextblock; });
      if (lines < 2) return false; // the whole cell
      view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, $pos.start(), $pos.end())));
      return true;
    },

    handleDOMEvents: {
      // Text that does not come from a key (emoji panel, dictation, input methods): the browser would replace the
      // selection itself, tearing the table apart.
      beforeinput(view, event) {
        const { selection } = view.state;
        if (!view.editable || view.composing || event.inputType !== 'insertText' || !event.data) return false;
        if (!crossesTableEdge(selection) && !(selection instanceof CellSelection)) return false;
        event.preventDefault();
        view.dispatch(view.state.tr.insertText(event.data).scrollIntoView());
        return true;
      },
      compositionstart(view) {
        const { selection } = view.state;
        // Over selected cells, the text goes in the last one and the others stay: a change there would end the composition.
        if (view.editable && crossesTableEdge(selection)) view.dispatch(view.state.tr.deleteSelection());
        return false;
      },
    },
  },
});
