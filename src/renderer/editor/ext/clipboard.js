// Clipboard.
//
// 1) Plain-text flavour, used by createEditor as editorProps so they win over TipTap's core
//    ClipboardTextSerializer (which puts "\n\n" between blocks):
//    - clipboardTextSerializer: copy / cut / drag write ONE "\n" between textblocks (sliceToText), so a
//      plain document copied and pasted back — in Carnet, Notepad, Discord… — keeps exactly its lines.
//    - clipboardTextParser: text pasted without HTML (Notepad, Ctrl+Maj+V…) gives one paragraph per line,
//      empty lines included; "\r\n" (Windows) and "\r" are ONE line break. ProseMirror's default parser
//      merged runs of line breaks, which dropped the blank lines of the pasted text.
//    Code blocks are untouched: ProseMirror pastes raw text there before calling the parser.
//
// 2) Structure elements (groups, dividers, code blocks, tables) — `StructureClipboard` extension (registered by the
//    Group bundle) and the helpers behind the « Copier / Couper le groupe | séparateur | bloc » menu items:
//    - copyBlockAt(editor, pos, { cut }) puts ONE block on the clipboard as a real ProseMirror slice
//      (text/html from the editor's own clipboard serializer + text/plain, one line per block), so Ctrl+V /
//      « Coller » recreates it with all its attributes;
//    - Ctrl+C / Ctrl+X on a text selection that covers a whole group (from the start of its title to the end
//      of its body), or that starts at the beginning of a group / divider / code block and runs past it (or
//      ends at its end and starts before it), copy those elements WHOLE instead of a slice cut open inside
//      them (pasted in the middle of a line, an open slice lost the structure);
//    - pasted slices never create a group out of a piece of one: a group the copy started inside of (no
//      title) or that holds nothing but its title is replaced by its content (title → paragraph);
//    - block content (groups, dividers, code blocks, lists, quotes, closed blocks) pasted with the caret in a
//      group title or a divider title never splits the title: it goes before the element (caret at the start
//      of a non-empty title), after a divider, or at the top of the group body (titlePasteTarget). Text keeps
//      joining the title like in any line;
//    - in a PLAIN document, pasting Carnet content that holds structure elements goes through PlainGuard's
//      rich-mode confirmation (the paste is re-applied once the document is rich) instead of silently
//      degrading to text. Any other paste in a plain document stays plain text (PlainGuard).
//
// 3) Tables (helpers in ext/tableClipboard.js):
//    - selected cells are copied with their table around them, so its style follows; one selected cell is copied as
//      its text. A selection running out of a table (or into one) copies whole rows;
//    - HTML of other applications is cleaned before it is parsed (cleanPastedHTML);
//    - cells and tab-separated text pasted in a table fill its cells (pasteIntoCells); elsewhere, cells give a table.
import { Extension } from '@tiptap/core';
import { DOMSerializer, Fragment, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { closeHistory } from '@tiptap/pm/history';
import { CellSelection, TableMap } from '@tiptap/pm/tables';
import { markdownToDocJSON, sliceToText } from '../serialize.js';
import { htmlHasFormatting, looksLikeMarkdown } from '../looksLikeMarkdown.js';
import { getDocMode } from './plainGuard.js';
import { crossesTableEdge, tableDepth } from './tableSelection.js';
import { blocksSlice, cleanPastedHTML, closeTables, exportTableStyles, pasteIntoCells } from './tableClipboard.js';
import { toast } from '../../ui/dialogs.js';
import { icon } from '../../ui/icons.js';
import { t } from '../../i18n.js';

/** @param {import('@tiptap/pm/model').Slice} slice */
export function clipboardTextSerializer(slice) {
  return sliceToText(slice);
}

// Text being pasted without HTML: read by handlePaste right after the parser below, when the caret is in a table.
let pastedText = null;
let pastedPlain = false; // Ctrl+Maj+V: the text as it is, never read as Markdown

/**
 * @param {string} text
 * @param {import('@tiptap/pm/model').ResolvedPos} $context  where the text is pasted
 * @param {boolean} plain0  Shift held (Ctrl+Maj+V)
 * @param {import('@tiptap/pm/view').EditorView} view
 */
export function clipboardTextParser(text, $context, plain0, view) {
  pastedText = String(text ?? '');
  pastedPlain = !!plain0;
  const schema = view.state.schema;
  const paragraph = schema.nodes.paragraph;
  const marks = $context.marks();
  let plain = String(text ?? '').replace(/\r\n?/g, '\n');
  if (tableDepth($context) > 0) plain = plain.replace(/\n$/, ''); // spreadsheets end every copy with a line break
  const lines = plain.split('\n');
  const nodes = lines.map((line) => paragraph.create(null, line ? schema.text(line, marks) : null));
  // open on both sides: the first line joins the text before the caret, the last the text after it
  return new Slice(Fragment.fromArray(nodes), 1, 1);
}

// ---------------------------------------------------------------------------------------------
// Structure elements
// ---------------------------------------------------------------------------------------------

/** Node types copied / cut as whole elements. */
export const STRUCTURE_NODE_TYPES = Object.freeze(['group', 'divider', 'codeBlock', 'table']);
const STRUCTURE = new Set(STRUCTURE_NODE_TYPES);

export const structureClipboardKey = new PluginKey('carnetStructureClipboard');

/** Does a fragment (recursively) hold a group, divider, code block or table? */
function fragmentHasStructure(fragment) {
  let found = false;
  fragment.descendants((node) => {
    if (found) return false;
    if (STRUCTURE.has(node.type.name)) found = true;
    return !found && !node.isTextblock;
  });
  return found;
}

/** Does a slice hold a group, divider, code block or table? */
export function sliceHasStructure(slice) {
  return !!slice?.content && fragmentHasStructure(slice.content);
}

/**
 * Closed slice holding `node` alone. A divider is copied without its section, so it is copied expanded
 * (a collapsed divider pasted elsewhere would hide what follows it there).
 */
export function sliceForNode(node) {
  let n = node;
  if (n.type.name === 'divider' && n.attrs.collapsed) n = n.type.create({ ...n.attrs, collapsed: false }, n.content, n.marks);
  return new Slice(Fragment.from(n), 0, 0);
}

/**
 * The two clipboard flavours of a slice, exactly as Ctrl+C writes them: text/html from the editor's
 * clipboard serializer (with ProseMirror's data-pm-slice marker) and text/plain (clipboardTextSerializer).
 * @returns {{ html: string, text: string }}
 */
export function serializeSlice(view, slice) {
  const { dom, text } = view.serializeForClipboard(slice);
  return { html: dom.innerHTML, text: text ?? sliceToText(slice) };
}

/**
 * Writes text/html + text/plain to the system clipboard. First through a copy event (the same path as
 * Ctrl+C, the HTML is stored as is), else through the async Clipboard API. Resolves true when written.
 */
export async function writeClipboard({ html, text }) {
  let done = false;
  const onCopy = (e) => {
    if (!e.clipboardData) return;
    e.clipboardData.clearData();
    e.clipboardData.setData('text/html', html);
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
    e.stopImmediatePropagation(); // keep ProseMirror's own copy handler out of it
    done = true;
  };
  document.addEventListener('copy', onCopy, true);
  try { document.execCommand('copy'); } catch { /* not allowed */ } finally {
    document.removeEventListener('copy', onCopy, true);
  }
  if (done) return true;
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem === 'function') {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })]);
      return true;
    }
  } catch { /* fall back to text only */ }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Deletes the block at `pos` (its own undo step). A block a container cannot do without (only child of
 * the document, of a group body…) becomes an empty paragraph. The caret goes where the block was.
 */
export function deleteBlockTr(tr, pos, dispatch = true) {
  const node = typeof pos === 'number' && pos >= 0 && pos < tr.doc.content.size ? tr.doc.nodeAt(pos) : null;
  if (!node || node.isInline) return false;
  const $pos = tr.doc.resolve(pos);
  const index = $pos.index();
  const parent = $pos.parent;
  const paragraph = tr.doc.type.schema.nodes.paragraph;
  const canDelete = parent.canReplace(index, index + 1, Fragment.empty);
  if (!canDelete && !parent.canReplaceWith(index, index + 1, paragraph)) return false;
  if (!dispatch) return true;
  closeHistory(tr);
  if (canDelete) tr.delete(pos, pos + node.nodeSize);
  else tr.replaceWith(pos, pos + node.nodeSize, paragraph.create());
  const at = Math.min(pos + (canDelete ? 0 : 1), tr.doc.content.size);
  tr.setSelection(Selection.near(tr.doc.resolve(at), 1));
  tr.scrollIntoView();
  return true;
}

/**
 * Copies the block at `pos` (group, divider, code block — any block works) to the clipboard; with
 * `cut`, then removes it in one undo step: `remove(editor, pos)` when given (e.g. a divider keeps its
 * section), else the whole block. Resolves true when the clipboard was written.
 */
export async function copyBlockAt(editor, pos, { cut = false, remove = null } = {}) {
  if (!editor || editor.isDestroyed || typeof pos !== 'number') return false;
  const { state, view } = editor;
  const node = pos >= 0 && pos < state.doc.content.size ? state.doc.nodeAt(pos) : null;
  if (!node || node.isInline) return false;
  let data;
  try { data = serializeSlice(view, sliceForNode(node)); } catch (err) { console.error(err); return false; }
  const ok = await writeClipboard(data);
  if (editor.isDestroyed) return ok;
  if (!ok) {
    toast(t('Impossible de copier dans le Presse-papiers.'), { kind: 'error' });
    return false;
  }
  if (cut && editor.isEditable && editor.state.doc.nodeAt(pos) === node) {
    if (typeof remove === 'function') remove(editor, pos);
    else editor.chain().focus(null, { scrollIntoView: false }).command(({ tr, dispatch }) => deleteBlockTr(tr, pos, !!dispatch)).run();
  } else if (!editor.isFocused) {
    editor.commands.focus(null, { scrollIntoView: false });
  }
  return true;
}

/**
 * « Copier … » / « Couper … » context-menu items for the block at `pos` (labels already translated).
 * `remove(editor, pos)` (optional) = how « Couper » removes it.
 */
export function blockClipboardItems(editor, pos, { copyLabel, cutLabel, remove = null } = {}) {
  const editable = !!editor?.isEditable;
  return [
    { label: copyLabel, icon: icon('copy', 16), action: () => { copyBlockAt(editor, pos); } },
    { label: cutLabel, icon: icon('cut', 16), disabled: !editable, action: () => { copyBlockAt(editor, pos, { cut: true, remove }); } },
  ];
}

// ---- Ctrl+C / Ctrl+X on a selection covering whole elements -------------------------------------

/** Outermost table around $p that `other` is not in: its depth, or 0. */
function tableLeft($p, other) {
  for (let d = 1; d <= $p.depth; d++) {
    if ($p.node(d).type.name === 'table') return other < $p.before(d) || other > $p.after(d) ? d : 0;
  }
  return 0;
}

/** Boundary of the row holding $p, moved out of the merged cells crossing it: up (`dir` -1) or down (1). */
function rowEdge($p, depth, dir) {
  const table = $p.node(depth);
  const map = TableMap.get(table);
  let row = $p.index(depth) + (dir > 0 ? 1 : 0);
  const crossed = (r) => {
    if (r <= 0 || r >= map.height) return false;
    for (let c = 0; c < map.width; c++) if (map.map[r * map.width + c] === map.map[(r - 1) * map.width + c]) return true;
    return false;
  };
  while (crossed(row)) row += dir;
  let pos = $p.start(depth);
  for (let i = 0; i < row; i++) pos += table.child(i).nodeSize;
  return pos;
}

/** Is $p at the very start of the content of its ancestor at depth d (first child all the way down)? */
function atDeepStart($p, d) {
  for (let k = d; k < $p.depth; k++) if ($p.index(k) !== 0) return false;
  return $p.parentOffset === 0;
}

/** Is $p at the very end of the content of its ancestor at depth d (last child all the way down)? */
function atDeepEnd($p, d) {
  for (let k = d; k < $p.depth; k++) if ($p.index(k) !== $p.node(k).childCount - 1) return false;
  return $p.parentOffset === $p.parent.content.size;
}

/**
 * Range to copy for a text selection that covers whole structure elements, or null (ordinary copy).
 * - from the start of an element (group title, divider title, code) to past its end → from = before it;
 * - from before an element to the end of its content → to = after it;
 * - a group selected from the start of its title to the end of its body → the group itself;
 * - a group selected from the start of its title into its body → from = before it (the group is kept,
 *   with the part of its body that was selected).
 * - from inside a table to past its end, or from before a table into it → whole rows (`rows` is then true).
 * The outermost element qualifying on each side wins. A selection inside one divider title or one code
 * block stays a text copy.
 */
export function expandedCopyRange(selection) {
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { $from, $to } = selection;
  let from = $from.pos;
  let to = $to.pos;
  const sameGroupWhole = (d, $a, $b) => $a.node(d).type.name === 'group' && $b.depth >= d
    && $b.before(d) === $a.before(d);
  for (let d = 1; d <= $from.depth; d++) {
    if (!STRUCTURE.has($from.node(d).type.name) || !atDeepStart($from, d)) continue;
    const pastEnd = $to.pos > $from.end(d);
    // From the start of a group title into its body: the group is copied from its start (whole title),
    // its body up to the selection end.
    if (pastEnd || (sameGroupWhole(d, $from, $to) && $to.index(d) > 0)) { from = $from.before(d); break; }
  }
  for (let d = 1; d <= $to.depth; d++) {
    if (!STRUCTURE.has($to.node(d).type.name) || !atDeepEnd($to, d)) continue;
    const beforeStart = $from.pos < $to.start(d);
    if (beforeStart || (sameGroupWhole(d, $to, $from) && atDeepStart($from, d))) { to = $to.after(d); break; }
  }
  let rows = false;
  const fromTable = from === $from.pos ? tableLeft($from, $to.pos) : 0;
  if (fromTable) { from = rowEdge($from, fromTable, -1); rows = true; }
  const toTable = to === $to.pos ? tableLeft($to, $from.pos) : 0;
  if (toTable) { to = rowEdge($to, toTable, 1); rows = true; }
  if (from === $from.pos && to === $to.pos) return null;
  return { from, to, rows };
}

/** Slice of the selected cells: their table with only them, or the content of a single cell. */
export function cellsCopySlice(selection) {
  const { content } = selection.content();
  const table = selection.$anchorCell.node(-1);
  const rows = content.firstChild.type === table.type ? content.firstChild.content : content;
  if (rows.childCount === 1 && rows.firstChild.childCount === 1) return blocksSlice(rows.firstChild.firstChild.content);
  return new Slice(Fragment.from(table.type.create(table.attrs, rows)), 1, 1);
}

/** Copy / cut of selected cells. Cutting empties them; the whole table goes when all of it was selected. */
function copyCells(view, data, cut, editor) {
  const { selection } = view.state;
  const { html, text } = serializeSlice(view, cellsCopySlice(selection));
  data.clearData();
  data.setData('text/html', html);
  data.setData('text/plain', text);
  if (!cut) return;
  const all = selection.isRowSelection() && selection.isColSelection();
  if (all) editor.commands.deleteTable();
  else editor.commands.clearTableCells();
}

/** copy / cut DOM events: whole elements (see expandedCopyRange); false = ProseMirror's default. */
function handleCopyEvent(view, event, cut, editor) {
  const data = event.clipboardData;
  if (!data || (cut && !view.editable)) return false;
  const { state } = view;
  if (state.selection instanceof CellSelection) {
    try { copyCells(view, data, cut, editor); } catch (err) { console.error(err); return false; }
    event.preventDefault();
    return true;
  }
  const range = expandedCopyRange(state.selection);
  if (!range) return false;
  let slice;
  let flavours;
  try {
    slice = state.doc.slice(range.from, range.to, true);
    flavours = serializeSlice(view, slice);
  } catch (err) {
    console.error(err);
    return false;
  }
  event.preventDefault();
  data.clearData();
  data.setData('text/html', flavours.html);
  data.setData('text/plain', flavours.text);
  if (cut) {
    const tr = state.tr;
    const node = state.doc.nodeAt(range.from);
    if (range.rows) {
      tr.deleteSelection().scrollIntoView(); // only what was selected: the rest of the rows stays
    } else if (node && range.from + node.nodeSize === range.to && deleteBlockTr(tr, range.from, false)) {
      deleteBlockTr(tr, range.from, true);
    } else {
      tr.deleteRange(range.from, range.to);
      tr.setSelection(Selection.near(tr.doc.resolve(Math.min(tr.mapping.map(range.from), tr.doc.content.size)), 1));
      tr.scrollIntoView();
    }
    view.dispatch(tr.setMeta('uiEvent', 'cut'));
  }
  return true;
}

// ---- paste: no group made out of a piece of one -------------------------------------------------

/**
 * Group content without the group: its title (if any) becomes a paragraph keeping its alignment; an empty
 * title is dropped when `dropEmptyTitle` (a title the HTML parser filled in for a group copied without it).
 */
function groupChildren(group, schema, dropEmptyTitle = false) {
  const nodes = [];
  group.forEach((child) => {
    if (child.type.name === 'groupTitle') {
      if (dropEmptyTitle && !child.content.size && group.childCount > 1) return;
      const align = child.attrs?.textAlign;
      nodes.push(schema.nodes.paragraph.create(align ? { textAlign: align } : null, child.content));
    } else {
      nodes.push(child);
    }
  });
  return nodes;
}

/**
 * Unwraps, at the open edges of a pasted slice, the groups the copy only had a piece of: a group open at
 * the start (the selection began inside its title or body), or a group open at the end that holds nothing
 * but its (cut) title. Pasting those would make a group out of a piece of text (empty or cut title, title
 * with an empty body), and ProseMirror only did so when pasted on an empty line. Whole groups, and groups
 * copied from the start of their title (closed on that side by expandedCopyRange), are kept.
 */
export function unwrapPartialGroups(slice, schema) {
  let { content, openStart, openEnd } = slice;
  let changed = false;
  for (let guard = 0; guard < 32 && content.childCount; guard++) {
    const first = content.firstChild;
    const last = content.lastChild;
    const single = content.childCount === 1;
    const isGroup = (n) => n.type.name === 'group';
    // Copy started inside the group: in its body (no title, or an empty one the HTML parser filled in) or
    // inside its title (open title: openStart ≥ 2). A copy from the start of a title is closed on that side
    // (expandedCopyRange), so the group is then kept.
    const startedInside = (n) => n.firstChild?.type.name !== 'groupTitle' || openStart >= 2;
    let side = null;
    if (openStart > 0 && isGroup(first) && startedInside(first)) side = 'start';
    else if (openEnd > 0 && isGroup(last) && (last.childCount === 0
      || (last.childCount === 1 && last.firstChild.type.name === 'groupTitle'))) side = 'end';
    else if (openStart > 0 && single && isGroup(first) && first.childCount === 1 && first.firstChild.type.name === 'groupTitle') side = 'start';
    if (!side) break;
    const target = side === 'start' ? first : last;
    const inner = groupChildren(target, schema, side === 'start');
    const nodes = [];
    content.forEach((n, _o, i) => {
      if ((side === 'start' && i === 0) || (side === 'end' && i === content.childCount - 1)) nodes.push(...inner);
      else nodes.push(n);
    });
    // The open chain through the unwrapped group is one level shorter on its side(s).
    if (side === 'start' || single) openStart = Math.max(0, openStart - 1);
    if (side === 'end' || single) openEnd = Math.max(0, openEnd - 1);
    content = Fragment.fromArray(nodes);
    changed = true;
  }
  if (!changed) return slice;
  // An open side must end in a node that can be opened (not a leaf): otherwise close it.
  const depthOk = (frag, depth, fromStart) => {
    let f = frag;
    for (let i = 0; i < depth; i++) {
      const n = fromStart ? f.firstChild : f.lastChild;
      if (!n || n.isLeaf) return i;
      f = n.content;
    }
    return depth;
  };
  openStart = depthOk(content, openStart, true);
  openEnd = depthOk(content, openEnd, false);
  return new Slice(content, openStart, openEnd);
}

/** Does a paste go in a table? A selection running out of one is deleted first, the caret staying where it began. */
const pastesInTable = ({ selection }) => tableDepth(selection.$from) > 0;

// ---- paste into a group title / divider title: never split the title --------------------------

const TITLE_TYPES = new Set(['groupTitle', 'divider']);

/**
 * Does the slice join the text of the line it is pasted in? True for inline content and for open runs of
 * plain paragraphs (copied text, several lines of text): their first line merges into the title and the rest
 * follows it, like in any line. False for closed blocks and for slices holding lists, quotes, groups,
 * dividers or code blocks: pasted inside a title they would split it (two groups, two dividers…).
 */
function sliceJoinsLine(slice) {
  const { content, openStart } = slice;
  if (!content.childCount) return true;
  if (openStart === 0) {
    let inline = true;
    content.forEach((n) => { if (!n.isInline) inline = false; });
    return inline;
  }
  if (fragmentHasStructure(content)) return false;
  let ok = true;
  content.forEach((n) => { if (n.type.name !== 'paragraph') ok = false; });
  return ok;
}

/**
 * Where block content pasted with the caret in a group title / divider title goes, or null (not in a
 * title, or content that joins the line). Caret at the start of a non-empty title → before the element;
 * otherwise after a divider, or as the first blocks of the group body (after the group when it is
 * collapsed, so the pasted content stays visible). The selected title text, if any, is deleted first.
 * @returns {{ from: number, to: number, insertAt: number } | null}  insertAt is mapped through the deletion
 */
export function titlePasteTarget(state, slice) {
  const sel = state.selection;
  if (!(sel instanceof TextSelection)) return null;
  const { $from, $to } = sel;
  if (!$from.sameParent($to) || !TITLE_TYPES.has($from.parent.type.name)) return null;
  if (!slice || sliceJoinsLine(slice)) return null;
  const title = $from.parent;
  const removed = $to.pos - $from.pos;
  const atStart = $from.parentOffset === 0 && title.content.size - removed > 0;
  let insertAt;
  if (title.type.name === 'divider') {
    insertAt = atStart ? $from.before() : $from.after() - removed;
  } else {
    const group = $from.node($from.depth - 1);
    if (atStart) insertAt = $from.before($from.depth - 1);
    else if (group.attrs.collapsed) insertAt = $from.after($from.depth - 1) - removed;
    else insertAt = $from.after() - removed;
  }
  return { from: $from.pos, to: $to.pos, insertAt };
}

/** Pastes `slice` as blocks next to the title holding the caret (see titlePasteTarget). */
function pasteNextToTitle(view, slice) {
  const target = titlePasteTarget(view.state, slice);
  if (!target) return false;
  const tr = view.state.tr;
  if (target.to > target.from) tr.delete(target.from, target.to);
  const steps = tr.steps.length;
  try { tr.replace(target.insertAt, target.insertAt, slice); } catch (err) { console.error(err); return false; }
  if (tr.steps.length === steps) return false;
  const end = tr.mapping.slice(steps).map(target.insertAt, 1);
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(end, tr.doc.content.size)), -1));
  tr.setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView();
  view.dispatch(tr);
  return true;
}

// ---- Markdown -----------------------------------------------------------------------------------

/**
 * The text of a paste when it must be read as Markdown, or null. Not when the clipboard also holds formatted HTML or
 * Carnet content (nothing to convert), files, or code copied from VS Code; not in a code block; not in a plain document
 * whose app side says no (`storage.plainGuard.acceptsMarkdown`: text files stay text).
 */
function markdownToPaste(view, event, editor) {
  const data = event?.clipboardData;
  const text = data?.getData('text/plain');
  if (!text || data.files?.length) return null;
  if (editor.options.enablePasteRules === false) return null; // setting « Raccourcis Markdown automatiques » off
  const { $from, $to } = view.state.selection;
  if ($from.parent.type.spec.code || $to.parent.type.spec.code) return null;
  if (getDocMode(view.state) !== 'rich' && !editor.storage.plainGuard?.acceptsMarkdown?.()) return null;
  if (tableDepth($from) > 0 && text.includes('\t')) return null; // cells of a spreadsheet
  const vscode = data.getData('vscode-editor-data');
  const html = data.getData('text/html');
  if (html && (html.includes('data-pm-slice') || htmlHasFormatting(html, !vscode))) return null;
  if (vscode && !/"mode":"(?:markdown|plaintext)"/.test(vscode)) return null;
  return looksLikeMarkdown(text) ? text : null;
}

/**
 * Pastes Markdown with its formatting at the selection: the first and last paragraphs join the text around it. In a plain
 * document PlainGuard asks for the formatting first; when the answer is no, the text itself is pasted.
 * @returns {boolean} false when it can't be: unreadable, or blocks a table cell can't hold (dividers, tables)
 */
export function pasteMarkdownText(view, text) {
  let slice;
  try {
    const doc = view.state.schema.nodeFromJSON(markdownToDocJSON(text));
    doc.check();
    slice = blocksSlice(doc.content);
  } catch (err) {
    console.warn('[clipboard] unreadable Markdown', err);
    return false;
  }
  const rich = getDocMode(view.state) === 'rich';
  if (pastesInTable(view.state) && !view.state.schema.nodes.tableCell.validContent(slice.content)
    && !(slice.content.childCount === 1 && slice.content.firstChild.type.name === 'table')) return false; // would split the table
  try {
    if (rich && pastesInTable(view.state) && pasteIntoCells(view, closeTables(slice, true), null)) return true;
    if (rich && pasteNextToTitle(view, slice)) return true;
  } catch (err) { console.error(err); }
  // No 'uiEvent': the paste rules would read what is left of the Markdown (inside inline code, for example) again.
  const tr = view.state.tr.replaceSelection(slice).setMeta('paste', true).scrollIntoView();
  if (!tr.docChanged) return false;
  view.dispatch(rich ? tr : tr.setMeta('plainText', text));
  return true;
}

/**
 * Clipboard behaviour of structure elements (see the header of this file). Priority above PlainGuard
 * (1000) so a plain document can offer the rich conversion for pasted groups / dividers / code blocks.
 */
export const StructureClipboard = Extension.create({
  name: 'carnetStructureClipboard',
  priority: 1001,

  addProseMirrorPlugins() {
    const { editor } = this;
    const serializer = DOMSerializer.fromSchema(editor.schema);
    return [
      new Plugin({
        key: structureClipboardKey,
        props: {
          handleDOMEvents: {
            copy: (view, event) => handleCopyEvent(view, event, false, editor),
            cut: (view, event) => handleCopyEvent(view, event, true, editor),
          },

          clipboardSerializer: {
            serializeFragment(fragment, options, target) {
              const dom = serializer.serializeFragment(fragment, options, target);
              try { exportTableStyles(dom); } catch (err) { console.error(err); }
              return dom;
            },
          },

          transformPastedHTML(html) {
            pastedText = null;
            pastedPlain = false;
            try { return cleanPastedHTML(html); } catch (err) { console.error(err); return html; }
          },

          transformPasted(slice, view) {
            try { return unwrapPartialGroups(closeTables(slice, pastesInTable(view.state)), view.state.schema); } catch (err) {
              console.error(err);
              return slice;
            }
          },

          // Plain document + Carnet (ProseMirror) content holding structure elements: dispatch the real paste;
          // PlainGuard cancels it, asks for the rich conversion and re-applies it (nothing pasted on « Annuler »).
          handlePaste(view, event, slice) {
            const text = pastedText;
            const plain = pastedPlain;
            pastedText = null;
            pastedPlain = false;
            if (!view.editable) return false;
            if (!plain || event?.fromMenu) { // « Coller » of the menus always comes as plain text (app/commands.js)
              const md = markdownToPaste(view, event, editor);
              if (md && pasteMarkdownText(view, md)) return true;
            }
            if (pastesInTable(view.state) && getDocMode(view.state) === 'rich') {
              try { return pasteIntoCells(view, slice, text); } catch (err) { console.error(err); return false; }
            }
            // Table (or another element) pasted over a selection running into a table: prosemirror-tables would put it
            // in the cell the selection ends in.
            if (crossesTableEdge(view.state.selection) && sliceHasStructure(slice)) {
              view.dispatch(view.state.tr.replaceSelection(slice).setMeta('paste', true).setMeta('uiEvent', 'paste').scrollIntoView());
              return true;
            }
            // Rich document, caret in a group / divider title, block content: next to the title, never
            // splitting it (a group pasted there made two groups, a divider two dividers).
            if (getDocMode(view.state) === 'rich') {
              try { return pasteNextToTitle(view, slice); } catch (err) { console.error(err); return false; }
            }
            if (getDocMode(view.state) !== 'plain') return false;
            const html = event.clipboardData?.getData('text/html') || '';
            if (!html.includes('data-pm-slice') || !sliceHasStructure(slice)) return false;
            const tr = view.state.tr.replaceSelection(slice).scrollIntoView();
            tr.setMeta('paste', true).setMeta('uiEvent', 'paste');
            view.dispatch(tr);
            return true;
          },
        },
      }),
    ];
  },
});
